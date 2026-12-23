// Calls the project, worktree, workflow, theme, environment and schedule tools on both real servers, as
// an outside client signed in by OAuth, over copies of one home the TypeScript server seeded, and
// compares every answer. In a VM:
//   T3_BLOOD=<binary> node tools/mcp-work/compare.ts [--only <text>] [--verbose]
// The servers run one after the other at the same paths, so only ids and times differ.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { startFakeApi } from "../../harness/lib/fakeApi.ts";
import { exchange, http, Rpc } from "../../harness/lib/rpc.ts";
import { CHECKOUT, CLAUDE_MODEL, git, makeRepo, start, target, type Server } from "../../harness/lib/server.ts";

const { values: args } = parseArgs({ options: { only: { type: "string" }, verbose: { type: "boolean", default: false } } });
const ROOT = "/tmp/mcp-work-home";
const model = { instanceId: "claudeAgent", model: CLAUDE_MODEL };

const RELEASE = `
const { step, ask, stop, title, tags, workflow } = T3;
export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(\`Release \${payload.name}\`);
    yield* tags(["ship"]);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", { title: \`Ship \${payload.name}? \${notes}\`, choices: ["Ship", "Hold"], kind: "release" });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
`;

const HOOKS = `export default T3.workflow("hooks", { version: 1, payload: T3.WebhookRequest, triggers: [T3.webhook("in"), T3.webhook("a.b")] }, () => Effect.void);\n`;

const theme = { name: "Sea", appearance: "dark", canvas: "#001122", accent: "#33aaff", css: ".composer { border: 0 }" };

/** What both servers start from, made by the TypeScript one. */
const seed = async (apiPort: number) => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const base = path.join(ROOT, "base");
  for (const dir of ["base/userdata/themes", "base/workflows", "home"]) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
  const origin = makeRepo(path.join(ROOT, "origin"));
  git(ROOT, "clone", "-q", "--bare", origin, "origin.git");
  makeRepo(path.join(ROOT, "project"));
  git(path.join(ROOT, "project"), "remote", "add", "origin", path.join(ROOT, "origin.git"));
  git(path.join(ROOT, "project"), "branch", "feature/one");
  git(path.join(ROOT, "project"), "worktree", "add", "-q", path.join(ROOT, "tree"), "feature/one");
  makeRepo(path.join(ROOT, "other"));
  fs.mkdirSync(path.join(ROOT, "plain"));
  fs.writeFileSync(path.join(base, "userdata/themes/forest.json"), JSON.stringify({ name: "Forest", appearance: "light", colors: { canvas: "#eeffee" } }));
  fs.writeFileSync(path.join(base, "userdata/themes/forest.png"), "png");
  fs.writeFileSync(path.join(base, "userdata/themes/broken.json"), "{");
  fs.writeFileSync(path.join(base, "workflows/release.ts"), RELEASE);
  fs.writeFileSync(path.join(base, "workflows/hooks.ts"), HOOKS);
  fs.writeFileSync(
    path.join(base, "userdata/settings.json"),
    JSON.stringify({
      textGenerationModelSelection: model,
      enableProviderUpdateChecks: false,
      linkedEnvironmentsEnabled: true,
      // For thread-tools.ts: the only provider the trimmed server runs.
      providerInstances: { devReplay: { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(CHECKOUT, "apps/server/scripts/dev-replay-agent.ts")] } } },
      mcpServers: { local: { enabled: true, transport: { type: "stdio", command: "run", args: ["-x"], env: [{ name: "KEY", value: "s3cret", sensitive: true }] } } },
    }),
  );
  const server = await start(target("ts-src"), apiPort, { root: ROOT });
  const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
  const project = async (projectId: string, workspaceRoot: string, more: object = {}) =>
    rpc.call("projects.mutate", { type: "project.create", commandId: `seed-${projectId}`, projectId, title: projectId, workspaceRoot, ...more });
  await project("seed-project", path.join(ROOT, "project"), { defaultModelSelection: model, scripts: [{ id: "setup", name: "Setup", command: "pwd > setup-ran.txt", icon: "play", runOnWorktreeCreate: true }] });
  await project("other-project", path.join(ROOT, "other"));
  await rpc.call("projects.ensureScratch", {}).catch((error) => console.error(`scratch: ${error.message}`));
  for (const [threadId, worktreePath, branch] of [["seed-thread", null, null], ["tree-thread", path.join(ROOT, "tree"), "feature/one"], ["agent-thread", null, null]] as const)
    await rpc.call("orchestration.dispatchCommand", {
      type: "thread.create", commandId: `seed-${threadId}`, createdBy: "user", creationSource: "web", threadId, projectId: "seed-project", title: threadId,
      modelSelection: threadId === "agent-thread" ? { instanceId: "devReplay", model: "default" } : model, runtimeMode: "full-access", interactionMode: "default", branch, worktreePath,
    });
  rpc.close();
  await server.stop();
};

