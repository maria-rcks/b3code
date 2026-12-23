// The thread tools of both servers, side by side: one database the TypeScript server made, a copy of it
// for each, and the same MCP calls to both as outside clients and as an agent inside a running turn.
//
//   T3_BLOOD=/tmp/t3-blood-threads node tools/mcp-probe/threads.ts [--only|--show <part of a case name>] [--verbose]
//
// Runs in the VM from this checkout. The agent's calls use the credential each server gave its own
// Claude process, which talks to a fake Messages API.
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { createProject, dispatch, launchThread, modelSelection, session, watchThread } from "../../harness/lib/client.ts";
import { now, sleep } from "../../harness/lib/clock.ts";
import { startFakeApi } from "../../harness/lib/fakeApi.ts";
import { http, type Rpc } from "../../harness/lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../../harness/lib/server.ts";
import { expand, turnItems } from "../../harness/reads/turnItems.mjs";

const { values: args } = parseArgs({ options: { only: { type: "string" }, show: { type: "string" }, verbose: { type: "boolean" }, keep: { type: "boolean" } } });

// ---- a database with every kind of thread -------------------------------------------------------

// Both servers hand Claude its MCP credential on stdin, so a `claude` that keeps a copy of it comes first.
const bin = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-bin-"));
const claude = process.env.PATH!.split(":").map((d) => path.join(d, "claude")).find((f) => fs.existsSync(f));
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash\ncase "$*" in *--input-format*) exec ${claude} "$@" < <(tee -a "$HOME/claude-stdin" 2>/dev/null);; esac\nexec ${claude} "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

const api = await startFakeApi();
const settings = {
  textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
  enableProviderUpdateChecks: false,
  linkedEnvironmentsEnabled: true,
  agentFeedback: { mode: "auto" },
};
const first = await start(target("ts-src"), api.port, { settings });
const PROJECT = await (async () => {
  const { rpc } = await session(first);
  const projectId = await createProject(rpc, first.project);
  const send = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
  const create = (threadId: string, title: string, more: object = {}) =>
    send("thread.create", { createdBy: "user", creationSource: "web", threadId, projectId, title, modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...more });
  const talk = async (threadId: string, text: string, first = false) => {
    const messageId = randomUUID();
    const watch = await watchThread(rpc, threadId);
    await dispatch(rpc, threadId, messageId, text);
    await watch.runDone(messageId, 60_000);
    watch.interrupt();
    void first;
  };
  const main = await launchThread(rpc, projectId, "Edit a file. [[edit-files]] bench-run-1");
  const watch = await watchThread(rpc, main.threadId);
  await watch.runDone(main.messageId, 60_000);
  watch.interrupt();
  await talk(main.threadId, "And a second turn, please. bench-run-2");
  fs.writeFileSync(path.join(first.root, "main-thread"), main.threadId);
  await create("t:idle", "Idle [draft] \\ (one)");
  await create("t:items", "Every kind of item");
  await create("t:queue", "Queued work");
  await create("t:question", "Asks a question");
  await create("t:parent", "Delegates");
  await create("t:child", "Does a task");
  await create("mcp:11111111-2222-4333-8444-555555555555", "Made by a tool");
  await create("t:pinned", "Pinned");
  await send("thread.pin", { threadId: "t:pinned", orderKey: "c" });
  await create("t:snoozed", "Snoozed");
  await send("thread.snooze", { threadId: "t:snoozed", snoozedUntil: "2031-01-01T00:00:00.000Z" });
  await create("t:settled", "Settled");
  await send("thread.settle", { threadId: "t:settled" });
  await create("t:archived", "Archived");
  await send("thread.archive", { threadId: "t:archived" });
  await create("t:deleted", "Deleted");
  await send("thread.delete", { threadId: "t:deleted" });
  await create("t:careful", "Supervised", { runtimeMode: "approval-required" });
  await create("t:plan", "Planning", { interactionMode: "plan" });
  await send("thread.fork", { createdBy: "user", creationSource: "web", sourceThreadId: main.threadId, targetThreadId: "t:fork", sourcePoint: { type: "latest_stable" } });
  await sleep(1500);
  rpc.close();
  return projectId;
})();
await first.stop();
const MAIN = fs.readFileSync(path.join(first.root, "main-thread"), "utf8");
const databaseOf = (root: string) => path.join(root, "base/userdata/statev2.sqlite");

