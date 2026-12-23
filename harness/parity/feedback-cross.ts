// Feedback cards an agent opens on the TypeScript server, answered by each server from the same database.
// Telemetry is off on both, so a sent report is stored and its card closes as not sent.
// Usage: node parity/feedback-cross.ts   (T3_BLOOD names the binary)
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, launchThread, watchThread } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { Rpc, exchange } from "../lib/rpc.ts";
import { CLAUDE_MODEL, removeRoot, start, target } from "../lib/server.ts";

const api = await startFakeApi();
const open = async (server: { origin: string; credential: string }) => Rpc.connect(server.origin, await exchange(server.origin, server.credential));
const CASES = [
  { name: "declined", answer: { answer: "decline" } },
  { name: "sent with its outline", answer: { answer: "send" } },
  { name: "sent with the conversation", answer: { answer: "send", includeConversation: true } },
];

const first = await start(target("ts-src"), api.port, {
  settings: { agentFeedback: { mode: "on-request" }, textGenerationModelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL } },
});
const { root, baseDir } = first;
const file = path.join(baseDir, "userdata/statev2.sqlite");
const kept = `${root}.kept`;
let failed = 0;
try {
  const rpc = await open(first);
  const projectId = await createProject(rpc, first.project);
  const threads: string[] = [];
  for (const c of CASES) {
    const report = { kind: "bug", subject: "t3_thread_read", expected: `it reads ${first.project}`, actual: "it failed for someone@example.com", workaround: "", userRequested: true, turns: 1 };
    const thread = await launchThread(rpc, projectId, `Tell them (${c.name}). [[tool:mcp__t3-code__t3_feedback:${Buffer.from(JSON.stringify(report)).toString("base64url")}]]`);
    const watch = await watchThread(rpc, thread.threadId);
    await watch.runDone(thread.messageId, 60_000);
    watch.interrupt();
    threads.push(thread.threadId);
  }
  rpc.close();
  await first.stop();
  const cards = threads.map((id) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare("SELECT turn_item_id AS id FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'feedback_request'").get(id) as { id: string } | undefined;
    db.close();
    if (!row) throw new Error(`no card in ${id}`);
    return row.id;
  });
  fs.cpSync(root, kept, { recursive: true, verbatimSymlinks: true });

  const answered = async (name: string) => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.cpSync(kept, root, { recursive: true, verbatimSymlinks: true });
    const before = new DatabaseSync(file, { readOnly: true });
    const last = (before.prepare("SELECT MAX(sequence) AS n FROM orchestration_events").get() as { n: number }).n;
    before.close();
    const server = await start(target(name), api.port, { root });
    const log: unknown[] = [];
    try {
      const rpc = await open(server);
      const other = threads.at(-1)!;
      const ask = async (label: string, payload: object) => {
        const exit: any = await rpc.request("agentFeedback.answerRequest", payload).done;
        log.push([label, exit._tag === "Success" ? (exit.value ?? null) : exit.cause]);
      };
      await ask("another thread's card", { threadId: other, turnItemId: cards[0], answer: "send" });
      for (const [i, c] of CASES.entries()) {
        await ask(c.name, { threadId: threads[i], turnItemId: cards[i], ...c.answer });
        await ask(`${c.name}, again`, { threadId: threads[i], turnItemId: cards[i], ...c.answer });
      }
      rpc.close();
    } finally {
      await server.stop();
    }
    const db = new DatabaseSync(file, { readOnly: true });
    const read = (sql: string, ...args: any[]) => db.prepare(sql).all(...args);
    const out: Record<string, unknown> = {
      answers: log,
      reports: read("SELECT * FROM agent_feedback ORDER BY id"),
      cards: read("SELECT * FROM orchestration_v2_projection_turn_items WHERE type = 'feedback_request' ORDER BY turn_item_id"),
      events: read("SELECT stream_id, stream_version, event_type, command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json FROM orchestration_events WHERE sequence > ? AND command_id LIKE 'feedback-request:%' ORDER BY sequence", last),
      receipts: read("SELECT command_id, aggregate_id, command_type, status, error FROM orchestration_command_receipts WHERE command_id LIKE 'feedback-request:%' ORDER BY command_id"),
    };
    db.close();
    return JSON.parse(JSON.stringify(out).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>"), (key, value) => (/^created_at_ms$|^createdAtMs$/.test(key) ? "<time>" : value));
  };
  const [mine, theirs] = [await answered("ts-src"), await answered("blood")];
  for (const part of Object.keys(mine)) {
    const rows = Math.max(mine[part].length, theirs[part].length);
    if (rows === 0) { failed++; console.log(`EMPTY  ${part}`); }
    for (let i = 0; i < rows; i++) {
      const [x, y] = [JSON.stringify(mine[part][i]), JSON.stringify(theirs[part][i])];
      if (x !== y) failed++;
      console.log(`${x === y ? "same  " : "DIFFER"} ${part} ${i}: ${x === y ? x?.slice(0, 160) : `\n  ${x}\n  ${y}`}`);
    }
  }
} finally {
  await first.stop();
  fs.rmSync(kept, { recursive: true, force: true });
  removeRoot(first);
}
api.stop();
process.exit(failed ? 1 : 0);
