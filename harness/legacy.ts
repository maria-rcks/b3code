// Starts both servers on the same V1 home and compares what a user moving from V1 gets: what the lifecycle stream
// says, commands and reads that arrive while transcripts are still coming in, every stored row, a restart, and a
// V1 database that cannot be imported.
//   node legacy.ts [--threads 300] [--messages 40] [--candidate blood]
// `tools/legacyproof` compares the importers alone over many more databases.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { session } from "./lib/client.ts";
import { now, sleep } from "./lib/clock.ts";
import { makeRepo, SERVER_DIR, start, target, type Server } from "./lib/server.ts";
import { round } from "./lib/stats.ts";

const { values: args } = parseArgs({
  options: { threads: { type: "string", default: "300" }, messages: { type: "string", default: "40" }, reference: { type: "string", default: "ts-src" }, candidate: { type: "string", default: "blood" } },
});
const threads = Number(args.threads), messages = Number(args.messages);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-legacy-"));

const from = (file: string) => import(path.join(SERVER_DIR, file));
const v1File = path.join(root, "v1.sqlite");
{
  const Effect = await from("node_modules/effect/dist/Effect.js");
  const { runMigrations } = await from("src/persistence/Migrations.ts");
  const client = await import(path.join(SERVER_DIR, "../../packages/shared/src/nodeSqliteClient.ts"));
  await Effect.runPromise(runMigrations({ toMigrationInclusive: 54 }).pipe(Effect.provide(client.layer({ filename: v1File }))));
}
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();
const seed = (project: string) => {
  const db = new DatabaseSync(v1File);
  db.exec("PRAGMA journal_mode = DELETE; BEGIN");
  db.prepare("INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES ('p', 'Old project', ?, '[]', ?, ?)").run(project, at(0), at(0));
  const thread = db.prepare("INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at, archived_at, settled_override, settled_at, pinned_at, deleted_at) VALUES (?, 'p', ?, '{\"instanceId\":\"claudeAgent\",\"model\":\"claude-haiku-4-5\"}', 'full-access', 'default', ?, ?, ?, ?, ?, ?, ?)");
  const message = db.prepare("INSERT INTO projection_thread_messages (message_id, thread_id, role, text, attachments_json, is_streaming, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', 0, ?, ?)");
  for (let t = 0; t < threads; t++) {
    const base = t * 1000, id = `old-${String(t).padStart(5, "0")}`, end = at(base + messages);
    thread.run(id, `Old thread ${t}`, at(base), end, t % 10 === 1 ? end : null, t % 3 === 0 ? "settled" : null, t % 3 === 0 ? end : null, t % 20 === 2 ? end : null, t % 25 === 3 ? end : null);
    for (let m = 0; m < messages; m++) message.run(`${id}:${m}`, id, m % 2 ? "assistant" : "user", `Message ${m} of ${t}. ${"Some earlier words. ".repeat(20)}`, at(base + m), at(base + m));
  }
  db.exec("COMMIT");
  db.close();
};

