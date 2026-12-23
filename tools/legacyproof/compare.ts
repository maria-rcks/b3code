// Imports the same V1 databases with the TypeScript importer and with `legacyproof`, and compares what every
// call answered and every row of every table afterwards.
// In the VM: tools/legacyproof/run.sh <legacyproof binary> [case name part | dates]
//
// Not compared: `effect_sql_migrations.created_at`, the times of this run (each becomes `<now>`), the random
// part of a metadata repair's event id, and the search index's own tables, which are compared by asking them.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OrchestrationV2DomainEventJson, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { spawnSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import { initializeV2Database } from "../persistence/initializeV2Database.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CASES, v1Of, type Step } from "./cases.ts";
import { compareDates } from "./dates.ts";

const bin = process.argv[2]!;
const only = process.argv[3] ?? "";
if (only === "dates") process.exit(compareDates(bin) === 0 ? 0 : 1);
const root = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "legacyproof-"));
const quiet = Effect.provideService(Logger.CurrentLoggers, new Set<Logger.Logger<unknown, unknown>>());

const templates = new Map<number, string>();
const template = async (level: number) => {
  const known = templates.get(level);
  if (known) return known;
  const file = NodePath.join(root, `v1-${level}.sqlite`);
  await Effect.runPromise(runMigrations({ toMigrationInclusive: level }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })), quiet));
  templates.set(level, file);
  return file;
};

const layerFor = (file: string) => {
  const layerDatabase = SqlitePersistence.layerFromPath(file).pipe(Layer.provide(NodeServices.layer));
  const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))).pipe(Layer.provideMerge(layerDatabase));
  const sink = EventSink.layer.pipe(Layer.provide(stores));
  return LegacyV1ThreadImporter.layer.pipe(Layer.provideMerge(Layer.mergeAll(stores, sink)));
};

const decodeEvent = Schema.decodeUnknownSync(OrchestrationV2DomainEventJson);
const runStep = Effect.fnUntraced(function* (step: Step) {
  const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
  switch (step.op) {
    case "pending": return yield* importer.pendingThreadCount;
    case "reconcile": return yield* importer.reconcileShells;
    case "importPending": return yield* importer.importPendingTranscripts;
    case "ensure": return yield* importer.ensureTranscript(ThreadId.make(step.thread));
    case "sql": { yield* (yield* SqlClient.SqlClient).unsafe(step.sql); return null; }
    case "event": { yield* (yield* EventSink.EventSinkV2).write({ events: [decodeEvent(step.event)] }); return null; }
    case "restart": return null;
  }
});

const runTypeScript = async (file: string, steps: ReadonlyArray<Step>) => {
  await Effect.runPromise(initializeV2Database(file).pipe(Effect.provide(NodeServices.layer), quiet));
  const out: unknown[] = [];
  const sessions: Step[][] = [[]];
  for (const step of steps) if (step.op === "restart") sessions.push([]); else sessions.at(-1)!.push(step);
  for (const session of sessions) {
    await Effect.runPromise(Effect.gen(function* () {
      for (const step of session) {
        const exit = yield* Effect.exit(runStep(step));
        if (Exit.isSuccess(exit)) { out.push(exit.value); continue; }
        const error = Cause.squash(exit.cause);
        out.push(error instanceof LegacyV1ThreadImporter.LegacyV1ThreadImportError ? { failed: error.message } : { defect: String(error).split("\n")[0]!.slice(0, 80) });
      }
    }).pipe(Effect.provide(layerFor(file)), Effect.scoped, quiet));
  }
  return out;
};