interface Step { label: string; result: any }
type Access = "full-access" | "auto" | "read-only";

class Client {
  steps: Step[] = [];
  tokens = new Map<Access, { token: string; session: string }>();
  id = 0;
  server: Server;
  owner: string;
  constructor(server: Server, owner: string) {
    this.server = server;
    this.owner = owner;
  }

  async signIn(access: Access) {
    const known = this.tokens.get(access);
    if (known) return known;
    const { origin } = this.server;
    const redirect = "http://127.0.0.1:9/callback";
    const post = (url: string, options: object) => http(origin, "POST", url, options);
    const link = access === ("link" as string);
    const client = (await post("/oauth/mcp/register", { json: { client_name: `outside ${access}`, redirect_uris: [redirect], ...(link ? { software_id: "t3code-peer-link" } : {}) } })).body.client_id;
    const verifier = "mcp-work-verifier-0123456789abcdefghijklmnopq";
    const authorization = {
      response_type: "code", client_id: client, redirect_uri: redirect, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256", state: "s1", resource: `${origin}/mcp`,
    };
    const granted = link ? "full-access" : access;
    const pairing = await post("/api/auth/pairing-token", { token: this.owner, json: link ? { access: granted, purpose: "peer-link" } : { access } });
    const decision = await post("/oauth/mcp/decision", { json: { authorization, decision: { _tag: "pairing-code", access: granted, code: pairing.body.credential } } });
    const code = new URL(decision.body.redirectTo).searchParams.get("code")!;
    const issued = await post("/oauth/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: client, code_verifier: verifier, resource: `${origin}/mcp` } });
    const token = issued.body.access_token as string;
    const hello = await this.send(token, undefined, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "work", version: "1" } });
    const session = { token, session: hello.headers["mcp-session-id"]! };
    this.tokens.set(access, session);
    return session;
  }

  send(token: string, session: string | undefined, method: string, params: object) {
    return http(this.server.origin, "POST", "/mcp", {
      token,
      json: { jsonrpc: "2.0", id: ++this.id, method, params },
      headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(session ? { "mcp-session-id": session } : {}) },
    });
  }

  /** Calls a tool and records the whole JSON-RPC answer; gives back what it answered. */
  async call(name: string, input: object = {}, options: { as?: Access; label?: string; shape?: boolean } = {}) {
    const { token, session } = await this.signIn(options.as ?? "full-access");
    const answer = await this.send(token, session, "tools/call", { name, arguments: input });
    const { id: _id, ...body } = answer.body ?? {};
    const label = `${name} ${options.label ?? JSON.stringify(input)}${options.as ? ` as ${options.as}` : ""}`;
    this.steps.push({ label, result: options.shape ? shapeOf(body) : body });
    return body.result?.structuredContent;
  }
}

/** Keys and types: for what measures the machine. */
const shapeOf = (value: any): any => {
  if (Array.isArray(value)) return value.map(shapeOf);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "text" ? shapeOf(JSON.parse(v as string)) : shapeOf(v)]));
  return value === null ? "null" : typeof value;
};

