// What follows from a run that ends, through a running server and the Claude CLI over the fake API: a message
// queued behind a turn starts by itself, and a delegated task's result wakes the thread that asked for it.
//   T3_BLOOD=<binary> node runs/children.ts <server>
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const api = await startFakeApi();
const server = await start(target(process.argv[2] ?? "blood"), api.port);
let failed = false;
const check = (what: string, ok: boolean, more: unknown = "") => {
  console.log(`${ok ? "ok" : "FAILED"} ${what} ${typeof more === "string" ? more : JSON.stringify(more)}`);
  if (!ok) failed = true;
};
try {
  const { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  const rows = (table: string, threadId: string): any[] => {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      return db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId).map((r: any) => JSON.parse(r.p));
    } finally {
      db.close();
    }
  };
  const until = async (test: () => any, ms = 45_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
      const found = test();
      if (found) return found;
    }
  };
  const send = (command: object) => rpc.call("orchestration.dispatchCommand", { commandId: randomUUID(), ...command });
  const parent = randomUUID();
  await send({ type: "thread.create", threadId: parent, projectId, title: "parent", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
  const ask = randomUUID();
  const next = randomUUID();
  await dispatch(rpc, parent, ask, "Work [[slow:20:200]]");
  const runOf = (messageId: string) => rows("runs", parent).find((r) => r.userMessageId === messageId);
  const working = await until(() => ((r) => r?.status === "running" && r)(runOf(ask)));
  check("the parent works", working !== undefined);
  await send({ type: "message.dispatch", threadId: parent, messageId: next, text: "queued one", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "queue_after_active" } });
  check("the second message waits", runOf(next)?.status === "queued");
  const commandId = randomUUID();
  await send({ type: "delegated_task.request", commandId, createdBy: "agent", creationSource: "mcp", parentThreadId: parent, parentRunId: working.id, parentNodeId: working.rootNodeId, task: "Look into it", modelSelection, runtimeMode: "full-access", interactionMode: "default", completionWake: "always" });
  const task = () => rows("subagents", parent)[0];
  check("the task runs in a thread of its own", task()?.status === "running", task()?.childThreadId);
  const ended = await until(() => TERMINAL_RUN.has(runOf(next)?.status) && runOf(next));
  check("the queued message started by itself and completed", ended?.status === "completed");
  const told = await until(() => task()?.result != null && task());
  check("the parent has the child's result", told?.status === "completed" && told.result.includes("word39"), told?.completionDelivery?.state);
  const wake = await until(() => rows("messages", parent).find((m) => m.delegatedCompletion));
  check("a wake carries it", wake?.text.includes("word39") === true && wake.delegatedCompletion.taskIds[0] === told?.id);
  const delivered = await until(() => task()?.completionDelivery?.state === "delivered");
  check("the parent took it in", delivered === true, task()?.completionDelivery?.state);
  await sleep(1500);
  check("one wake, nothing left running", rows("messages", parent).filter((m) => m.delegatedCompletion).length === 1 && rows("runs", parent).every((r) => TERMINAL_RUN.has(r.status)), rows("runs", parent).map((r) => r.status));
} catch (error) {
  failed = true;
  console.log("FAILED", String(error));
} finally {
  if (failed) console.log("--- server output\n" + server.output().slice(-4000));
  await server.stop();
  api.stop();
  removeRoot(server);
}
process.exit(failed ? 1 : 0);
