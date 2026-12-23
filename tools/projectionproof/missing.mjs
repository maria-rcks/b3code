// missing.mjs <database with a thread and a run> <new database>: a copy whose log ends with the event types
// no TypeScript test leaves in a database.
import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [from, to] = process.argv.slice(2);
copyFileSync(from, to);
const d = new DatabaseSync(to);
const created = d.prepare("SELECT stream_id, payload_json, occurred_at FROM orchestration_events e WHERE event_type='thread.created' AND EXISTS (SELECT 1 FROM orchestration_events r WHERE r.stream_id=e.stream_id AND r.event_type='run.created') LIMIT 1").get();
const run = d.prepare("SELECT payload_json FROM orchestration_events WHERE stream_id=? AND event_type='run.created' LIMIT 1").get(created.stream_id);
const id = created.stream_id, thread = JSON.parse(created.payload_json), r = JSON.parse(run.payload_json);
let n = 0;
const at = () => `2030-01-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const add = (type, payload, meta = {}) => { n++; d.prepare("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, 100000 + ?, ?, ?, 'server', ?, ?, 2)").run(`missing:${n}`, id, n, type, at(), JSON.stringify(payload), JSON.stringify(meta)); };
const link = (number, extra = {}) => ({ host: "github.com", repository: "o/r", number, url: `https://github.com/o/r/pull/${number}`, source: "manual", linkedAt: "2030-01-01T00:00:00.000Z", snapshot: null, stack: null, ...extra });
const t = { ...thread, pullRequests: [link(1), link(1), link(2)] };
add("thread.pinned", { ...t, pinnedAt: "2030-01-01T00:00:00.000Z", pinOrderKey: "a" });
add("thread.pin-reordered", { ...t, pinnedAt: "2030-01-01T00:00:00.000Z", pinOrderKey: "b" });
add("thread.unpinned", { ...t, pinnedAt: null, pinOrderKey: null });
add("thread.active-reordered", { ...t, activeOrderKey: "c" });
add("thread.tags-updated", { ...t, activeOrderKey: "c", tags: ["one"] });
add("thread.issue-synced", { ...t, tags: ["one"], issues: [] });
add("thread.interaction-mode-updated", { ...t, tags: ["one"], interactionMode: "plan" });
add("thread.visited", { ...t, tags: ["one"], interactionMode: "plan", lastVisitedAt: "2030-01-01T00:00:00.000Z" });
// The key is listed twice: the update stands for both.
add("thread.pull-request-link-updated", link(1, { source: "agent" }));
add("run.output-submitted", { runId: r.id, output: { value: { answer: 1 }, submittedAt: "2030-01-01T00:00:00.000Z" } });
// A lifecycle write after a submission must not take the output back.
add("run.updated", { ...r, status: "completed" }, { runId: r.id });
add("checkpoint.rollback-requested", { checkpointId: "k", scopeId: "s", requestedAt: "2030-01-01T00:00:00.000Z" });
d.close();
