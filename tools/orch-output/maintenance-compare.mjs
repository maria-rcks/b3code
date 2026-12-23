// Seeds one database through the TypeScript event sink, runs the TypeScript pass on one copy and Blood's on another,
// and compares every table row by row.
// Run in apps/server of a T3 Code checkout: node maintenance-compare.mjs <this repository> [threads] [seed]
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const [repo, threadsArg = "60", seedArg = "1"] = process.argv.slice(2);
const at = (p) => import(pathToFileURL(path.resolve(p)).href);
const require = createRequire(path.resolve("package.json"));
const dep = (name) => import(pathToFileURL(require.resolve(name)).href);
const [Effect, Layer, DateTime, SqlClient, NodeCrypto] = await Promise.all(["effect/Effect", "effect/Layer", "effect/DateTime", "effect/sql/SqlClient", "@effect/platform-node/NodeCrypto"].map(dep));
const NodeSqliteClient = await at("../../packages/shared/src/nodeSqliteClient.ts");
const { runMigrations } = await at("src/persistence/Migrations.ts");
const EventSink = await at("src/orchestration-v2/EventSink.ts");
const EventStore = await at("src/orchestration-v2/EventStore.ts");
const ProjectionStore = await at("src/orchestration-v2/ProjectionStore.ts");
const Maintenance = await at("src/orchestration-v2/ProjectionMaintenance.ts");
let seed = Number(seedArg);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
const int = (n) => Math.floor(rnd() * n);
const pick = (xs) => xs[int(xs.length)];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maint-"));
const layers = (file) => {
  const database = Layer.effectDiscard(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`SELECT COUNT(*) AS n FROM sqlite_schema`;
    if (tables[0].n === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* runMigrations();
  })).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: file })));
  const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))).pipe(Layer.provideMerge(database));
  return Layer.mergeAll(EventSink.layer, Maintenance.layer).pipe(Layer.provideMerge(stores));
};
const run = (file, effect) => Effect.runPromise(effect.pipe(Effect.provide(layers(file))));