const script = async (c: Client) => {
  const at = (...parts: string[]) => path.join(ROOT, ...parts);
  // environment
  await c.call("t3_environment_read", {}, { shape: true });
  await c.call("t3_environment_read", { environmentId: "elsewhere" });
  await c.call("t3_environment_read", {}, { shape: true, as: "read-only" });
  await c.call("t3_environment_preferences_update", { newWorktreesStartFromOrigin: false }, { as: "auto" });
  await c.call("t3_environment_preferences_update", { newWorktreesStartFromOrigin: false }, { as: "read-only" });
  await c.call("t3_environment_preferences_update", { environmentId: "elsewhere", newWorktreesStartFromOrigin: false }, { as: "auto" });
  await c.call("t3_environment_preferences_update", { environmentId: "elsewhere", newWorktreesStartFromOrigin: false });
  await c.call("t3_environment_preferences_update", { defaultThreadEnvMode: "worktree", newWorktreesStartFromOrigin: true, backgroundActivity: { profile: "battery-saver" }, sourceControlWritingStyle: { mode: "custom", customInstructions: "Short. ".repeat(900) } }, { label: "everything" });
  await c.call("t3_environment_preferences_update", { defaultThreadEnvMode: null, sourceControlWritingStyle: { customInstructions: "" } });
  await c.call("t3_environment_preferences_update", {});
  await c.call("t3_environment_preferences_update", { backgroundActivity: { profile: "custom" } });
  // MCP servers
  await c.call("t3_mcp_servers_read");
  await c.call("t3_mcp_servers_read", { projectId: "seed-project" });
  await c.call("t3_mcp_servers_read", { projectId: "nope" });
  const put = (name: string, server: object | null, projectId?: string, as?: Access) => c.call("t3_mcp_server_update", { ...(projectId ? { projectId } : {}), name, server }, { as });
  await put("linear", { url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer ${LINEAR}", "X-Team": "a" }, oauth: { clientId: "c1", clientSecret: "plain" } });
  await put("local", { command: "run2", env: { KEY: { stored: true }, PLAIN: "x" } });
  await put("local", { url: "https://mcp.example.test/x", headers: { KEY: { stored: true } } });
  await put("linear", { url: "https://mcp.example.test/mcp", oauth: { clientId: "c1", clientSecret: { stored: true } } });
  await put("linear", { url: "https://mcp.example.test/mcp", headers: { A: { secretRef: "secret-ref:x" } } });
  await put("both", { url: "https://a.test", command: "x" });
  await put("neither", {});
  await put("mixed", { command: "x", headers: { A: "b" } });
  await put("mixed", { url: "https://a.test", args: ["x"] });
  await put("mixed", { command: "x", oauth: { clientId: "y" } });
  await put("bad name!", { command: "x" });
  await put("local", { enabled: false }, "seed-project");
  await put("own", { command: "mine", args: ["--fast"], enabled: false }, "seed-project");
  await put("ghost", { enabled: true }, "seed-project");
  await put("own", { args: ["x"] }, "seed-project");
  await put("own", null, "seed-project");
  await put("own", { command: "x" }, "nope");
  await put("linear", null, undefined, "auto");
  await put("linear", null);
  await c.call("t3_mcp_servers_read", { projectId: "seed-project" }, { label: "after" });
  await c.call("t3_mcp_servers_read", {}, { label: "after" });
  // themes
  await c.call("t3_theme_read");
  await c.call("t3_theme_read", { themeId: "forest" });
  await c.call("t3_theme_read", { themeId: "nope" });
  await c.call("t3_theme_set", {});
  await c.call("t3_theme_set", { theme, appearance: "dark" });
  await c.call("t3_theme_set", { themeId: "sea", theme });
  await c.call("t3_theme_set", { themeId: "sea", theme: { ...theme, name: "Sea two", variants: { light: { canvas: "#ffffff" } }, css: undefined } });
  await c.call("t3_theme_set", { themeId: "bad", theme: { ...theme, css: "@import 'x';" } });
  await c.call("t3_theme_set", { themeId: "bad", theme: { name: "Bad", appearance: "light" } });
  await c.call("t3_theme_set", { themeId: "ocean", theme });
  await c.call("t3_theme_set", { themeId: "Not Valid" });
  await c.call("t3_theme_set", { themeId: "missing" });
  await c.call("t3_theme_set", { themeId: "ember", appearance: "light" });
  await c.call("t3_theme_set", { themeId: "t3-code" });
  await c.call("t3_theme_set", { appearance: "system" });
  await c.call("t3_theme_set", { appearance: "system" }, { as: "auto" });
  await c.call("t3_theme_set", { themeId: "forest" });
  await c.call("t3_theme_read", { themeId: "sea" }, { label: "after" });
  c.steps.push({ label: "sea.json", result: fs.readFileSync(at("base/userdata/themes/sea.json"), "utf8") });
  c.steps.push({ label: "themes folder", result: fs.readdirSync(at("base/userdata/themes")).sort() });
  // projects
  await c.call("t3_project_list");
  await c.call("t3_project_list", { limit: 1 });
  await c.call("t3_project_list", { cursor: 1, limit: 1 });
  await c.call("t3_project_list", { cursor: 40, limit: 1000 });
  await c.call("t3_project_list", { environmentId: "elsewhere" });
  await c.call("t3_project_read", { projectId: "seed-project" });
  await c.call("t3_project_read", { projectId: "nope" });
  const plain = await c.call("t3_project_create", { title: "Plain", workspaceRoot: at("plain") });
  await c.call("t3_project_create", { title: "Again", workspaceRoot: at("plain") });
  await c.call("t3_project_create", { title: "Gone", workspaceRoot: at("not-there") });
  await c.call("t3_project_create", { title: "Made", workspaceRoot: at("made"), createWorkspaceRootIfMissing: true, scripts: [{ id: "a", name: "A", command: "true", icon: "play", runOnWorktreeCreate: false }] });
  await c.call("t3_project_create", { title: "Model", workspaceRoot: at("other"), defaultModelSelection: model });
  await c.call("t3_project_create", { title: "Model", workspaceRoot: at("other"), defaultModelSelection: null });
  await c.call("t3_project_create", { title: "Extra", scripts: [{ id: "a", name: "A", command: "true", icon: "play", runOnWorktreeCreate: false }] });
  await c.call("t3_project_create", { title: "My new thing" });
  await c.call("t3_project_create", { title: "No" }, { as: "read-only" });
  await c.call("t3_project_create", { title: "No" }, { as: "auto" });
  const update = (projectId: string, change: object) => c.call("t3_project_update", { projectId, ...change }, { label: JSON.stringify(change) });
  const id = plain?.id ?? "x";
  await update(id, { title: "Renamed", defaultModelSelection: model, autoPull: true });
  await update(id, { defaultModelSelection: null, scripts: [{ id: "b", name: "B", command: "ls", icon: "play", runOnWorktreeCreate: false }] });
  await update(id, { workspaceRoot: at("other") });
  await update(id, { workspaceRoot: at("nowhere") });
  await update(id, { trackedFolders: [{ path: "relative" }] });
  await update(id, {});
  await update("nope", { title: "x" });
  await c.call("t3_project_delete", { projectId: "seed-project" });
  await c.call("t3_project_delete", { projectId: id }, { label: "plain" });
  await c.call("t3_project_delete", { projectId: id }, { label: "plain again" });
  await c.call("t3_project_delete", { projectId: "nope" });
  const all = await c.call("t3_project_list", { limit: 100 });
  const scratch = all?.projects?.find((p: any) => p.workspaceRoot.endsWith("/scratch"));
  if (scratch) await c.call("t3_project_delete", { projectId: scratch.id, force: true }, { label: "scratch" });
  await c.call("t3_project_clone", { remoteUrl: at("origin.git"), destinationPath: at("cloned") });
  await c.call("t3_project_clone", { remoteUrl: at("origin.git"), destinationPath: at("cloned") }, { label: "into a full folder" });
  await c.call("t3_project_clone", { remoteUrl: at("missing.git"), destinationPath: at("cloned-2") });
  await c.call("t3_project_clone", { destinationPath: at("cloned-3") });
  await c.call("t3_project_clone", { remoteUrl: "x", destinationPath: at("cloned-3") }, { as: "read-only" });
  // worktrees
  await c.call("t3_worktree_list");
  await c.call("t3_worktree_list", { threadId: "seed-thread" });
  await c.call("t3_worktree_list", { threadId: "tree-thread", query: "one", refKind: "local", limit: 5 });
  await c.call("t3_worktree_list", { threadId: "tree-thread", limit: 1 });
  await c.call("t3_worktree_list", { threadId: "nope" });
  await c.call("t3_worktree_list", { threadId: "seed-thread" }, { as: "read-only" });
  // schedules
  await c.call("list_scheduled_tasks");
  const plan = { projectId: "seed-project", prompt: "Check the queue\nand report", schedule: { type: "interval", everyMs: 3_600_000 } };
  const save = (input: object, as?: Access) => c.call("schedule_task", input, { as });
  const hourly = await save({ ...plan });
  const once = await save({ ...plan, title: "Later\nsecond line", enabled: false, freshSession: true, schedule: { type: "once", runAt: "2099-01-01T10:00:00+02:00" }, clientRequestId: "r 1" });
  await save({ ...plan, title: "Later", schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] }, clientRequestId: "r 1" });
  await save({ ...plan, schedule: { type: "once", runAt: "2001-01-01T10:00:00Z" } });
  const hook = await save({ ...plan, title: "Hook", schedule: { type: "webhook", signature: { header: "X-Sig", encoding: "hex", prefix: "sha256=", secret: "abc" } } });
  await save({ ...plan, schedule: { type: "webhook", signature: { header: "X-Sig", encoding: "hex", prefix: "", secretRef: "secret-ref:x" } } });
  await save({ projectId: "seed-project", prompt: "x" });
  await save({ prompt: "x", schedule: plan.schedule });
  await save({ ...plan, projectId: "nope" });
  await save({ ...plan, projectId: "other-project" });
  await save({ ...plan, bindToCurrentThread: true });
  await save({ ...plan }, "read-only");
  await save({ ...plan, title: "Auto" }, "auto");
  await save({ ...plan, environmentId: "elsewhere" });
  const edit = (task: any, change: object, as?: Access) => c.call("schedule_task", { scheduledTaskId: task?.scheduledTaskId ?? "x", ...change }, { as, label: `edit ${task?.title} ${JSON.stringify(change)}` });
  await edit(hourly, { title: "Hourly", prompt: "New words" });
  await edit(hourly, { enabled: false });
  await edit(hourly, { schedule: { type: "fixed_time", timeOfDay: "7:05" }, enabled: true });
  await edit(hourly, { freshSession: true });
  await edit(hourly, { freshSession: false });
  await edit(hourly, { bindToCurrentThread: true });
  await edit(hourly, { bindToCurrentThread: false });
  await edit(hourly, { title: "x" }, "auto");
  await edit(once, { enabled: true });
  await edit(hook, { title: "Hook two" });
  await edit({ scheduledTaskId: "nope" }, { title: "x" });
  await c.call("list_scheduled_tasks", {}, { label: "after" });
  await c.call("list_scheduled_tasks", { projectId: "other-project" });
  await c.call("list_scheduled_tasks", { scheduledTaskId: hourly?.scheduledTaskId ?? "x" }, { label: "one", as: "read-only" });
  await c.call("run_scheduled_task_now", { taskId: "nope" });
  await c.call("run_scheduled_task_now", { taskId: hook?.scheduledTaskId ?? "x" }, { label: "webhook" });
  await c.call("run_scheduled_task_now", { taskId: "nope" }, { as: "auto" });
  await c.call("delete_scheduled_task", { scheduledTaskId: hourly?.scheduledTaskId ?? "x" }, { label: "hourly", as: "auto" });
  await c.call("delete_scheduled_task", { scheduledTaskId: hourly?.scheduledTaskId ?? "x" }, { label: "hourly" });
  await c.call("delete_scheduled_task", { scheduledTaskId: hourly?.scheduledTaskId ?? "x" }, { label: "hourly again" });
  await c.call("delete_scheduled_task", { scheduledTaskId: "nope" }, { as: "read-only" });
  // workflows
  const flow = (action: string, input: object = {}, as?: Access, label?: string) => c.call("t3_workflow", { action, ...input }, { as, label: `${action} ${label ?? JSON.stringify(input)}` });
  for (const action of ["list", "hooks", "start", "read"]) await flow(action, action === "read" ? { runId: "x" } : action === "start" ? { workflow: "release", idempotencyKey: "off" } : {}, undefined, "while off");
  const rpc = await Rpc.connect(c.server.origin, c.owner);
  await rpc.call("server.updateSettings", { patch: { workflowsEnabled: true } });
  rpc.close();
  for (let i = 0; i < 100; i++) {
    const { token, session } = await c.signIn("full-access");
    const hooks = await c.send(token, session, "tools/call", { name: "t3_workflow", arguments: { action: "hooks" } });
    if (hooks.body.result?.structuredContent?.hooks?.length) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await flow("hooks");
  await flow("list");
  await flow("questions");
  await flow("read");
  await flow("read", { runId: "nope" });
  await flow("start", { workflow: "release" });
  await flow("start", { idempotencyKey: "k" });
  await flow("start", { workflow: "nope", idempotencyKey: "k" });
  await flow("start", { workflow: "release", idempotencyKey: "k" }, "auto");
  await flow("hooks", {}, "auto");
  await flow("cancel", { runId: "x" }, "read-only");
  const settle = async (runId: string, ready: (run: any) => boolean) => {
    const { token, session } = await c.signIn("full-access");
    for (let i = 0; i < 200; i++) {
      const read = await c.send(token, session, "tools/call", { name: "t3_workflow", arguments: { action: "read", runId } });
      if (ready(read.body.result?.structuredContent)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    console.error(`${c.server.target.name}: run ${runId} never settled`);
  };
  const begin = async (key: string) => {
    const { token, session } = await c.signIn("full-access");
    const started = await c.send(token, session, "tools/call", { name: "t3_workflow", arguments: { action: "start", workflow: "release", input: { name: key }, idempotencyKey: key } });
    const runId = started.body.result?.structuredContent?.run?.runId ?? "x";
    await settle(runId, (run) => run?.questions?.length > 0);
    return runId as string;
  };
  const one = await begin("one");
  await flow("start", { workflow: "release", input: { name: "one" }, idempotencyKey: "one" }, undefined, "the same key");
  await flow("questions", {}, "read-only");
  await flow("questions", { kind: "release" });
  await flow("questions", { kind: "other" });
  await flow("signal", { runId: one, wait: "ship" }, undefined, "without a value");
  await flow("signal", { runId: one, value: 1 }, undefined, "without a wait");
  await flow("signal", { runId: one, wait: "ship", workflow: "release", channel: "c", value: 1 }, undefined, "both ways");
  await flow("signal", { runId: one, wait: "ship", value: { choice: "Maybe" } }, undefined, "a wrong choice");
  await flow("signal", { runId: one, wait: "ship", value: { choice: "Ship" }, signalId: "s1" }, undefined, "ship it");
  await flow("signal", { runId: one, wait: "ship", value: { choice: "Ship" }, signalId: "s1" }, undefined, "ship it again");
  await settle(one, (run) => run?.run.endedAt !== null);
  await flow("read", { runId: one }, undefined, "shipped");
  await flow("resume", { runId: one }, undefined, "an ended run");
  await flow("signal", { workflow: "release", channel: "later", value: "kept", signalId: "s2" });
  const two = await begin("two");
  await flow("withdraw", { runId: two }, undefined, "without a wait");
  await flow("withdraw", { runId: two, wait: "ship", reason: "not now" }, undefined, "two");
  await settle(two, (run) => run?.run.endedAt !== null);
  await flow("withdraw", { runId: two, wait: "ship" }, undefined, "two again");
  await flow("withdraw", { runId: "nope", wait: "ship" });
  const three = await begin("three");
  await flow("cancel", { runId: three, reason: "enough" }, undefined, "three");
  await flow("cancel", { runId: "nope" });
  await flow("resume", { runId: "nope" });
  await flow("list", { status: "cancelled" });
  await flow("list", { tag: "ship" });
  await flow("list", { tag: "nope" });
  await flow("list", { subject: "https://example.test/1" });
  await flow("list", {}, undefined, "after");
  await flow("store_set", { key: "a/1", value: { n: 1 } });
  await flow("store_set", { key: "a/2", value: null });
  await flow("store_set", { key: "b", value: [1, "x"] });
  await flow("store_set", { key: "b" });
  await flow("store_set", { value: 1 });
  await flow("store", { key: "a/" });
  await flow("store");
  await flow("store_delete", { key: "a/1" });
  await flow("store", {}, "read-only");
  // launching, running a task now, importing over a link, and a client that defers tools
  const running = await save({ ...plan, title: "Run me", schedule: { type: "interval", everyMs: 3_600_000 } });
  await c.call("run_scheduled_task_now", { taskId: running?.scheduledTaskId ?? "x" }, { label: "a task" });
  await c.call("t3_thread_launch", { projectId: "seed-project", title: "Launched", modelSelection: model, message: "Say hello.", clientRequestId: "launch-1" }, { label: "with a message" });
  await c.call("t3_thread_launch", { projectId: "seed-project", title: "Launched", modelSelection: model, message: "Say hello.", clientRequestId: "launch-1" }, { label: "again" });
  await c.call("t3_thread_launch", { projectId: "seed-project", title: "Idle", modelSelection: model }, { label: "idle" });
  await c.call("t3_thread_launch", { scratch: true, title: "Scratch", modelSelection: model }, { label: "scratch" });
  await c.call("t3_thread_launch", { projectId: "nope", title: "x", modelSelection: model }, { label: "no project" });
  await c.call("t3_thread_launch", { projectId: "seed-project", title: "x" }, { label: "no model" });
  await c.call("t3_thread_launch", { projectId: "seed-project", title: "x", modelSelection: model, scratch: true }, { label: "scratch and a project" });
  const links = await Rpc.connect(c.server.origin, c.owner);
  await links.call("server.updateSettings", { patch: { linkedEnvironmentsEnabled: true } });
  links.close();
  await c.call("t3_environment_links", {}, { label: "no links" });
  await c.call("t3_environment_unlink", { environmentId: "far" }, { label: "not linked" });
  const imported = { source: { environmentId: "far", threadId: "t-1", handoffId: "h-1" }, projectId: "seed-project", title: "Moved", modelSelection: model, messages: [{ role: "user", text: "hi", createdAt: "2026-01-01T00:00:00.000Z" }, { role: "assistant", text: "hello", createdAt: "2026-01-01T00:00:01.000Z" }] };
  await c.call("t3_thread_import", imported, { label: "not a link" });
  await c.call("t3_thread_import", imported, { label: "over a link", as: "link" as Access });
  await c.call("t3_thread_import", imported, { label: "over a link again", as: "link" as Access });
  const deferred = async (method: string, params: object, label: string) => {
    const { token } = await c.signIn("full-access");
    const headers = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "t3-tool-exposure": "deferred-proxy" };
    const hello = await http(c.server.origin, "POST", "/mcp", { token, headers, json: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "work", version: "1" } } } });
    const answer = await http(c.server.origin, "POST", "/mcp", { token, headers: { ...headers, "mcp-session-id": hello.headers["mcp-session-id"]! }, json: { jsonrpc: "2.0", id: 2, method, params } });
    const { id: _id, ...body } = answer.body ?? {};
    c.steps.push({ label, result: body });
  };
  await deferred("tools/call", { name: "tool_search", arguments: { query: "theme" } }, "tool_search theme");
  await deferred("tools/call", { name: "tool_call", arguments: { name: "t3_theme_read", arguments: {} } }, "tool_call t3_theme_read");
};

