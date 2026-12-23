// node reads/live.ts [--candidate blood] [--reference ts-src] [--models showcase,todo-list]: what a client sees while a
// turn runs. The candidate runs Replay (dev) turns with clients watching; then the TypeScript server reads the
// candidate's database, and every live frame has to be the event as that server sends it. Missing frames must be
// updates that a later frame replaced. The same turns on the TypeScript server give its frame and byte counts.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { createProject, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import type { Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, SERVER_DIR, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({
  options: {
    candidate: { type: "string", default: "blood" },
    reference: { type: "string", default: "ts-src" },
    models: { type: "string", default: "showcase,todo-list,command-output,multi-turn" },
  },
});
const settings = {
  providerInstances: {
    devReplay: { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(SERVER_DIR, "scripts/dev-replay-agent.ts")] } },
  },
};
const canon = (v: any): any =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().filter((k) => !(v[k] === null && k === "progress")).map((k) => [k, canon(v[k])])) : v;
const text = (v: any) => JSON.stringify(canon(v));
const databaseOf = (server: Server) => path.join(server.baseDir, "userdata/statev2.sqlite");
let failures = 0;
const fail = (what: string) => {
  if (failures++ < 10) console.log(what);
};

interface Watch { name: string; frames: any[]; bytes: number; stop: () => void }
const watch = (rpc: Rpc, name: string, payload: object): Watch => {
  const w: Watch = { name, frames: [], bytes: 0, stop: () => {} };
  const request = rpc.request("orchestration.subscribeThread", payload, (value) => {
    w.frames.push(value);
    w.bytes += JSON.stringify(value).length;
  });
  let stopped = false;
  w.stop = () => {
    stopped = true;
    request.interrupt();
  };
  void request.done.then((exit: any) => !stopped && exit._tag === "Failure" && fail(`${name}: ended with ${JSON.stringify(exit).slice(0, 300)}`));
  return w;
};

const run = async (server: Server, model: string) => {
  const { rpc } = await session(server);
  const projectId = await createProject(rpc, server.project);
  const threadId = randomUUID();
  const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), threadId, createdBy: "user", creationSource: "web", ...fields });
  await command("thread.create", { projectId, title: model, modelSelection: { instanceId: "devReplay", model }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
  const watches = [watch(rpc, "plain", { threadId }), watch(rpc, "deduped", { threadId, acceptDedupedBodies: true, acceptBoundedSnapshot: true })];
  await sleep(300);
  const db = new DatabaseSync(databaseOf(server), { readOnly: true, timeout: 5000 });
  for (let turn = 1; turn <= 2; turn++) {
    await command("message.dispatch", { messageId: randomUUID(), text: "go", attachments: [], dispatchMode: { type: "start_immediately" } });
    for (let waited = 0; ; waited += 50) {
      const runs = db.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(threadId) as any[];
      if (runs.filter((r) => TERMINAL_RUN.has(r.status)).length >= turn) break;
      if (waited > 60_000) throw new Error(`${server.target.name} ${model}: turn ${turn} never ended`);
      await sleep(50);
    }
    // One joins between the turns, by snapshot and by cursor.
    if (turn === 1) watches.push(watch(rpc, "late", { threadId, acceptDedupedBodies: true }));
  }
  await command("thread.metadata.update", { title: "Renamed" });
  await sleep(700);
  for (const w of watches) w.stop();
  const events = (db.prepare("SELECT sequence, event_type AS type FROM orchestration_events WHERE stream_id = ? ORDER BY sequence").all(threadId) as any[]).map((e) => ({ ...e }));
  db.close();
  rpc.close();
  return { threadId, watches, events };
};

for (const model of args.models.split(",")) {
  const servers = await Promise.all([args.reference, args.candidate].map((name) => start(target(name), 9, { settings })));
  const [reference, candidate] = await Promise.all(servers.map((server) => run(server, model)));
  await Promise.all(servers.map((server) => server.stop()));
  // The TypeScript server over the candidate's rows, asked for its newest 100 events again and again.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3live-"));
  fs.cpSync(servers[1]!.root, root, { recursive: true });
  const judge = await start(target(args.reference), 9, { root });
  const { rpc } = await session(judge);
  const db = new DatabaseSync(databaseOf(judge), { timeout: 20_000 });
  const { threadId, watches, events } = candidate!;
  const truth = new Map<number, string>();
  const last = events.at(-1)?.sequence ?? 0;
  db.prepare("DELETE FROM orchestration_events WHERE stream_id = ? AND sequence > ?").run(threadId, last);
  for (let end = events.length; end > 0; end -= 100) {
    const from = events[Math.max(0, end - 100) - 1]?.sequence ?? 0;
    const items: any[] = [];
    // A creation in range asks for a snapshot; the first event is judged by the stream of the next one.
    await rpc.subscribe("orchestration.subscribeThread", { threadId, afterSequence: Math.max(from, events[0]!.sequence), requestCompletionMarker: true }, (i) => i.kind === "synchronized", (i) => items.push(i)).then((r) => r.interrupt());
    for (const item of items) if (item.kind === "event") truth.set(item.sequence, text(item));
    db.prepare("DELETE FROM orchestration_events WHERE stream_id = ? AND sequence > ?").run(threadId, from);
  }
  for (const w of watches) {
    const live = w.frames.filter((f) => f.kind === "event");
    const started = w.frames.find((f) => f.kind === "snapshot")?.snapshotSequence ?? 0;
    const texts = new Map<string, any>();
    const records = (p: any) => p && [...p.messages, ...p.subagents, ...p.checkpoints].forEach((x: any) => texts.set(x.id, x));
    records(w.frames[0]?.projection);
    let previous = started;
    let judged = 0;
    for (const frame of live) {
      if (frame.sequence <= previous) fail(`${model} ${w.name}: ${frame.sequence} after ${previous}`);
      previous = frame.sequence;
      // Restore bodies as a client does.
      const p = frame.event.payload;
      if (frame.event.type === "turn-item.updated") {
        if (p.textOmitted) { p.text = texts.get(p.messageId)?.text; delete p.textOmitted; }
        if (p.filesOmitted) { p.files = texts.get(p.checkpointId)?.files; delete p.filesOmitted; }
      } else if (["message.updated", "subagent.updated", "checkpoint.captured"].includes(frame.event.type)) texts.set(p.id, p);
      const want = truth.get(frame.sequence);
      if (want === undefined) continue;
      judged++;
      if (want !== text(frame)) fail(`${model} ${w.name} ${frame.sequence}\n  ts    ${want.slice(0, 600)}\n  blood ${text(frame).slice(0, 600)}`);
    }
    const seen = new Set(live.map((f) => f.sequence));
    for (const e of events) {
      if (e.sequence <= started || seen.has(e.sequence)) continue;
      if (e.type !== "message.updated" && e.type !== "turn-item.updated") fail(`${model} ${w.name}: ${e.sequence} ${e.type} never came`);
    }
    const other = reference!.watches.find((x) => x.name === w.name)!;
    console.log(`${model} ${w.name}: ${live.length} live frames, ${judged} as TypeScript sends them; ${w.bytes} bytes, ${events.length} events (ts: ${other.frames.length - 1} frames, ${other.bytes} bytes, ${reference!.events.length} events)`);
  }
  db.close();
  rpc.close();
  await judge.stop();
  removeRoot(judge);
  for (const server of servers) removeRoot(server);
}
console.log(failures ? `${failures} failures` : "live frames agree");
process.exit(failures ? 1 : 0);