const provider = { driver: "codex", providerInstanceId: "codex" };
const base = path.join(dir, "base.sqlite");
const count = Number(threadsArg);
const id = (n) => `thread:${n}`;
let events = 0;
const seedDatabase = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* Maintenance.ProjectionMaintenanceV2;
  const now = yield* DateTime.now;
  const event = (threadId, type, payload, extra = {}) => ({ id: `event:${events++}`, type, threadId, occurredAt: now, payload, ...extra });
  const item = (threadId, key, fields) => ({ id: `${threadId}:${key}`, threadId, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: 1 + int(50), status: "running", title: key, startedAt: now, completedAt: null, updatedAt: now, ...fields });
  const threads = new Map();
  const subagent = (threadId, prompt, revision) => {
    const nodeId = `subagent:${threadId}`;
    const shared = { prompt, progress: `step ${revision}`, result: null, origin: "provider_native", childThreadId: null, ...provider };
    return [
      event(threadId, "subagent.updated", { id: nodeId, threadId, runId: null, parentNodeId: `node:${threadId}`, createdBy: "agent", providerThreadId: null, nativeTaskRef: null, title: "Review", model: null, status: "running", startedAt: now, completedAt: null, updatedAt: now, ...shared }),
      event(threadId, "turn-item.updated", item(threadId, "subagent", { type: "subagent", subagentId: nodeId, ...shared })),
    ];
  };
  const talk = (threadId, rounds) => Effect.gen(function* () {
    for (let r = 0; r < rounds; r++) {
      const key = pick(["a", "b", "c"]);
      const list = pick([
        () => [event(threadId, "message.updated", { createdBy: "user", creationSource: "web", id: `message:${threadId}:${key}`, threadId, runId: null, nodeId: null, role: "user", text: `secret ${key} in ${threadId} ${"word ".repeat(int(60))}`, attachments: [], streaming: false, createdAt: now, updatedAt: now })],
        () => [event(threadId, "turn-item.updated", item(threadId, `command ${key}`, { type: "command_execution", input: "ls", output: "x".repeat(int(3000)) }))],
        () => [event(threadId, "turn-item.updated", item(threadId, `reasoning ${key}`, { type: "reasoning", text: "thinking ".repeat(int(40)), streaming: true }))],
        () => subagent(threadId, `${pick(["Review A. ", "Review B. "])}`.repeat(40), r),
      ])();
      yield* sink.write({ events: list });
      if (rnd() < 0.1) yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (${`event:${events++}`}, 'thread', ${threadId}, (SELECT MAX(stream_version) + 1 FROM orchestration_events WHERE stream_id = ${threadId}), 'run.updated', '2026-11-01T00:00:00.000Z', 'server', ${JSON.stringify({ status: pick(["running", "completed"]) })}, '{}', 2)`;
    }
  });
  for (let n = 0; n < count; n++) {
    const forkedFrom = n > 3 && rnd() < 0.3 ? { type: "run", threadId: id(int(n)), runId: "run:x" } : null;
    const thread = { id: id(n), projectId: "project:1", title: n % 9 === 0 ? Maintenance.DELETED_THREAD_TITLE : `Private title ${n}`, providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.4" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null, lineage: { rootThreadId: id(n), parentThreadId: null, relationshipToParent: null }, forkedFrom, createdBy: "user", creationSource: "web", createdAt: now, updatedAt: now, archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null };
    threads.set(id(n), thread);
    yield* sink.write({ events: [event(id(n), "thread.created", thread, { providerInstanceId: "codex" })] });
    yield* talk(id(n), int(n === 1 ? 400 : 40));
  }
  yield* maintenance.pruneEventStore();
  for (const [threadId, thread] of threads) {
    yield* talk(threadId, int(8));
    if (rnd() < 0.5) {
      yield* sink.write({ events: [event(threadId, "thread.deleted", { ...thread, deletedAt: now, updatedAt: now }, { providerInstanceId: "codex" })] });
      if (rnd() < 0.3) yield* talk(threadId, 2);
    }
    for (let e = 0; e < int(4); e++) {
      yield* sql`INSERT INTO orchestration_v2_effect_outbox (effect_id, command_id, thread_id, effect_type, payload_json, status, last_error, available_at, created_at, updated_at) VALUES (${`effect:${threadId}:${e}`}, ${`command:${threadId}:${e}`}, ${threadId}, ${pick(["terminal.cleanup", "thread-title.generate", "thread-content.purge", "runtime-request.respond"])}, ${JSON.stringify(pick([{ title: "Private" }, { answers: { a: "Private" }, feedback: "Private", keep: 1 }, {}]))}, ${pick(["succeeded", "succeeded", "cancelled", "failed", "failed", "pending"])}, ${pick([null, "Private"])}, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`;
    }
    // Threads that came from V1, with and without their transcript.
    if (rnd() < 0.3) {
      yield* sql`INSERT INTO orchestration_v2_legacy_imports (thread_id, source_updated_at, shell_imported_at, transcript_imported_at) VALUES (${threadId}, '2026-11-01', '2026-11-01', ${pick([null, "2026-11-02"])})`;
      for (let i = 0; i < int(130); i++) {
        yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (${`v1:${threadId}:${i}`}, 'thread', ${`${pick(["", "", "other "])}${threadId}`}, ${100000 + i}, 'thread.message-sent', '2026-10-01', 'server', '{}', '{}', 1)`;
        yield* sql`INSERT INTO orchestration_command_receipts (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type) VALUES (${`v1:${threadId}:${i}`}, ${pick(["thread", "thread", "project"])}, ${threadId}, '2026-10-01', 1, 'accepted', ${pick(["legacy", "legacy", "thread.create"])})`;
      }
    }
  }
  yield* sql`DELETE FROM orchestration_v2_projection_metadata WHERE projection_name = 'legacy-receipts-through'`;
  yield* sql`UPDATE orchestration_v2_projection_metadata SET updated_at = '2026-12-01T00:00:00.000Z' WHERE projection_name = 'event-log-prune-mark'`;
  const deleted = yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NOT NULL ORDER BY thread_id LIMIT 5`;
  return deleted.map((row) => row.thread_id);
});

const purge = await run(base, seedDatabase);
{
  const d = new DatabaseSync(base);
  d.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  d.close();
}
const ts = path.join(dir, "ts.sqlite");
const blood = path.join(dir, "blood.sqlite");
fs.copyFileSync(base, ts);
fs.copyFileSync(base, blood);
console.log(`seeded ${count} threads, ${events} events, ${(fs.statSync(base).size / 1e6).toFixed(1)} MB; purging ${purge.join(", ")}`);

const summary = await run(ts, Effect.gen(function* () {
  const maintenance = yield* Maintenance.ProjectionMaintenanceV2;
  const started = performance.now();
  for (const threadId of purge) console.log(`TS purged ${threadId}: ${yield* maintenance.purgeDeletedThread(threadId)}`);
  const s = yield* maintenance.pruneEventStore();
  return `TS ${s.deletedEventCount} ${s.deletedReceiptCount} ${s.purgedRowCount} ${s.reclaimableBytes} in ${(performance.now() - started).toFixed(0)} ms`;
}));
console.log(summary);
const child = spawnSync("blood", ["test", "orch_output.one pass over a database another server wrote", "--show-output", "--release"], { cwd: repo, encoding: "utf8", env: { ...process.env, T3_MAINTENANCE_DB: blood, T3_MAINTENANCE_PURGE: purge.join(",") } });
console.log((child.stdout + child.stderr).split("\n").filter((l) => /purged|BLOOD|fail|passed=/.test(l)).join("\n"));

// Every row of every table. What a pass stamps with its own time is alike when both stamped it.
const dump = (file) => {
  const d = new DatabaseSync(file, { readOnly: true });
  const tables = d.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'orchestration_v2_message_search%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const out = {};
  for (const { name, sql } of tables) {
    const rowid = /WITHOUT ROWID/i.test(sql) ? "" : "rowid AS row_id, ";
    out[name] = d.prepare(`SELECT ${rowid}* FROM "${name}" ORDER BY 1`).all().map((row) => JSON.stringify(row).replaceAll(new RegExp(`"${today}T[^"]*"`, "g"), '"now"'));
  }
  out["search"] = ["secret", "secret a", "word word", ...Array.from({ length: count }, (_, n) => `in ${id(n)} `)].map((q) => JSON.stringify(d.prepare("SELECT rowid FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ? ORDER BY rowid").all(`"${q}"`)));
  out["integrity"] = [JSON.stringify(d.prepare("PRAGMA integrity_check").all())];
  d.close();
  return out;
};
const today = new Date().toISOString().slice(0, 10);
const [a, b, before] = [dump(ts), dump(blood), dump(base)];
let differences = 0;
let rows = 0;
let changed = 0;
for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
  const [x, y] = [a[name] ?? [], b[name] ?? []];
  rows += x.length;
  if (JSON.stringify(before[name]) !== JSON.stringify(x)) changed += 1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (differences++ < 5) console.log(`${name}[${i}]\n  TS    ${x[i]?.slice(0, 400)}\n  Blood ${y[i]?.slice(0, 400)}`);
  }
}
console.log(`${Object.keys(a).length} tables, ${rows} rows, ${changed} tables changed by the pass, ${differences} differences`);
fs.rmSync(dir, { recursive: true });
process.exit(differences === 0 && child.status === 0 ? 0 : 1);