const record = async (name: string, apiPort: number) => {
  spawnSync("rm", ["-rf", ROOT]);
  spawnSync("cp", ["-a", `${ROOT}.seed`, ROOT]);
  const server = await start(target(name), apiPort, { root: ROOT });
  const client = new Client(server, await exchange(server.origin, server.credential));
  try {
    await script(client);
  } catch (error) {
    console.error(`${name} stopped: ${(error as Error).stack}\n${server.output().slice(-1500)}`);
  }
  await server.stop();
  return { steps: client.steps, port: server.port };
};

/** Ids and times by order of appearance, so an id that is reused wrongly still shows. */
const normalizer = (port: number) => {
  const seen = new Map<string, string>();
  const name = (kind: string) => (text: string) => {
    if (!seen.has(text)) seen.set(text, `<${kind} ${seen.size}>`);
    return seen.get(text)!;
  };
  return (value: unknown) =>
    JSON.stringify(value)
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, (t) => (t.startsWith("20") && !t.startsWith("2026") ? t : "<time>"))
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, name("uuid"))
      .replace(new RegExp(`127\\.0\\.0\\.1:${port}`, "g"), "<server>")
      .replace(/mcp(:|%3A)launch(:|%3A)[0-9a-f]{64}/g, "mcp$1launch$2<hash>")
      .replace(/client%3A[A-Za-z0-9_%-]+/g, "<client>");
};