const T0 = "2026-11-02T10:00:00.000Z";
const at = (n: number) => new Date(Date.parse(T0) + n * 1000).toISOString();
{
  const db = new DatabaseSync(databaseOf(first.root));
  const row = (sql: string, ...values: any[]) => db.prepare(sql).get(...values) as any;
  const columns = (table: string) => db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>;
  /** Inserts a row whose columns are read off its JSON, as the projections do. */
  const put = (table: string, key: Record<string, any>, json: any) => {
    const values: Record<string, any> = {};
    const like = row(`SELECT * FROM ${table} LIMIT 1`);
    for (const { name, notnull, dflt_value } of columns(table)) {
      const camel = name.replace(/_(\w)/g, (_, c) => c.toUpperCase());
      if (name in key) values[name] = key[name];
      else if (name === "payload_json") values[name] = JSON.stringify(json);
      else if (json[camel] !== undefined && (json[camel] === null || typeof json[camel] !== "object")) values[name] = json[camel];
      // What the rows do not spell out is as in a real one.
      if (values[name] === undefined && notnull && dflt_value === null) values[name] = like?.[name] ?? "";
    }
    const names = Object.keys(values);
    db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((n) => (typeof values[n] === "boolean" ? Number(values[n]) : values[n])));
  };
  const runOf = JSON.parse(row("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal LIMIT 1", MAIN).payload_json);
  const run = (id: string, threadId: string, ordinal: number, more: object) =>
    put("orchestration_v2_projection_runs", { run_id: id }, {
      ...runOf, id, threadId, ordinal, userMessageId: `m:${id}`, providerThreadId: null, rootNodeId: null, activeAttemptId: null, checkpointId: null,
      requestedAt: at(ordinal), startedAt: at(ordinal), completedAt: at(ordinal + 1), status: "completed", ...more,
    });
  const message = (id: string, threadId: string, text: string, more: object = {}) =>
    put("orchestration_v2_projection_messages", { message_id: id }, {
      createdBy: "user", creationSource: "web", id, threadId, runId: null, nodeId: null, role: "user", text, attachments: [], streaming: false, createdAt: at(0), updatedAt: at(0), ...more,
    });
  const item = (threadId: string, ordinal: number, type: string, more: object) => {
    const id = `i:${threadId}:${ordinal}`;
    put("orchestration_v2_projection_turn_items", { turn_item_id: id }, {
      id, threadId, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal, status: "completed", title: null, startedAt: null, completedAt: at(ordinal), updatedAt: at(ordinal), type, ...more,
    });
    return id;
  };

  // Text that is cut: emoji at every offset, wide characters, quotes, and a webhook's token.
  run("r:items:1", "t:items", 1, {});
  run("r:items:2", "t:items", 2, { status: "rolled_back" });
  run("r:items:3", "t:items", 3, { status: "failed" });
  const items = (ordinal: number, type: string, more: object) => item("t:items", ordinal, type, { runId: "r:items:1", ...more });
  message("m:r:items:1", "t:items", "👍".repeat(400), { runId: "r:items:1" });
  items(1, "user_message", { createdBy: "user", creationSource: "web", messageId: "m:r:items:1", inputIntent: "turn_start", text: "👍".repeat(400), attachments: [] });
  message("a:1", "t:items", "進".repeat(9000), { role: "assistant", createdBy: "agent", creationSource: "provider", runId: "r:items:1" });
  items(2, "assistant_message", { messageId: "a:1", text: "進".repeat(9000), streaming: false });
  items(3, "reasoning", { text: 'Thinks "hard"\n\t\u0001 about https://hooks.example/v1/hooks/0123456789abcdef/abc/SECRET_token-1 and /api/hooks/x/tok end', streaming: false });
  items(4, "proposed_plan", { planId: "p1", markdown: "# Plan\n\n- one", streaming: false });
  items(5, "todo_list", { planId: "p2", explanation: "Next", steps: [{ id: "1", text: "one", status: "completed" }, { id: "2", text: "two", status: "running" }] });
  const questions = [{ id: "q1", header: "Which", question: "Which one?", options: [{ label: "A", description: "first" }, { label: "B", description: "second", preview: "b" }], multiSelect: false }];
  items(6, "user_input_request", { requestId: "req:old", questions, questionAnswer: { requestId: "req:old", answers: { q1: "A" }, attachmentsByQuestionId: { q1: [{ type: "image", id: "thread-1", name: "a.png", mimeType: "image/png", sizeBytes: 3 }], q2: [] } } });
  items(7, "user_input_request", { requestId: "req:older", questions });
  items(8, "file_change", { fileName: "a.ts", additions: 2, newStr: "x" });
  items(9, "file_change", { fileName: "b.ts" });
  items(10, "command_execution", { input: "ls -la", output: "total 0\n" });
  items(11, "command_execution", { input: "true" });
  items(12, "file_search", { pattern: "*.ts", results: [{ fileName: "a.ts" }] });
  items(13, "file_search", {});
  items(14, "web_search", { patterns: ["t3"], results: [{ url: "https://a.b" }] });
  items(15, "approval_request", { requestId: "req:a", requestKind: "command", reason: "why" });
  items(16, "approval_request", { requestId: "req:b", requestKind: "file-change", prompt: "Edit?" });
  items(17, "checkpoint", { checkpointId: "c1", scopeId: "s1", files: [] });
  items(18, "run_interrupt_request", { message: "Stop" });
  items(19, "run_interrupt_result", { message: "Stopped" });
  items(20, "system_notice", { message: "Notice" });
  items(21, "error", { failure: { class: "unknown", message: "Broke", code: null, retryable: null } });
  items(22, "compaction", { driver: null });
  items(23, "compaction", { driver: "codex", summary: "Shorter" });
  items(24, "thread_created", { targetThreadId: "t:idle", targetRunId: null, targetProviderInstanceId: "codex", targetModel: "gpt" });
  items(25, "secret_request", { label: "Token", reason: "deploys", secretStatus: "declined" });
  items(26, "subagent", { subagentId: "n1", origin: "provider_native", driver: "codex", providerInstanceId: "codex", childThreadId: null, prompt: "do it", progress: "half", result: null });
  items(27, "dynamic_tool", { toolName: "mcp__t3-code__schedule_task", input: { prompt: "p", schedule: { type: "webhook", signature: { header: "x", secret: "HUSH" } }, empty: {}, list: [] }, output: { ok: [1, 2.5, null, "é"] } });
  items(28, "dynamic_tool", { toolName: null, input: "text" });
  items(29, "notification", { source: { kind: "command" }, outcome: "completed", summary: "Done", detail: "exit 0" });
  item("t:items", 30, "user_message", { runId: "r:items:2", createdBy: "user", creationSource: "web", messageId: "m:rolled", inputIntent: "turn_start", text: "Rolled back", attachments: [] });
  item("t:items", 31, "assistant_message", { runId: "r:items:3", messageId: "a:3", text: "x".repeat(40_000), streaming: false, title: "T".repeat(300) });
  const next = turnItems(7);
  for (let n = 32; n < 72; n++) {
    const made = JSON.parse(expand(next(`i:t:items:${n}`, "t:items", n)));
    put("orchestration_v2_projection_turn_items", { turn_item_id: made.id }, { ...made, status: made.status === "running" ? "completed" : made.status });
  }

  // A queue held by its user, so nothing starts it.
  run("r:queue:1", "t:queue", 1, {});
  for (const n of [2, 3, 4]) {
    run(`r:queue:${n}`, "t:queue", n, { status: "queued", queuePosition: 10 - n, queueHeld: true, startedAt: null, completedAt: null });
    message(`m:r:queue:${n}`, "t:queue", n === 3 ? "q".repeat(1500) : `Queued ${n}`, { runId: `r:queue:${n}` });
  }

  run("r:question:1", "t:question", 1, {});
  put("orchestration_v2_projection_runtime_requests", { request_id: "req:1", thread_id: "t:question" }, { id: "req:1", nodeId: "n:none", providerTurnId: null, nativeRequestRef: null, kind: "user_input", status: "pending", responseCapability: { type: "message" }, createdAt: at(1), resolvedAt: null });
  put("orchestration_v2_projection_runtime_requests", { request_id: "req:2", thread_id: "t:question" }, { id: "req:2", nodeId: "n:none", providerTurnId: null, nativeRequestRef: null, kind: "user_input", status: "resolved", responseCapability: { type: "message" }, createdAt: at(1), resolvedAt: at(2) });
  item("t:question", 1, "user_input_request", { requestId: "req:1", questions, responseMode: "message", status: "waiting", completedAt: null });
  item("t:question", 2, "user_input_request", { requestId: "req:2", questions });
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

