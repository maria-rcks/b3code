// Turns of an ACP driver through a running server, with the scripted agent of acp/agent.mjs: a reply,
// an approval, Stop, a restart that resumes the native session, and an agent that dies.
//   [DRIVER=kiro|fx|acpRegistry|antigravity] node runs/acp.ts <server>
// Antigravity uses the stand-in `agy` of AGY (pkg/provider_antigravity/testdata/bin/agy).
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name = "blood"] = process.argv.slice(2);
const driver = process.env.DRIVER ?? "kiro";
const agent = path.join(import.meta.dirname, "../acp/agent.mjs");
fs.chmodSync(agent, 0o755);
const antigravity = driver === "antigravity";
if (antigravity) fs.chmodSync(process.env.AGY!, 0o755);
const config = driver === "acpRegistry" ? { source: "local", commandPath: agent }
  : antigravity ? { authMethod: "gemini-api-key", apiKey: "test-key", binaryPath: process.env.AGY }
  : { enabled: true, binaryPath: agent };
const environment = antigravity ? [{ name: "AGY_UNIQUE", value: "1", sensitive: false }, { name: "AGY_LOG", value: path.join(process.env.TMPDIR ?? "/tmp", `agy-${randomUUID()}.log`), sensitive: false }] : [];
const settings = { providerInstances: { [driver]: { driver, enabled: true, environment, config } } };
const modelSelection = { instanceId: driver, model: driver === "kiro" ? "auto" : driver === "antigravity" ? "antigravity-default" : "default" };
const api = await startFakeApi();
let server = await start(target(name), api.port, { settings });
let { rpc } = await session(server);
await reportActivity(rpc, server.project);
const projectId = await createProject(rpc, server.project);
let failed = false;

const rows = (table: string, threadId: string): any[] => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return (db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
  } finally {
    db.close();
  }
};
const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
const thread = async (runtimeMode: string) => {
  const threadId = randomUUID();
  await command("thread.create", { threadId, projectId, title: "acp", modelSelection, runtimeMode, interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
  return threadId;
};
const send = async (threadId: string, text: string) => {
  const messageId = randomUUID();
  await command("message.dispatch", { threadId, messageId, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
  return messageId;
};
const until = async <A>(what: string, read: () => A | undefined | false, ms = 30_000): Promise<A> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(25);
  }
};
const ended = (threadId: string, messageId: string) =>
  until("the run ends", () => {
    const run = rows("runs", threadId).find((r) => r.userMessageId === messageId);
    return run && TERMINAL_RUN.has(run.status) ? run : undefined;
  });
const replies = (threadId: string) =>
  rows("turn_items", threadId).filter((i) => i.type === "assistant_message").sort((a, b) => a.ordinal - b.ordinal).map((i) => i.text);
const expect = (what: string, got: unknown, wanted: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
};
const step = async (label: string, run: () => Promise<string>) => {
  try {
    console.log(`ok   ${label}: ${await run()}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL ${label}: ${error}`);
  }
};

let first = "";
if (driver === "kiro" || driver === "fx") {
  await step("status", async () => {
    let found: any;
    for (const end = Date.now() + 30_000; Date.now() < end; await sleep(200)) {
      found = (await rpc.call("server.getConfig", {})).providers.find((p: any) => p.instanceId === driver);
      if (found?.status === "ready") break;
    }
    expect("status", [found?.status, found?.version, found?.auth.status], ["ready", "1.0.0", "authenticated"]);
    expect("models", found.models.map((m: any) => m.slug), driver === "kiro" ? ["default", "claude-sonnet-5"] : ["default", "gateway:scripted", "codex:scripted", "grok:scripted"]);
    return `ready, ${found.version}, ${found.models.length} models`;
  });
}
if (driver === "antigravity" || driver === "fx") {
  await step("skills", async () => {
    const folder = path.join(server.project, ".agents/skills/harness-skill");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "SKILL.md"), "---\nname: harness-skill\ndescription: From the harness.\n---\n");
    const out: any = await rpc.call("server.refreshProviders", { instanceId: driver, cwd: server.project, fresh: true, workspaceSnapshotsOnDemand: true });
    const listed = out.providers.find((p: any) => p.instanceId === driver)?.workspaceSnapshots?.find((w: any) => w.cwd === server.project);
    expect("skills", listed?.skills.map((s: any) => s.name).filter((n: string) => n === "harness-skill"), ["harness-skill"]);
    return "the folder's skill is listed";
  });
}
await step("reply", async () => {
  first = await thread("full-access");
  const m = await send(first, "hello");
  expect("run", (await ended(first, m)).status, "completed");
  expect("replies", replies(first), [antigravity ? "reply: hello" : "reply 1: hello"]);
  return "completed, one reply stored";
});
await step("permission", async () => {
  const t = await thread("approval-required");
  const m = await send(t, "PERMIT please");
  const request = await until("an approval is asked", () => rows("runtime_requests", t).find((r) => r.status === "pending"));
  await command("runtime-request.respond", { threadId: t, requestId: request.id, decision: "accept" });
  expect("run", (await ended(t, m)).status, "completed");
  expect("replies", replies(t), ["permission answered once"]);
  return `asked (${request.kind}), answered with the agent's own option id, completed`;
});
await step("cancel", async () => {
  const t = await thread("full-access");
  const m = await send(t, "HANG here");
  await until("the reply starts", () => replies(t).some((r) => r.includes("working")));
  const run = rows("runs", t).find((r) => r.userMessageId === m);
  await command("run.interrupt", { threadId: t, runId: run.id });
  expect("run", (await ended(t, m)).status, "interrupted");
  const next = await send(t, "again");
  expect("next", (await ended(t, next)).status, "completed");
  expect("replies", replies(t), ["working", antigravity ? "reply: again" : "reply 2: again"]);
  return "interrupted, the next turn runs in the same session";
});
await step("restart", async () => {
  await server.stop();
  server = await start(target(name), api.port, { root: server.root, settings });
  ({ rpc } = await session(server));
  await reportActivity(rpc, server.project);
  const m = await send(first, "after the restart");
  expect("run", (await ended(first, m)).status, "completed");
  expect("replies", replies(first), antigravity ? ["reply: hello", "reply after resume: after the restart"] : ["reply 1: hello", "reply 2 after load: after the restart"]);
  return "the native session was loaded and continued";
});
await step("crash", async () => {
  const t = await thread("full-access");
  const m = await send(t, "CRASH now");
  const run = await ended(t, m);
  expect("run", run.status, "failed");
  const failure = rows("turn_items", t).find((i) => i.type === "error");
  const next = await send(t, "still there?");
  expect("next", (await ended(t, next)).status, "completed");
  return `failed with ${JSON.stringify(failure?.failure?.message ?? failure?.message)}; the next turn started a new process`;
});

if (failed) console.log("--- server output\n" + server.output().slice(-6000));
await server.stop();
api.stop();
removeRoot(server);
process.exit(failed ? 1 : 0);
