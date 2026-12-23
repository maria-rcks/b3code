// The tools only an agent inside a thread may call, on the trimmed server, over the home compare.ts
// seeded: the TypeScript server hands such a credential only to its own agents, so the expected answers
// here are read from WorktreeMcpService.ts and OrchestratorMcpService.ts. In a VM, after compare.ts:
//   T3_BLOOD=<binary> node tools/mcp-work/thread-tools.ts
import { spawnSync } from "node:child_process";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { http } from "../../harness/lib/rpc.ts";
import { git, start, target } from "../../harness/lib/server.ts";

const ROOT = "/tmp/mcp-work-home";
spawnSync("rm", ["-rf", ROOT]);
spawnSync("cp", ["-a", `${ROOT}.seed`, ROOT]);
const server = await start(target("blood"), 9, { root: ROOT, env: { T3_WORK_THREADS: "agent-thread:devReplay" } });
const token = /^Agent: agent-thread Bearer (\S+)$/m.exec(server.output())![1]!;
const headers = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const send = (method: string, params: object, session?: string) =>
  http(server.origin, "POST", "/mcp", { token, json: { jsonrpc: "2.0", id: 1, method, params }, headers: { ...headers, ...(session ? { "mcp-session-id": session } : {}) } });
const session = (await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent", version: "1" } })).headers["mcp-session-id"]!;
const call = async (name: string, input: object = {}) => {
  const { body } = await send("tools/call", { name, arguments: input }, session);
  const said = body.result?.structuredContent ?? JSON.parse(body.result?.content?.[0]?.text ?? JSON.stringify(body.error));
  console.log(`${name} ${JSON.stringify(input)}\n   ${JSON.stringify(said).slice(0, 700)}`);
  return said;
};
const refused = async (name: string, input: object, code: string, message: string | RegExp) => {
  const said = await call(name, input);
  assert.equal(said.code, code);
  if (typeof message === "string") assert.equal(said.message, message);
  else assert.match(said.message, message);
};
const database = path.join(ROOT, "base/userdata/statev2.sqlite");
const project = path.join(ROOT, "project");

try {
  assert.deepEqual(await call("t3_worktree_status"), { attached: false, worktreePath: null, branch: null, projectWorkspaceRoot: project, defaultStartFromOrigin: true });
  assert.ok((await call("t3_worktree_list")).refs.some((ref: any) => ref.name === "feature/one" && ref.worktreePath === path.join(ROOT, "tree")));
  const idle = "The calling provider no longer owns an active thread run.";
  await refused("t3_worktree_handoff", { branch: "agent/work" }, "parent_not_active", idle);
  await refused("delete_scheduled_task", { scheduledTaskId: "x" }, "parent_not_active", idle);

  // A run in progress, as the engine would have written it.
  const db = new DatabaseSync(database);
  const now = new Date().toISOString();
  const run = {
    id: "run-live", threadId: "agent-thread", ordinal: 1, providerInstanceId: "devReplay", modelSelection: { instanceId: "devReplay", model: "default" }, providerThreadId: null,
    userMessageId: "m1", rootNodeId: null, activeAttemptId: null, status: "running", requestedAt: now, startedAt: now, completedAt: null, checkpointId: null, contextHandoffId: null,
  };
  const put = (table: string, values: Record<string, any>, json: object) => {
    values.payload_json = JSON.stringify(json);
    for (const c of db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>)
      if (values[c.name] === undefined && c.notnull && c.dflt_value === null) values[c.name] = c.name.endsWith("_instance_id") ? "devReplay" : "";
    db.prepare(`INSERT INTO ${table} (${Object.keys(values)}) VALUES (${Object.keys(values).map(() => "?")})`).run(...Object.values(values));
  };
  put("orchestration_v2_projection_runs", { run_id: run.id, thread_id: run.threadId, ordinal: 1, provider: "acpRegistry", provider_thread_id: "pt-live", status: "running", requested_at: now }, { ...run, providerThreadId: "pt-live" });
  put("orchestration_v2_projection_provider_threads", { provider_thread_id: "pt-live", thread_id: run.threadId, provider: "acpRegistry", status: "active", first_run_ordinal: 1, last_run_ordinal: 1, updated_at: now }, {
    id: "pt-live", driver: "acpRegistry", providerInstanceId: "devReplay", providerSessionId: null, appThreadId: run.threadId, ownerNodeId: null, nativeThreadRef: null, nativeConversationHeadRef: null,
    status: "active", firstRunOrdinal: 1, lastRunOrdinal: 1, handoffIds: [], forkedFrom: null, pendingBackgroundTasks: [], createdAt: now, updatedAt: now,
  });

  // A task bound to the calling thread, in its project and at its modes.
  const task = await call("schedule_task", { prompt: "Look again", schedule: { type: "interval", everyMs: 60_000 } });
  assert.equal(task.boundThreadId, "agent-thread");
  assert.equal(task.projectId, "seed-project");
  const moved = await call("schedule_task", { scheduledTaskId: task.scheduledTaskId, bindToCurrentThread: false });
  assert.equal(moved.boundThreadId, null);
  assert.equal((await call("schedule_task", { scheduledTaskId: task.scheduledTaskId, bindToCurrentThread: true })).boundThreadId, "agent-thread");
  await refused("schedule_task", { scheduledTaskId: task.scheduledTaskId, bindToCurrentThread: false, freshSession: true }, "invalid_request", /^To move this task to a new thread/);
  await refused("schedule_task", { prompt: "x", projectId: "other-project", bindToCurrentThread: true, schedule: { type: "interval", everyMs: 60_000 } }, "invalid_request", "bindToCurrentThread binds to this thread, which belongs to a different project.");
  assert.equal((await call("list_scheduled_tasks")).tasks.length, 1);
  assert.deepEqual(await call("delete_scheduled_task", { scheduledTaskId: task.scheduledTaskId }), { scheduledTaskId: task.scheduledTaskId, deleted: true });

  // A secret the user never gave.
  await refused("t3_mcp_server_update", { name: "s", server: { url: "https://a.test", headers: { K: { secretRef: "secret-ref:nope" } } } }, "invalid_request", /^That secretRef/);

  // Handing off.
  await refused("t3_worktree_handoff", { branch: "feature/one" }, "invalid_request", `Branch 'feature/one' already exists and is checked out at '${path.join(ROOT, "tree")}'. Choose a different branch name, or delete the existing branch and its worktree first.`);
  await refused("t3_worktree_handoff", { branch: "agent/none", baseRef: "no-such-branch", startFromOrigin: false }, "operation_failed", /^Unable to create the worktree: Git command failed in GitVcsDriver.createWorktree/);
  assert.equal(git(project, "branch", "--list", "agent/none"), "");
  const done = await call("t3_worktree_handoff", { branch: "agent/work", startFromOrigin: true, continuationPrompt: "Go on here." });
  assert.equal(done.branch, "agent/work");
  assert.equal(done.baseRef, "main");
  assert.equal(done.startedFromOrigin, true);
  assert.ok(done.worktreePath.startsWith(path.join(ROOT, "base/worktrees/project/agent-work-")));
  assert.deepEqual(done.setupScript, { status: "started", scriptName: "Setup", terminalId: "setup-setup" });
  assert.equal(done.continuation.status, "scheduled");
  assert.equal(git(done.worktreePath, "rev-parse", "HEAD"), git(path.join(ROOT, "origin.git"), "rev-parse", "main"));
  assert.equal(git(done.worktreePath, "rev-parse", "--abbrev-ref", "HEAD").trim(), "agent/work");
  assert.equal(git(project, "config", "branch.agent/work.t3-merge-base-ref").trim(), "refs/remotes/origin/main");
  const row = JSON.parse((db.prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = 'agent-thread'").get() as any).payload_json);
  assert.equal(row.worktreePath, done.worktreePath);
  assert.equal(row.branch, "agent/work");
  const said = db.prepare("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = 'agent-thread'").all().map((m: any) => JSON.parse(m.payload_json).text);
  assert.ok(said.includes("Go on here."), JSON.stringify(said));
  const ran = path.join(done.worktreePath, "setup-ran.txt");
  for (let i = 0; i < 100 && !fs.existsSync(ran); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fs.readFileSync(ran, "utf8").trim(), done.worktreePath);
  assert.equal((await call("t3_worktree_status")).attached, true);
  await refused("t3_worktree_handoff", { branch: "agent/again" }, "already_in_worktree", `Thread 'agent-thread' is already attached to worktree '${done.worktreePath}'.`);
  db.close();
  console.log("every thread tool answered as expected");
} catch (error) {
  console.error(server.output().slice(-2500));
  throw error;
} finally {
  await server.stop();
}