/** Starts a server on a root, waits until its log stands still, and stops it. */
const settle = async (root: string) => {
  const server = await start(target("ts-src"), api.port, { root });
  let last = -1;
  for (let since = now(); now() - since < 3000; await sleep(200)) {
    const db = new DatabaseSync(databaseOf(root), { readOnly: true });
    const head = Number(Object.values(db.prepare("SELECT MAX(sequence) FROM orchestration_events").get()!)[0]);
    db.close();
    if (head !== last) [last, since] = [head, now()];
  }
  await server.stop();
};
await settle(first.root);
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
fs.rmSync(copy, { recursive: true });
fs.cpSync(first.root, copy, { recursive: true });

// ---- two servers --------------------------------------------------------------------------------

const servers = [await start(target("ts-src"), api.port, { root: first.root }), await start(target("blood"), api.port, { root: copy })];

/** Signs an outside agent in, as its own OAuth flow does. */
const signIn = async (server: Server, owner: string, access: string) => {
  const redirect = "http://127.0.0.1:9/callback";
  const registered = await http(server.origin, "POST", "/oauth/mcp/register", { json: { client_name: `agent ${access}`, redirect_uris: [redirect] } });
  const verifier = "harness-pkce-verifier-0123456789abcdefghijklmn";
  const authorization = {
    response_type: "code", client_id: registered.body.client_id, redirect_uri: redirect, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", state: "s1", resource: `${server.origin}/mcp`,
  };
  const pairing = await http(server.origin, "POST", "/api/auth/pairing-token", { token: owner, json: { access } });
  const decision = await http(server.origin, "POST", "/oauth/mcp/decision", { json: { authorization, decision: { _tag: "pairing-code", access, code: pairing.body.credential } } });
  const code = new URL(decision.body.redirectTo).searchParams.get("code")!;
  const issued = await http(server.origin, "POST", "/oauth/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: registered.body.client_id, code_verifier: verifier, resource: `${server.origin}/mcp` } });
  if (!issued.body?.access_token) throw new Error(`no MCP token for ${access}: ${JSON.stringify(issued.body)}`);
  return issued.body.access_token as string;
};

class Mcp {
  private id = 0;
  private session: string | undefined;
  readonly server: Server;
  readonly token: string;
  readonly headers: Record<string, string>;
  constructor(server: Server, token: string, headers: Record<string, string> = {}) {
    this.server = server;
    this.token = token;
    this.headers = headers;
  }
  private async post(method: string, params: object) {
    const response = await fetch(`${this.server.origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18",
        ...(this.session ? { "mcp-session-id": this.session } : {}), ...this.headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(120_000),
    });
    this.session ??= response.headers.get("mcp-session-id") ?? undefined;
    const text = await response.text();
    const line = text.startsWith("data:") || text.startsWith("event:") ? text.split("\n").filter((l) => l.startsWith("data: ")).at(-1)!.slice(6) : text;
    try {
      return JSON.parse(line);
    } catch {
      return { unreadable: response.status, text: text.slice(0, 500) };
    }
  }
  async open() {
    await this.post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "threads", version: "1" } });
    return this;
  }
  /** The result's text and structured value, or the error. */
  async tool(name: string, input: object): Promise<any> {
    const answer = await this.post("tools/call", { name, arguments: input });
    if (!answer.result) return answer;
    const text = answer.result.content?.[0]?.text;
    let value = text;
    try {
      value = JSON.parse(text);
    } catch {}
    return { isError: answer.result.isError === true, value, structured: answer.result.structuredContent, text };
  }
}

const people = await Promise.all(servers.map(session));
const levels = ["full-access", "approval-required", "read-only"] as const;
type Who = (typeof levels)[number] | "narrowed" | "agent";
const agents: Record<string, Mcp[]> = {};
for (const level of levels) agents[level] = await Promise.all(servers.map(async (server, side) => new Mcp(server, await signIn(server, people[side]!.token, level)).open()));
agents.narrowed = await Promise.all(servers.map(async (server, side) => new Mcp(server, await signIn(server, people[side]!.token, "full-access"), { "t3-mode-limit": "auto/plan" }).open()));

// ---- comparing ----------------------------------------------------------------------------------

/** What each server makes up for itself: ids, times, ports and folders. Numbered in order of appearance. */
const masks: Array<[string, string]> = [];
const normalize = (side: number, value: unknown) => {
  const seen = new Map<string, string>();
  const named = (kind: string) => (m: string) => {
    if (!seen.has(m)) seen.set(m, `<${kind}:${seen.size + 1}>`);
    return seen.get(m)!;
  };
  const server = servers[side]!;
  return masks
    .reduce((text, [made, shown]) => text.replaceAll(made, shown), JSON.stringify(value))
    // The seeded rows name the folder of the server that made them.
    .replaceAll(servers[0]!.root, "<root>")
    .replaceAll(server.root, "<root>")
    .replaceAll(`127.0.0.1:${server.port}`, "<origin>")
    // How far a slow reply had come.
    .replace(/(para\d+(\\+n)*)+/g, "<paragraphs>")
    .replace(/msg_bench_\d+/g, "<reply>")
    .replace(/(secret-ref:|secrets\/files\/)[0-9a-f]{32}/g, "$1<ref>")
    .replace(/\beyJ[\w-]+(\.[\w-]+)+/g, "<signed>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, named("uuid"))
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z/g, (m) => (Math.abs(Date.parse(m) - Date.now()) < 900_000 ? "<now>" : m))
    .replace(/(\\?"sequence\\?":)\d+/g, (_, key) => `${key}0`)
    .replace(/(\\?"expiresAt\\?":)[\d.]+/g, "$1<time>");
};
const firstDifference = (a: any, b: any, where = "$"): string | undefined => {
  if (JSON.stringify(a) === JSON.stringify(b)) return undefined;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b))
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDifference(a[key], b[key], `${where}.${key}`);
      if (found) return found;
    }
  if (typeof a === "string" && typeof b === "string") {
    try {
      const inside = firstDifference(JSON.parse(a), JSON.parse(b), `${where}:`);
      if (inside) return inside;
    } catch {}
    let from = 0;
    while (a[from] === b[from]) from++;
    from = Math.max(0, from - 80);
    return `${where} at ${from}\n    ts    ${a.slice(from, from + 400)}\n    blood ${b.slice(from, from + 400)}`;
  }
  return `${where}\n    ts    ${JSON.stringify(a)?.slice(0, 700)}\n    blood ${JSON.stringify(b)?.slice(0, 700)}`;
};

const tally = new Map<string, { same: number; ok: number; differ: number }>();
let differences = 0;
const report = (tool: string, label: string, answers: any[], shown: string[]) => {
  const t = tally.get(tool) ?? { same: 0, ok: 0, differ: 0 };
  tally.set(tool, t);
  if (args.show && label.includes(args.show)) console.log(`SHOW ${label}\n    ts    ${shown[0]}\n    blood ${shown[1]}`);
  if (shown[0] === shown[1]) {
    t.same++;
    if (!answers[0].isError && !answers[0].error) t.ok++;
    if (args.verbose) console.log(`same   ${label}: ${shown[0]!.slice(0, 200)}`);
    return;
  }
  t.differ++;
  differences++;
  const [a, b] = shown.map((s) => JSON.parse(s.replace(/<time>/g, "0")));
  console.log(`DIFFER ${label} ${firstDifference(a, b)}`);
};
const compare = async (who: Who, tool: string, input: object | ((side: number) => object), label = "") => {
  const name = `${tool} ${label || JSON.stringify(typeof input === "function" ? {} : input).slice(0, 110)} as ${who}`;
  if (args.only && !name.includes(args.only)) return undefined;
  const answers = await Promise.all([0, 1].map((side) => agents[who]![side]!.tool(tool, typeof input === "function" ? input(side) : input)));
  if (tool === "orchestrator_capabilities")
    for (const a of answers) {
      if (a.isError !== false) continue;
      // The other drivers are not in the Blood server yet, and it says so.
      a.value.providers = a.value.providers.filter((p: any) => ["claudeAgent", "muse"].includes(p.driverKind));
      a.structured.providers = a.structured.providers.filter((p: any) => ["claudeAgent", "muse"].includes(p.driverKind));
      a.text = JSON.stringify(a.value);
    }
  // Whether the turn already runs when the answer is made is a race.
  if (tool === "t3_thread_send") for (const a of answers) if (a.structured?.status === "running") [a.text, a.structured] = [a.text.replace('"status":"running"', '"status":"starting"'), { ...a.structured, status: "starting" }];
  // The text is the exact JSON an agent reads, member order included.
  report(tool, name, answers, answers.map((a, side) => normalize(side, { isError: a.isError, text: a.text, structured: a.structured, error: a.error, unreadable: a.unreadable })));
  return answers;
};

// ---- as an outside client -----------------------------------------------------------------------

const all = { allProjects: true, limit: 50 };
for (const who of ["full-access", "read-only"] as const) {
  await compare(who, "t3_thread_list", all);
  await compare(who, "t3_thread_list", {});
}
for (const more of [
  { limit: 3 }, { cursor: 2, limit: 3 }, { cursor: 500 }, { settled: true }, { settled: false }, { snoozed: true }, { snoozed: false }, { titleContains: "PIN" }, { titleContains: "é" },
  { statuses: [] }, { statuses: ["idle"] }, { statuses: ["queued", "running"] }, { statuses: ["completed"], limit: 1 }, { statuses: ["failed"] }, { includeSubagents: false }, { settled: true, snoozed: true },
])
  await compare("full-access", "t3_thread_list", { ...all, ...more });
await compare("full-access", "t3_thread_list", { projectId: PROJECT, limit: 50 });
await compare("full-access", "t3_thread_list", { projectId: "nope" });
await compare("full-access", "t3_thread_list", { ...all, environmentId: "elsewhere" });

for (const threadId of [MAIN, "t:items", "t:fork", "t:idle", "t:queue", "t:question", "t:archived", "t:deleted", "nope", "11111111-2222-4333-8444-555555555555", "thread:delegated-task:a:b", "a".repeat(64), "[x](t3-thread://v2/e/t:idle)", "t3-thread://v1/t:idle", "https://app.t3.codes/threads/x/y"])
  for (const view of [undefined, "activity"]) await compare("read-only", "t3_thread_read", { threadId, ...(view ? { view } : {}) });
for (const more of [
  { limit: 100 }, { limit: 100, maxCharsPerItem: 20_000 }, { limit: 3 }, { limit: 3, beforePosition: 9 }, { afterPosition: -1, limit: 4 }, { afterPosition: 20, limit: 100 }, { beforePosition: 9999 }, { beforePosition: 0 },
  { runLimit: 1 }, { maxCharsPerItem: 1 }, { maxCharsPerItem: 7 }, { afterPosition: 3, beforePosition: 9, limit: 2 }, { view: "messages", limit: 50 },
])
  await compare("full-access", "t3_thread_read", { threadId: "t:items", view: "activity", ...more });
for (const itemId of ["i:t:items:1", "i:t:items:2", "i:t:items:31", "i:t:items:30", "nope"])
  for (const more of [{}, { textOffset: 1, maxCharsPerItem: 5 }, { textOffset: 2, maxCharsPerItem: 5 }, { textOffset: 799, maxCharsPerItem: 5 }, { textOffset: 90_000 }, { maxCharsPerItem: 20_000 }, { textOffset: 3, maxCharsPerItem: 20_000 }])
    await compare("full-access", "t3_thread_read", { threadId: "t:items", itemId, ...more });
await compare("full-access", "t3_thread_read", { threadId: MAIN, environmentId: "elsewhere" });

for (const more of [{ query: "bench" }, { query: "word7" }, { query: "PIN" }, { query: "plan", limit: 1 }, { query: "zzzz" }, { query: "supervised", projectId: PROJECT }, { query: "bench", projectId: "nope" }, { query: "x", environmentId: "elsewhere" }]) await compare("read-only", "t3_thread_search", more);
for (const action of ["list", "read"]) for (const more of [{}, { cursor: 1, limit: 1 }, { queuedRunId: "r:queue:3" }, { queuedRunId: "nope" }]) await compare("read-only", "t3_queue", { action, threadId: "t:queue", ...more });
await compare("read-only", "t3_queue", { action: "list" });
await compare("read-only", "t3_queue", { action: "list", threadId: "nope" });
for (const input of [{ action: "list" }, { action: "read" }, { action: "read", requestId: "req:1" }, { action: "read", requestId: "req:2" }, { action: "read", requestId: "nope" }]) await compare("read-only", "t3_pending_request", { threadId: "t:question", ...input });
for (const threadId of [MAIN, "t:careful", "t:plan", "nope"]) await compare("read-only", "t3_thread_configure", { threadId });
for (const threadId of [MAIN, "t:fork"]) await compare("read-only", "t3_thread_transfer", { action: "status", threadId });
for (const threadId of [MAIN, "t:idle", "t:queue", "t:items", "nope", "t:archived"]) await compare("read-only", "t3_thread_wait", { threadId, timeoutMs: 50 });
await compare("read-only", "t3_thread_wait", { threadId: MAIN, runId: "nope" });
await compare("read-only", "t3_thread_wait", { threadId: MAIN, untilDelegatedWorkSettled: true, timeoutMs: 50 });
await compare("read-only", "t3_thread_wait", { threadId: "t:queue", runId: "r:queue:2", timeoutMs: 700 });
for (const search of [undefined, "claude", "haiku", "nothing-like-this", "codex gpt"]) await compare("full-access", "orchestrator_capabilities", search ? { search } : {});

// Every tool here changes something, so a read-only client is refused, and a client may not touch a
// thread above its own modes.
const writes: Array<[string, object]> = [
  ["t3_thread_organize", { action: "pin", threadId: "t:idle" }],
  ["t3_thread_configure", { threadId: "t:idle", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" } }],
  ["t3_thread_update", { threadId: "t:idle", action: "rename", title: "x" }],
  ["t3_thread_send", { threadId: "t:idle", message: "hello" }],
  ["t3_thread_interrupt", { threadId: "t:idle" }],
  ["t3_queue", { action: "cancel", threadId: "t:queue", queuedRunId: "r:queue:2" }],
  ["t3_pending_request", { action: "respond", threadId: "t:question", requestId: "req:1", answers: { q1: "A" } }],
  ["t3_thread_transfer", { action: "fork", threadId: "t:idle" }],
  ["t3_workflow_stop", { threadId: "t:idle", subagentId: "nope" }],
  ["t3_thread_handoff", { environmentId: "elsewhere" }],
  ["t3_environment_link", { environmentId: "elsewhere" }],
  ["t3_environment_unlink", { environmentId: "elsewhere" }],
  ["t3_attachment_prepare_upload", { upload: { type: "file", name: "a.txt", mimeType: "text/plain", sizeBytes: 3 } }],
];
for (const [tool, input] of writes) await compare("read-only", tool, input, "refused");
for (const [tool, input] of [...writes.slice(0, 9), ...writes.slice(10, 12)]) await compare("approval-required", tool, input, "above its modes");
for (const [tool, input] of writes.slice(0, 4)) await compare("narrowed", tool, input, "above its limit");
for (const tool of ["delegate_task", "create_threads", "task_status", "task_cancel", "t3_submit_output", "request_secret", "send_to_user", "t3_background_wait"]) await compare("full-access", tool, {}, "needs a thread");

for (const input of [
  { action: "pin", threadId: "t:idle" }, { action: "pin", threadId: "t:careful" }, { action: "unpin", threadId: "t:idle" }, { action: "snooze", threadId: "t:idle" }, { action: "snooze", threadId: "t:idle", snoozedUntil: "2031-02-02T00:00:00.000Z" },
  { action: "snooze", threadId: "t:idle", snoozedUntil: "2020-02-02T00:00:00.000Z" }, { action: "unsnooze", threadId: "t:idle" }, { action: "settle", threadId: "t:idle" }, { action: "unsettle", threadId: "t:idle" }, { action: "mark_unread", threadId: MAIN },
  { action: "archive", threadId: "t:plan" }, { action: "unarchive", threadId: "t:plan" }, { action: "pin", threadId: "nope" }, { action: "pin" }, { action: "settle", threadId: "t:queue" },
])
  await compare("full-access", "t3_thread_organize", input);
await compare("full-access", "t3_thread_list", all, "after organizing");
for (const input of [{ threadId: MAIN, subagentId: "nope" }, { threadId: "nope", subagentId: "nope" }]) await compare("full-access", "t3_workflow_stop", input);
for (const input of [{ action: "rename", title: "  New name\nsecond line", clientRequestId: "k1" }, { action: "rename", title: "  New name\nsecond line", clientRequestId: "k1" }, { action: "rename" }, { action: "regenerate_title", title: "x" }]) await compare("full-access", "t3_thread_update", { threadId: "t:idle", ...input });
await compare("full-access", "t3_thread_update", { threadId: "nope", action: "rename", title: "x" });
for (const modelSelection of [{ instanceId: "claudeAgent", model: "claude-sonnet-4-5" }, { instanceId: "claudeAgent", model: "claude-haiku-4-5", options: [] }, { instanceId: "nope", model: "x" }]) {
  await compare("full-access", "t3_thread_configure", { threadId: "t:idle", modelSelection });
  await compare("full-access", "t3_thread_configure", { threadId: "t:idle" }, "after");
}
await compare("approval-required", "t3_thread_configure", { threadId: "t:careful", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5", options: [{ id: "_t3/session-mode", value: "yolo" }] } }, "own session mode");
await compare("approval-required", "t3_thread_organize", { action: "unpin", threadId: "t:careful" });

for (const input of [
  { action: "edit", queuedRunId: "r:queue:2", text: "Edited" }, { action: "edit", queuedRunId: "r:queue:2" }, { action: "edit", queuedRunId: "r:queue:2", text: " /LOGOUT " }, { action: "edit", queuedRunId: "nope", text: "x" },
  { action: "reorder", queuedRunId: "r:queue:2", beforeRunId: null }, { action: "reorder", queuedRunId: "r:queue:2", beforeRunId: "r:queue:4" }, { action: "reorder", queuedRunId: "r:queue:2" }, { action: "promote_to_steer", queuedRunId: "r:queue:2" },
  { action: "promote_to_steer", queuedRunId: "r:queue:2", targetRunId: "r:queue:1" }, { action: "cancel", queuedRunId: "r:queue:3" }, { action: "cancel", queuedRunId: "r:queue:3" }, { action: "cancel" },
]) {
  await compare("full-access", "t3_queue", { threadId: "t:queue", ...input });
  await compare("full-access", "t3_queue", { threadId: "t:queue", action: "list" }, "after");
}
for (const input of [{ action: "respond", requestId: "req:1" }, { action: "respond", answers: {} }, { action: "respond", requestId: "req:2", answers: { q1: "A" } }, { action: "respond", requestId: "nope", answers: {} }]) await compare("full-access", "t3_pending_request", { threadId: "t:question", ...input });

for (const input of [{ action: "fork", threadId: MAIN, title: "A fork" }, { action: "fork", threadId: "t:idle" }, { action: "merge_back", threadId: "t:fork", targetThreadId: MAIN }, { action: "merge_back", threadId: "t:fork" }, { action: "merge_back", threadId: "t:idle", targetThreadId: MAIN }]) await compare("full-access", "t3_thread_transfer", input);

// A real turn from a tool, then waiting for it.
const waitFor = async (threadId: string, label: string) => {
  await compare("full-access", "t3_thread_wait", { threadId, timeoutMs: 40_000 }, label);
  // A run ends before its checkpoint is taken, which is one more row.
  await sleep(2000);
};
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Say hello. bench-run-3", clientRequestId: "send-1" });
await waitFor("t:careful", "a sent turn");
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Say hello. bench-run-3", clientRequestId: "send-1" }, "the same request again");
await compare("full-access", "t3_thread_read", { threadId: "t:careful" }, "after a sent turn");
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Steer", mode: "steer" });
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "/compact", outputSchema: { type: "object" } });
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "x", outputSchema: { type: "string", pattern: "a" } });
await compare("full-access", "t3_thread_send", { threadId: "t:archived", message: "x" });
await compare("full-access", "t3_thread_send", { threadId: "nope", message: "x" });
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "[[slow:60:50]] bench-run-4" }, "a slow turn");
await sleep(1200);
await compare("full-access", "t3_thread_wait", { threadId: "t:careful", timeoutMs: 100 }, "times out");
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Queued. bench-run-5", mode: "queue" }, "behind it");
await compare("full-access", "t3_queue", { action: "list", threadId: "t:careful" }, "a live queue");
await waitFor("t:careful", "the queued turn");
// Claude asks, a client answers.
const question = Buffer.from(JSON.stringify({ questions: [{ question: "Which one?", header: "Which", options: [{ label: "A", description: "first" }, { label: "B", description: "second" }], multiSelect: false }] })).toString("base64url");
await compare("full-access", "t3_thread_send", { threadId: MAIN, message: `[[tool:AskUserQuestion:${question}]] bench-run-30` }, "a question");
await sleep(4000);
const asked = (await compare("full-access", "t3_pending_request", { action: "list", threadId: MAIN }, "a live question")) ?? [];
if (asked[0]?.value.requestIds?.[0] && asked[1]?.value.requestIds?.[0]) {
  const requestOf = (side: number) => asked[side].value.requestIds[0];
  for (const side of [0, 1]) masks.push([requestOf(side), "<request>"]);
  await compare("full-access", "t3_pending_request", (side) => ({ action: "read", threadId: MAIN, requestId: requestOf(side) }), "a live question's text");
  await compare("full-access", "t3_thread_wait", { threadId: MAIN, timeoutMs: 100 }, "while it asks");
  await compare("full-access", "t3_pending_request", (side) => ({ action: "respond", threadId: MAIN, requestId: requestOf(side), answers: { "Which one?": "A", q1: "A" } }), "answers it");
  await waitFor(MAIN, "the answered turn");
  await compare("full-access", "t3_thread_read", { threadId: MAIN, limit: 50 }, "after the answer");
}
const slowly = async (label: string, run: string) => {
  await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: `[[slow:400:50]] ${run}` }, label);
  await sleep(3000);
};
await slowly("to steer", "bench-run-20");
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Go left. bench-run-21", mode: "steer" }, "a steer");
await sleep(1500);
await compare("full-access", "t3_thread_interrupt", { threadId: "t:careful" }, "a running turn");
await waitFor("t:careful", "the interrupted turn");
await slowly("to restart", "bench-run-22");
await compare("full-access", "t3_thread_send", { threadId: "t:careful", message: "Start over. bench-run-23", mode: "restart" }, "a restart");
await waitFor("t:careful", "the restarted turn");
await slowly("to stop", "bench-run-24");
await compare("full-access", "t3_thread_interrupt", { threadId: "t:careful", stop: true }, "stops the thread");
await waitFor("t:careful", "the stopped turn");
await compare("full-access", "t3_thread_read", { threadId: "t:careful", limit: 50 }, "after all that");
await compare("full-access", "t3_thread_send", { threadId: "t:fork", message: "In the fork. bench-run-25" }, "the fork");
await waitFor("t:fork", "the fork");
await compare("full-access", "t3_thread_transfer", { action: "merge_back", threadId: "t:fork", targetThreadId: MAIN }, "merges back");
await compare("full-access", "t3_thread_transfer", { action: "status", threadId: "t:fork" }, "after merging");
await compare("full-access", "t3_thread_interrupt", { threadId: "t:careful" }, "nothing runs");
await compare("full-access", "t3_thread_interrupt", { threadId: "t:careful", runId: "nope" });

// Uploads: staged by one client, stored over their signed URL, sent, and dropped.
const upload = { upload: { type: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 } };
const staged = (await compare("full-access", "t3_attachment_prepare_upload", upload)) ?? [];
if (staged.length > 0) {
  const store = async (side: number) => (await fetch(staged[side].value.uploadUrl, { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" })).status;
  const stored = [await store(0), await store(1)];
  report("t3_attachment_prepare_upload", "its URL takes the file", [{}, {}], stored.map((s) => JSON.stringify(s)));
  const file = (side: number) => ({ type: "file", id: staged[side].value.attachmentId, name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 });
  await compare("approval-required", "t3_attachment_discard", (side) => ({ attachmentId: staged[side].value.attachmentId }), "someone else's upload");
  await compare("full-access", "t3_thread_send_attachments", (side) => ({ threadId: "t:idle", message: "With a file. bench-run-6", attachments: [{ ...file(side), sizeBytes: 4 }] }), "wrong size");
  await compare("full-access", "t3_thread_configure", { threadId: "t:idle", modelSelection }, "back to Claude");
  await compare("full-access", "t3_thread_send_attachments", (side) => ({ threadId: "t:idle", message: "With a file. bench-run-6", attachments: [file(side)] }), "a file");
  await waitFor("t:idle", "the turn with a file");
  await compare("full-access", "t3_thread_send_attachments", { threadId: "t:archived", attachments: [{ type: "file", id: "other-1", name: "a", mimeType: "a/b", sizeBytes: 1 }] }, "archived");
  await compare("full-access", "t3_thread_send_attachments", { threadId: "t:idle", attachments: [{ type: "file", id: "other-1", name: "a", mimeType: "a/b", sizeBytes: 1 }] }, "unknown file");
  await compare("full-access", "t3_attachment_discard", (side) => ({ attachmentId: staged[side].value.attachmentId }), "its own upload");
  await compare("full-access", "t3_attachment_discard", (side) => ({ attachmentId: staged[side].value.attachmentId }), "twice");
}

// ---- as the agent of a running turn -------------------------------------------------------------

/** The credentials a server gave its Claude processes, newest first. */
const credentialOf = (server: Server) => {
  try {
    const text = fs.readFileSync(path.join(server.root, "home/claude-stdin"), "utf8");
    return [...new Set([...text.matchAll(/Bearer ([A-Za-z0-9_-]{20,})/g)].map((m) => m[1]!).reverse())];
  } catch {
    return [];
  }
};
const AGENT = "t:parent";
/** Takes the credential of the turn `begin` starts. */
const agentTurn = async (begin: () => Promise<unknown>) => {
  await begin();
  for (const deadline = now() + 40_000; now() < deadline; await sleep(200)) {
    const tokens = servers.map(credentialOf);
    if (tokens.every((t) => t.length > 0)) {
      const usable: Mcp[] = [];
      for (const side of [0, 1])
        for (const token of tokens[side]!) {
          const agent = await new Mcp(servers[side]!, token).open();
          const said = await agent.tool("send_to_user", { message: "probe" });
          if (said.isError === false && !usable[side]) usable[side] = agent;
        }
      if (usable[0] && usable[1]) return void (agents.agent = usable);
    }
  }
  throw new Error(`no agent credential: ${servers.map((s) => credentialOf(s).length)}`);
};

if (!args.only || args.only.includes("agent")) {
  try {
    const say = (text: string) => () => Promise.all(people.map(({ rpc }) => dispatch(rpc, AGENT, randomUUID(), text)));
    // A turn that owes a structured answer.
    const outputSchema = { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false };
    await agentTurn(() => compare("full-access", "t3_thread_send", { threadId: "t:pinned", message: "[[slow:300:100]] bench-run-26", outputSchema }, "asks for a structured answer"));
    for (const json of ["nope", "[]", '{"n":0}', '{"n":1.5}', '{"n":2,"x":1}', '{"n":2}', '{"n":3}']) await compare("agent", "t3_submit_output", { json });
    await compare("full-access", "t3_thread_interrupt", { threadId: "t:pinned" }, "after its answer");
    await waitFor("t:pinned", "after its answer");
    await compare("full-access", "t3_thread_read", { threadId: "t:pinned" }, "with a structured answer");
    // A background command: the turn runs it and goes on talking.
    const command = Buffer.from(JSON.stringify({ command: "sleep 60", description: "Waits", run_in_background: true })).toString("base64url");
    await agentTurn(say(`[[tool:Bash:${command}]] bench-run-27`));
    await sleep(6000);
    const tasks = [0, 1].map((side) => {
      const db = new DatabaseSync(databaseOf(servers[side]!.root), { readOnly: true });
      const rows = db.prepare("SELECT payload_json FROM orchestration_v2_projection_provider_threads").all().map((r: any) => JSON.parse(r.payload_json));
      db.close();
      return rows.filter((r) => r.appThreadId === AGENT).flatMap((r) => r.pendingBackgroundTasks ?? []);
    });
    report("t3_background_wait", "the task it started", [{}, {}], tasks.map((t) => JSON.stringify(t.map(({ taskId, id, ...rest }: any) => Object.keys(rest).sort()))));
    const taskOf = (side: number) => tasks[side]![0]?.taskId ?? tasks[side]![0]?.id ?? "none";
    for (const side of [0, 1]) masks.push([taskOf(side), "<task>"]);
    await compare("agent", "t3_background_wait", (side) => ({ taskIds: [taskOf(side), "other"] }), "a running command");
    await compare("full-access", "t3_thread_read", { threadId: AGENT }, "with an awaited command");
    await compare("agent", "t3_background_wait", (side) => ({ taskIds: [taskOf(side)], waiting: false }), "no longer");
    await agentTurn(say("[[slow:1500:100]] bench-run-7"));
    await compare("agent", "send_to_user", { message: 'Hi "there"\n👍' });
    await compare("agent", "orchestrator_capabilities", {});
    await compare("agent", "t3_thread_list", { limit: 50 });
    await compare("agent", "t3_thread_configure", {});
    await compare("agent", "t3_queue", { action: "list" });
    await compare("agent", "t3_background_wait", { taskIds: ["nope"] });
    await compare("agent", "t3_environment_link", { url: "https://other.example.test", reason: "to read its threads", clientRequestId: "link-1" }, "asks for a link");
    await compare("agent", "t3_submit_output", { json: "{}" });
    for (const more of [{}, { subject: "task_status" }, { subject: "t3_thread_read", kind: "confusing" }]) await compare("agent", "t3_feedback", { kind: "bug", subject: "x", expected: "a", actual: "b", workaround: "c", ...more });
    await compare("agent", "task_status", { taskId: "nope" });
    await compare("agent", "task_cancel", { taskId: "nope" });
    for (const target of [{ driverKind: "nope" }, { providerInstanceId: "nope" }, { model: "gpt-nope" }, { providerInstanceId: "claudeAgent", driverKind: "codex" }, { options: [{ id: "nope", value: true }] }, { environmentId: "elsewhere" }, { projectId: "elsewhere" }])
      await compare("agent", "delegate_task", { task: "Say hi", target });
    await compare("agent", "delegate_task", { task: "Say hi", runtimeMode: "full-access", interactionMode: "plan", target: { model: "gpt-nope" } });

    const created = await compare("agent", "create_threads", { threads: [{ title: "First of two" }, { prompt: "Say hello from a new thread. bench-run-8\nsecond line" }], clientRequestId: "c1" });
    if (created?.[0].value.threads) for (const n of [0, 1]) await compare("agent", "t3_thread_wait", (side) => ({ threadId: created[side].value.threads[n].threadId, timeoutMs: 40_000 }), `created ${n}`);
    await compare("agent", "create_threads", { threads: [{ title: "First of two" }, { prompt: "Say hello from a new thread. bench-run-8\nsecond line" }], clientRequestId: "c1" }, "the same request again");

    const task = (await compare("agent", "delegate_task", { task: "Say hi. bench-run-9", title: "Greets\nmore", role: "review", clientRequestId: "d1" }))!;
    if (task[0].value.childThreadId && task[1].value.childThreadId) {
      await compare("agent", "t3_thread_wait", (side) => ({ threadId: task[side].value.childThreadId, timeoutMs: 40_000 }), "a child");
      await sleep(4000);
      await compare("agent", "t3_thread_read", (side) => ({ threadId: task[side].value.childThreadId }), "a child's result");
      await compare("agent", "task_status", (side) => ({ taskId: task[side].value.taskId }), "done");
      await compare("agent", "t3_thread_send", (side) => ({ threadId: task[side].value.childThreadId, message: "Again. bench-run-10" }), "a follow-up task");
      await compare("agent", "t3_thread_wait", (side) => ({ threadId: task[side].value.childThreadId, timeoutMs: 40_000 }), "the follow-up");
    }
    await compare("agent", "delegate_task", { task: "Say hi. bench-run-11", mode: "wait", timeoutMs: 40_000 }, "waits");
    const slow = (await compare("agent", "delegate_task", { task: "[[slow:300:100]] bench-run-12", mode: "wait", timeoutMs: 1500 }, "gives up waiting"))!;
    if (slow[0].value.taskId && slow[1].value.taskId) await compare("agent", "task_cancel", (side) => ({ taskId: slow[side].value.taskId, reason: "enough" }), "a running task");
    const apart = (await compare("agent", "delegate_task", { task: "Say hi. bench-run-13", isolation: "worktree" }, "its own checkout"))!;
    if (apart[0].value.childThreadId && apart[1].value.childThreadId) await compare("agent", "t3_thread_wait", (side) => ({ threadId: apart[side].value.childThreadId, timeoutMs: 40_000 }), "its own checkout");

    // The card, answered over the clients' own method.
    const ask = async (input: object, answer: object | undefined, label: string) => {
      const calls = compare("agent", "request_secret", { label: "Token", reason: "deploys", timeoutMs: 20_000, ...input }, label);
      if (answer) {
        await sleep(1500);
        const replies = await Promise.all(people.map(async ({ rpc }, side) => {
          const db = new DatabaseSync(databaseOf(servers[side]!.root), { readOnly: true });
          const cards = db.prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal").all(AGENT).map((r: any) => JSON.parse(r.payload_json));
          db.close();
          const card = cards.findLast((i) => i.type === "secret_request" && i.secretStatus === "pending");
          const exit = await rpc.request("secrets.answerRequest", { threadId: AGENT, turnItemId: card?.id ?? "nope", answer }).done;
          return JSON.stringify(exit, (key, value) => (key === "cause" && !Array.isArray(value) ? undefined : value));
        }));
        report("secrets.answerRequest", label, [{}, {}], replies);
      }
      return calls;
    };
    await ask({}, { type: "decline" }, "declined");
    await ask({}, { type: "save", secret: "hush" }, "as a reference");
    const files = await ask({ delivery: "file" }, { type: "save", secret: "hush" }, "as a file");
    const held = await ask({ fields: [{ name: "email", label: "Email" }, { name: "password", label: "Password" }] }, { type: "save", values: { email: "a@b.c", password: "p" } }, "two fields");
    await ask({ timeoutMs: 1000 }, undefined, "timed out");
    const pasted = await compare("agent", "request_secret", { label: "Token", reason: "deploys", value: "pasted" }, "pasted");
    const contents = [files, held, pasted].map((answers) => [0, 1].map((side) => Object.values({ ...(answers?.[side].value.files ?? { one: answers?.[side].value.file }) }).map((f: any) => f === undefined ? null : [fs.readFileSync(f, "utf8"), (fs.statSync(f).mode & 0o777).toString(8)])));
    for (const pair of contents) report("request_secret", "the files", [{}, {}], pair.map((p) => JSON.stringify(p)));

    await compare("agent", "t3_thread_organize", { action: "settle" }, "itself");
    await compare("agent", "t3_thread_interrupt", { threadId: AGENT }, "itself");
  } catch (error) {
    differences++;
    console.log(`DIFFER the agent's half stopped: ${(error as Error).stack?.slice(0, 900)}`);
    console.log(servers[1]!.output().slice(-1500));
  }
}

for (const [tool, t] of tally) console.log(`${tool}: ${t.same} same (${t.ok} of them successes), ${t.differ} differ`);
console.log(`total: ${[...tally.values()].reduce((n, t) => n + t.same, 0)} same, ${differences} differ`);
for (const { rpc } of people) (rpc as Rpc).close();
for (const server of servers) {
  await server.stop();
  if (args.keep) fs.writeFileSync(path.join(server.root, "output"), server.output());
  if (args.keep) console.log(server.target.name, server.root);
  else removeRoot(server);
}
api.stop();
process.exit(differences === 0 ? 0 : 1);