const api = await startFakeApi();
await seed(api.port);
spawnSync("rm", ["-rf", `${ROOT}.seed`]);
fs.renameSync(ROOT, `${ROOT}.seed`);
const reference = await record("ts-src", api.port);
const candidate = await record("blood", api.port);
api.stop();
const a = normalizer(reference.port);
const b = normalizer(candidate.port);
let same = 0;
const different: string[] = [];
const tools = new Map<string, [number, number]>();
for (let i = 0; i < Math.max(reference.steps.length, candidate.steps.length); i++) {
  const x = reference.steps[i];
  const y = candidate.steps[i];
  const left = x ? a(x.result) : "(never reached)";
  const right = y ? b(y.result) : "(never reached)";
  const label = (x ?? y)!.label.replaceAll(ROOT, "").slice(0, 160);
  if (args.only && !label.includes(args.only)) continue;
  const tool = label.split(" ")[0]!;
  const counts = tools.get(tool) ?? [0, 0];
  counts[left === right ? 0 : 1]++;
  tools.set(tool, counts);
  if (left === right) {
    same++;
    if (args.verbose) console.log(`same  ${label}\n      ${left.slice(0, 300)}`);
    continue;
  }
  let at = 0;
  while (left[at] === right[at]) at++;
  different.push(label);
  console.log(`DIFF  ${label}\n   ts    …${left.slice(Math.max(0, at - 60), at + 240)}\n   blood …${right.slice(Math.max(0, at - 60), at + 240)}`);
}
for (const [tool, [ok, bad]] of tools) console.log(`${tool.padEnd(36)} ${ok} same, ${bad} different`);
console.log(`${same} answers the same, ${different.length} different`);
process.exit(different.length === 0 ? 0 : 1);
