// An MCP app's note reaches the model: a note is stored for a turn item, the thread is sent another
// message, and what the fake API was told is compared between the servers.
//   node runs/app-notes.ts ts-src blood
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, launchThread, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const names = process.argv.slice(2);
const results: string[] = [];
let failed = 0;
for (const name of names) {
  const api = await startFakeApi();
  const server = await start(target(name), api.port);
  try {
    const { rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const { threadId } = await launchThread(rpc, projectId, "Say hello.");
    const db = () => new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"));
    const runs = () => {
      const open = db();
      try {
        return open.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(threadId) as any[];
      } finally {
        open.close();
      }
    };
    const idle = async (count: number) => {
      for (let i = 0; i < 400 && !(runs().length >= count && runs().every((r) => TERMINAL_RUN.has(r.status))); i++) await sleep(100);
    };
    await idle(1);
    const open = db();
    open.exec("PRAGMA busy_timeout = 5000");
    const item = open.prepare("SELECT turn_item_id FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'user_message'").get(threadId) as any;
    open.prepare("INSERT INTO mcp_app_model_context (thread_id, item_id, server, tool, text, updated_at) VALUES (?, ?, 'files', 'show', 'The app has 3 rows selected.', '2026-01-01T00:00:00.000Z')").run(threadId, item.turn_item_id);
    open.close();
    await dispatch(rpc, threadId, randomUUID(), "What did I select?");
    await idle(2);
    const told = (await api.log()).filter((e: any) => e.agent).at(-1)?.prompt ?? "";
    const note = JSON.parse(told || "[]")
      .flatMap((m: any) => (typeof m.content === "string" ? [m.content] : m.content.map((c: any) => c.text ?? "")))
      .filter((text: string) => text.includes("3 rows"))
      .join("\n")
      .replace(/turn-item[^\s"<>]*?(?=["<\s]|$)/g, "<item>")
      .replace(/mcp_app_[\w.-]+/g, "mcp_app_<item>")
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    results.push(note);
    console.log(`${name}: ${note ? JSON.stringify(note) : "the note did not reach the model"}`);
    if (!note) failed++;
    rpc.close();
  } finally {
    await server.stop();
    removeRoot(server);
    api.stop();
  }
}
const same = results.every((r) => r === results[0]);
console.log(failed || !same ? `FAIL: ${same ? "no note" : "the servers differ"}` : "same: the note reached the model on every server");
process.exit(failed || !same ? 1 : 0);
