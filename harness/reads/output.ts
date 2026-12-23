// Turn items, command output, the preview theme stream and the transcript route: the TypeScript server's answers
// against the candidate's, on copies of one database.
//   node reads/output.ts [--items 400] [--seed 1] [--candidate blood] [--rounds 3]
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { session } from "../lib/client.ts";
import { now, sleep } from "../lib/clock.ts";
import { http, Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../lib/server.ts";
import { percentile, round } from "../lib/stats.ts";
import { canonical, expand, turnItems } from "./turnItems.mjs";

const { values: args } = parseArgs({
  options: {
    items: { type: "string", default: "400" },
    seed: { type: "string", default: "1" },
    rounds: { type: "string", default: "3" },
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
  },
});
const THREAD = "thread:output";

/** Rows as the event sink stores them, written straight into a database the reference server made. */
const seed = (file: string) => {
  const db = new DatabaseSync(file);
  const next = turnItems(Number(args.seed));
  const rows: { id: string; type: string; status: string }[] = [];
  db.exec("BEGIN");
  const put = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const log = db.prepare("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, ?, 'turn-item.updated', ?, 'server', ?, '{}', 2)");
  for (let i = 0; i < Number(args.items); i++) {
    const json = expand(next(`item:${i}`, THREAD, i + 1));
    const item = JSON.parse(json);
    put.run(item.id, THREAD, item.ordinal, item.type, item.status, item.updatedAt, json);
    log.run(`event:${i}`, THREAD, i + 1, item.updatedAt, json);
    rows.push({ id: item.id, type: item.type, status: item.status });
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return rows;
};

const first = await start(target(args.reference), 9);
await first.stop();
const items = seed(path.join(first.baseDir, "userdata/statev2.sqlite"));
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
fs.cpSync(first.root, copy, { recursive: true });
const servers = [await start(target(args.reference), 9, { root: first.root }), await start(target(args.candidate), 9, { root: copy })];
const clients = await Promise.all(servers.map(session));

let differences = 0;
const tally = new Map<string, { same: number; differ: number; bytes: [number, number] }>();
const compare = (what: string, answers: string[], bytes: number[]) => {
  const t = tally.get(what) ?? { same: 0, differ: 0, bytes: [0, 0] };
  tally.set(what, t);
  t.bytes[0] += bytes[0]!;
  t.bytes[1] += bytes[1]!;
  if (answers[0] === answers[1]) return void t.same++;
  t.differ++;
  if (differences++ < 6) console.log(`${what}\n  ts    ${answers[0]!.slice(0, 500)}\n  blood ${answers[1]!.slice(0, 500)}`);
};
/** Causes are free text on both sides, and the candidate sends none. */
const exitText = (exit: any) => JSON.stringify(exit, (key, value) => (key === "cause" && !Array.isArray(value) ? undefined : value));

const latency: number[][] = [[], []];
const ask = async (rpc: Rpc, side: number, payload: object) => {
  const before = rpc.received;
  const at = now();
  const exit = await rpc.request("orchestration.getTurnItem", payload).done;
  latency[side]!.push(now() - at);
  const text = exit._tag === "Success" ? (exit.value.item === null ? "null" : canonical(exit.value.item)) : exitText(exit);
  return { text, bytes: rpc.received - before };
};
for (let r = 0; r < Number(args.rounds); r++) {
  for (const { id } of [...items, { id: "nope" }]) {
    const answers = [];
    // One at a time and in turn, so neither waits for the other's work.
    for (const side of [0, 1]) answers.push(await ask(clients[side]!.rpc, side, { threadId: THREAD, itemId: id }));
    compare("getTurnItem", answers.map((a) => a.text), answers.map((a) => a.bytes));
  }
}
for (const payload of [{}, { threadId: " ", itemId: "x" }]) {
  const answers = [];
  for (const side of [0, 1]) answers.push(await ask(clients[side]!.rpc, side, payload));
  compare("getTurnItem, undecodable", answers.map((a) => (a.text.includes('"Die"') ? "defect" : a.text)), answers.map((a) => a.bytes));
}

/** Every frame of a settled row, or the first of a running one. */
const frames = async (rpc: Rpc, itemId: string) => {
  const before = rpc.received;
  const got: any[] = [];
  let one: () => void;
  const arrived = new Promise<void>((resolve) => (one = resolve));
  const request = rpc.request("orchestration.subscribeCommandOutput", { threadId: THREAD, itemId }, (value) => {
    got.push(value);
    if (value.running) one();
  });
  const exit = await Promise.race([request.done, arrived.then(() => undefined)]);
  const bytes = rpc.received - before;
  if (!exit) {
    request.interrupt();
    await request.done;
  }
  return { text: JSON.stringify(got) + (exit ? exitText(exit) : "open"), bytes };
};
for (const { id } of [...items, { id: "nope" }]) {
  const answers = [];
  for (const { rpc } of clients) answers.push(await frames(rpc, id));
  compare("subscribeCommandOutput", answers.map((a) => a.text), answers.map((a) => a.bytes));
}

const theme = async (rpc: Rpc) => {
  const got: any[] = [];
  const request = rpc.request("subscribeHtmlPreviewTheme", { threadId: THREAD, theme: { appearance: "dark", colors: { background: "#000" } } }, (v) => got.push(v));
  await Promise.race([request.done, sleep(300)]);
  request.interrupt();
  return JSON.stringify([got, (await request.done)._tag]);
};
const themes = [];
for (const { rpc } of clients) themes.push(await theme(rpc));
compare("subscribeHtmlPreviewTheme", themes, [0, 0]);

const route = async (server: Server, id: string, options: object) => {
  const { status, body } = await http(server.origin, "GET", `/api/orchestration/threads/${id}/transcript`, options);
  return JSON.stringify([status, body], (key, value) => (key === "traceId" ? "<id>" : value));
};
for (const [label, id, options] of [
  ["missing thread", "nope", {}],
  ["no protocol header", "nope", { headers: { "x-t3-orchestration-protocol": "1" } }],
  ["no token", "nope", { token: undefined }],
  ["no token, no protocol header", "nope", { token: undefined, headers: { "x-t3-orchestration-protocol": "1" } }],
] as const) {
  const answers = [];
  for (const side of [0, 1]) answers.push(await route(servers[side]!, id, { token: clients[side]!.token, ...options }));
  compare(`transcript: ${label}`, answers, answers.map((a) => a.length));
}

for (const [what, t] of tally) console.log(`${what}: ${t.same} same, ${t.differ} differ, bytes ${t.bytes[0]} ts, ${t.bytes[1]} blood`);
console.log(`getTurnItem ms p50/p99: ts ${latency.map((l) => `${round(percentile(l, 50))}/${round(percentile(l, 99))}`).join(", blood ")} over ${latency[0]!.length} calls`);
for (const { rpc } of clients) rpc.close();
for (const server of servers) {
  await server.stop();
  removeRoot(server);
}
process.exit(differences === 0 ? 0 : 1);