const normalize = (value: unknown, since: number) => {
  if (typeof value !== "string") return value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value;
  return value
    .replace(/(metadata-repair:)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, "$1<uuid>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (at) => (Date.parse(at) >= since && Date.parse(at) <= Date.now() + 1000 ? "<now>" : at));
};
const SEARCHES = ["question", "Text", "Long 1", "answer", "漢字"];
const dump = (file: string, since: number) => {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  const tables = new Map<string, string[]>();
  for (const { name, sql } of db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as Array<{ name: string; sql: string }>) {
    if (/^CREATE VIRTUAL/i.test(sql ?? "")) {
      tables.set(name, SEARCHES.map((text) => { try { return JSON.stringify([text, db.prepare(`SELECT rowid FROM ${name} WHERE ${name} MATCH ? ORDER BY rowid`).all(`"${text}"`)]); } catch (e) { return `${text}: ${String(e)}`; } }));
      continue;
    }
    if (/_fts(_|$)|_search_(data|idx|docsize|config|content)$/.test(name)) continue;
    const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
    tables.set(name, rows.map((row) => JSON.stringify(Object.entries(row).filter(([k]) => !(name === "effect_sql_migrations" && k === "created_at")).map(([k, v]) => [k, normalize(v, since)]))).sort());
  }
  const check = db.prepare("PRAGMA integrity_check").all();
  tables.set("(integrity)", [JSON.stringify(check)]);
  db.close();
  return tables;
};

let failed = 0, totalRows = 0;
for (const c of CASES) {
  if (!c.name.includes(only)) continue;
  const home = NodePath.join(root, c.name);
  const [ts, blood] = ["ts", "blood"].map((side) => NodePath.join(home, side));
  for (const dir of [ts!, blood!]) NodeFs.mkdirSync(dir, { recursive: true });
  const source = NodePath.join(home, "state.sqlite");
  NodeFs.copyFileSync(await template(c.level), source);
  const db = new NodeSqlite.DatabaseSync(source);
  db.exec("PRAGMA journal_mode = DELETE; BEGIN"); c.seed(v1Of(db)); db.exec("COMMIT"); db.close();
  for (const dir of [ts!, blood!]) NodeFs.copyFileSync(source, NodePath.join(dir, "state.sqlite"));
  const since = Date.now();
  const expected = await runTypeScript(NodePath.join(ts!, "statev2.sqlite"), c.steps);
  const stepsFile = NodePath.join(home, "steps.json");
  NodeFs.writeFileSync(stepsFile, JSON.stringify(c.steps));
  const problems: string[] = [];
  const show = (s: unknown) => { const t = typeof s === "string" ? s : JSON.stringify(s); return t.length > 900 ? `${t.slice(0, 900)}...` : t; };
  if (bin !== "-") {
    const ran = spawnSync(bin, [NodePath.join(blood!, "statev2.sqlite"), stepsFile], { encoding: "utf8", maxBuffer: 1 << 28 });
    const actual = ran.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);
    if (ran.status !== 0) problems.push(`legacyproof exited ${ran.status}: ${ran.stderr.slice(0, 600)}`);
    const steps = c.steps.filter((s) => s.op !== "restart");
    // A defect carries JavaScript's own text; that both sides failed is what is compared.
    const plain = (x: unknown) => JSON.stringify(x && typeof x === "object" && "defect" in x ? { failed: "*" } : x);
    expected.forEach((want, i) => {
      const got = actual[i];
      const same = plain(want) === plain(got) || (plain(want) === '{"failed":"*"}' && got !== null && typeof got === "object" && "failed" in got);
      if (!same) problems.push(`step ${i} ${JSON.stringify(steps[i])}: ts ${show(want)} blood ${show(got)}`);
    });
    const [a, b] = [dump(NodePath.join(ts!, "statev2.sqlite"), since), dump(NodePath.join(blood!, "statev2.sqlite"), since)];
    for (const table of new Set([...a.keys(), ...b.keys()])) {
      const [x, y] = [a.get(table) ?? ["no table"], b.get(table) ?? ["no table"]];
      totalRows += x.length;
      const missing = x.filter((r) => !y.includes(r)), extra = y.filter((r) => !x.includes(r));
      if (missing.length + extra.length > 0 || x.length !== y.length) problems.push(`${table}: ${missing.length} rows only in ts, ${extra.length} only in blood\n   ts    ${show(missing[0] ?? "")}\n   blood ${show(extra[0] ?? "")}`);
    }
    if (Buffer.compare(NodeFs.readFileSync(source), NodeFs.readFileSync(NodePath.join(blood!, "state.sqlite"))) !== 0) problems.push("the V1 file changed");
  }
  if (problems.length > 0) failed += 1;
  console.log(`${problems.length === 0 ? "same" : "DIFFERENT"} ${c.name} ${process.env["VERBOSE"] || bin === "-" ? JSON.stringify(expected) : ""}`);
  for (const p of problems.slice(0, 8)) console.log(`  ${p}`);
}
console.log(`${failed === 0 ? "all cases same" : `${failed} cases differ`}, ${totalRows} rows compared`);
if (!process.env["KEEP"]) NodeFs.rmSync(root, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