const project = makeRepo(path.join(root, "project"));
seed(project);
const homes = ["ts", "blood"].map((name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "base/userdata"), { recursive: true });
  fs.mkdirSync(path.join(dir, "home"));
  fs.symlinkSync(project, path.join(dir, "project"));
  fs.copyFileSync(v1File, path.join(dir, "base/userdata/state.sqlite"));
  // Threads this old would settle by themselves some time after the start.
  fs.writeFileSync(path.join(dir, "base/userdata/settings.json"), JSON.stringify({ sidebarAutoSettleAfterDays: null, sidebarAutoSettleOnMerge: false }));
  return dir;
});
const names = [args.reference!, args.candidate!];
let differences = 0;
const compare = (what: string, a: unknown, b: unknown) => {
  const [x, y] = [JSON.stringify(a) ?? "", JSON.stringify(b) ?? ""];
  if (x === y) return void console.log(`same      ${what}`);
  differences++;
  let i = 0;
  while (x[i] === y[i]) i++;
  const from = Math.max(0, i - 200);
  console.log(`DIFFERENT ${what}\n  ts    ${x.slice(from, i + 400)}\n  blood ${y.slice(from, i + 400)}`);
};
const since = Date.now();
const plain = (value: unknown) =>
  typeof value === "string" ? value.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (t) => (Date.parse(t) >= since ? "<now>" : t)).replace(/(event:[^":]*:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>") : value;
const TABLES = ["orchestration_v2_legacy_imports", "orchestration_v2_projection_threads", "orchestration_v2_projection_messages", "orchestration_v2_projection_turn_items", "orchestration_v2_turn_item_positions", "projection_threads", "projection_thread_messages", "projection_projects"];
const rows = (home: string) => {
  const db = new DatabaseSync(path.join(home, "base/userdata/statev2.sqlite"), { readOnly: true });
  const out = new Map<string, string[]>();
  for (const table of TABLES) out.set(table, (db.prepare(`SELECT * FROM ${table}`).all() as object[]).map((r) => JSON.stringify(Object.values(r).map(plain))).sort());
  // Two transactions of one server can land in another order; the events themselves may not differ.
  out.set("imported events", (db.prepare("SELECT event_id, stream_id, event_type, occurred_at, payload_json, metadata_json FROM orchestration_events WHERE application_event_version = 2 AND event_id LIKE 'migration:v1:%'").all() as object[]).map((r) => JSON.stringify(Object.values(r).map(plain))).sort());
  db.close();
  return out;
};
const compareRows = (when: string) => {
  const [a, b] = homes.map(rows);
  for (const [table, x] of a!) {
    const y = b!.get(table)!;
    const only = [x.find((r) => !y.includes(r)), y.find((r) => !x.includes(r))];
    compare(`${when}: ${table}, ${x.length} rows`, [x.length, only[0]], [y.length, only[1]]);
  }
};

const visit = async (server: Server) => {
  const { rpc } = await session(server);
  const told: any[] = [];
  const wanted = `old-${String(threads - 1).padStart(5, "0")}`;
  const lifecycle = rpc.subscribe("subscribeServerLifecycle", {}, () => told.some((e) => e.type === "legacyThreadMigration" && e.payload.status === "complete"), (e) => told.push(e), 300_000);
  // The last thread in line is changed and read before its turn comes.
  const t = now();
  const older = await rpc.call("orchestration.getTurnItem", { threadId: wanted, itemId: `migration:v1:turn-item:${wanted}:1` });
  const openMs = now() - t;
  await rpc.call("orchestration.dispatchCommand", { type: "thread.metadata.update", commandId: "legacy:rename", threadId: wanted, title: "Renamed" });
  await lifecycle;
  const doneMs = now() - server.startedAt;
  const statuses = [...new Set(told.filter((e) => e.type === "legacyThreadMigration").map((e) => JSON.stringify(e.payload)))];
  rpc.close();
  return { older, complete: statuses.at(-1), statuses, openMs, doneMs };
};

const visits = [];
for (const [i, name] of names.entries()) {
  const server = await start(target(name), 9, { root: homes[i]! });
  const seen = await visit(server);
  console.log(`${name}: HTTP after ${round(server.httpMs)} ms, ready ${round(server.readyMs)} ms, first old item read in ${round(seen.openMs)} ms, all ${threads * messages} messages in after ${round(seen.doneMs)} ms; told ${seen.statuses.join(" ")}`);
  await server.stop();
  visits.push(seen);
}
compare("an old item read before its transcript was in", visits[0]!.older, visits[1]!.older);
compare("the migration is announced complete", visits[0]!.complete, visits[1]!.complete);
compareRows("first start");

for (const [i, name] of names.entries()) {
  const server = await start(target(name), 9, { root: homes[i]! });
  const { rpc } = await session(server);
  const told: any[] = [];
  await rpc.subscribe("subscribeServerLifecycle", {}, (e) => e.type === "ready", (e) => told.push(e));
  compare(`${name} says nothing about V1 the second time`, told.filter((e) => e.type === "legacyThreadMigration"), []);
  rpc.close();
  await server.stop();
}
compareRows("second start");

const fresh = (home: string) => {
  const dir = path.join(home, "base/userdata");
  for (const file of fs.readdirSync(dir)) if (file.startsWith("state") && file.includes("sqlite")) fs.rmSync(path.join(dir, file));
  fs.copyFileSync(v1File, path.join(dir, "state.sqlite"));
};
for (const [i, name] of names.entries()) {
  fresh(homes[i]!);
  const first = await start(target(name), 9, { root: homes[i]! });
  await sleep(1500);
  const asked = now();
  await first.stop();
  const stopMs = now() - asked;
  const db = new DatabaseSync(path.join(homes[i]!, "base/userdata/statev2.sqlite"), { readOnly: true });
  const left = (db.prepare("SELECT COUNT(*) AS n FROM orchestration_v2_legacy_imports WHERE transcript_imported_at IS NULL").get() as { n: number }).n;
  db.close();
  console.log(`${name}: stopped in ${round(stopMs)} ms with ${left} transcripts to go`);
  const second = await start(target(name), 9, { root: homes[i]! });
  await visit(second);
  await second.stop();
}
compareRows("stopped during the import, then started again");

// A thread without an id cannot be made: neither server starts, and the V1 file stays as it was.
const bad = new DatabaseSync(v1File);
bad.exec("UPDATE projection_threads SET thread_id = ' ' WHERE thread_id = 'old-00001'");
bad.close();
const refused = [];
for (const [i, name] of names.entries()) {
  fresh(homes[i]!);
  const dir = path.join(homes[i]!, "base/userdata");
  const answer = await start(target(name), 9, { root: homes[i]! }).then(async (s) => { await s.stop(); return "started"; }, (e: Error) => { console.log(`${name}: ${e.message.split("\n").filter(Boolean).slice(0, 3).join(" | ").slice(0, 400)}`); return "refused"; });
  refused.push([answer, fs.readFileSync(path.join(dir, "state.sqlite")).equals(fs.readFileSync(v1File))]);
}
compare("a V1 thread without an id stops the start", refused[0], refused[1]);

fs.rmSync(root, { recursive: true, force: true });
console.log(differences === 0 ? "all same" : `${differences} differences`);
process.exit(differences === 0 ? 0 : 1);
