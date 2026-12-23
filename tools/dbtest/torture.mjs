// The node:sqlite twin of `sqlreplay torture`, writing the same transactions to the same file. usage: torture.mjs DB [PAUSE_MS]
import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync(process.argv[2]);
d.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
const p = {}; const run = (sql, ...a) => (p[sql] ??= d.prepare(sql)).run(...a);
const pause = Number(process.argv[3] ?? 0), cell = new Int32Array(new SharedArrayBuffer(4));
for (;;) {
  if (pause) Atomics.wait(cell, 0, 0, pause);
  d.exec("BEGIN IMMEDIATE");
  const n = d.prepare("SELECT coalesce(max(n), 0) AS n FROM torture").get().n + 1, k = (n % 7) + 1, id = `txn:${n}`, th = `th${n % 50}`;
  const body = `message ${n} `.repeat(((n * n) % 900) + 1);
  for (let i = 0; i < k; i++) {
    const e = `${n}-${i}`;
    run("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id, actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, ?, 'message.updated', '2026-01-01', ?, 'server', json_object('text', ?), '{}', 2)", e, th, n * 10 + i, id, body);
    run("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json) VALUES (?, ?, ?, ?, 'user_message', 'running', 'x', json_object('messageId', ?))", e, th, id, n * 10 + i, e);
    run("INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, role, streaming, created_at, updated_at, payload_json) VALUES (?, ?, 'user', 0, 'x', 'x', json_object('text', ?, 'createdBy', 'user'))", e, th, body);
  }
  if (n > 40) {
    const old = `txn:${n - 40}`;
    run("DELETE FROM orchestration_v2_projection_messages WHERE message_id IN (SELECT event_id FROM orchestration_events WHERE command_id = ?)", old);
    run("DELETE FROM orchestration_v2_projection_turn_items WHERE run_id = ?", old);
    run("DELETE FROM orchestration_events WHERE command_id = ?", old);
  }
  run("INSERT INTO torture VALUES (?, ?)", n, k);
  d.exec("COMMIT");
  process.stdout.write(`${n}\n`);
}
