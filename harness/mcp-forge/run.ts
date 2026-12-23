// The forge tools of /mcp, called on the TypeScript server and on tools/mcp-home over a copy of the same
// home while its threads run, with the threads' own credentials and as outside OAuth clients.
//   harness/run.sh <vm> 'MCP_HOME=/tmp/t3-blood-forge/mcp-home node mcp-forge/run.ts [--only text] [--verbose]'
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { createProject, dispatch, launchThread, modelSelection } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { exchange, http, Rpc } from "../lib/rpc.ts";
import { freePort, git, makeRepo, removeRoot, start, target } from "../lib/server.ts";

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]! : "";
const verbose = process.argv.includes("--verbose");
/** `T3_BLOOD=<t3-blood>` compares the server itself instead of tools/mcp-home. */
const server = process.env.T3_BLOOD ?? "";
const binary = process.env.MCP_HOME ?? "/tmp/t3-blood-forge/mcp-home";

const startForge = async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./forge.ts", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("the fake GitHub exited");
    return line.value;
  };
  const info = JSON.parse(await next()) as { env: Record<string, string>; host: string; dir: string };
  const ask = async (line: string) => {
    child.stdin.write(`${line}\n`);
    return next();
  };
  return { ...info, setup: ask, log: async () => JSON.parse(await ask("log")) as string[], stop: () => child.kill("SIGKILL") };
};

const api = await startFakeApi();
const forge = await startForge();
const scratch = fs.mkdtempSync("/tmp/mcp-forge-");
const logs = path.join(scratch, "claude");
fs.mkdirSync(path.join(scratch, "bin"));
const claude = execFileSync("bash", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
// The server hands each session its MCP servers over stdin, credential included.
fs.writeFileSync(path.join(scratch, "bin/claude"), `#!/bin/bash\ntee -a "${logs}.$$" | "${claude}" "$@"\n`, { mode: 0o755 });

const env = { ...forge.env, PATH: `${path.join(scratch, "bin")}:${process.env.PATH}` };
const ts = await start(target("ts-src"), api.port, {
  env,
  settings: { textGenerationModelSelection: modelSelection, enableProviderUpdateChecks: false, linkedEnvironmentsEnabled: false },
});
let home: ReturnType<typeof spawn> | undefined;
const stop = async () => {
  home?.kill("SIGKILL");
  await ts.stop();
  forge.stop();
  api.stop();
  removeRoot(ts);
  fs.rmSync(scratch, { recursive: true, force: true });
};

const NORMAL: Array<[RegExp, string]> = [
  [/127\.0\.0\.1:\d+/g, "<origin>"],
  [/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<now>"],
];
const normal = (text: string) => NORMAL.reduce((s, [from, to]) => s.replace(from, to), text);

interface Side { name: string; origin: string; tokens: Record<string, string>; sessions: Map<string, string>; id: number }

const post = async (side: Side, who: string, method: string, params: object, extra: Record<string, string> = {}) => {
  const session = side.sessions.get(who);
  const response = await http(side.origin, "POST", "/mcp", {
    token: side.tokens[who]!,
    json: { jsonrpc: "2.0", id: ++side.id, method, params },
    headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(session ? { "mcp-session-id": session } : {}), ...extra },
  });
  if (method === "initialize") side.sessions.set(who, response.headers["mcp-session-id"]!);
  return response;
};
const open = (side: Side, who: string) => post(side, who, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "harness", version: "1" } });

/** An outside client's access token, by the OAuth flow a real one goes through. */
const signIn = async (origin: string, token: string, access: string) => {
  const redirect = "http://127.0.0.1:9/callback";
  const registered = await http(origin, "POST", "/oauth/mcp/register", { json: { client_name: "harness", redirect_uris: [redirect] } });
  const verifier = "harness-pkce-verifier-0123456789abcdefghijklmn";
  const authorization = {
    response_type: "code", client_id: registered.body.client_id, redirect_uri: redirect, state: "s1", resource: `${origin}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  };
  const pairing = await http(origin, "POST", "/api/auth/pairing-token", { token, json: { access } });
  const decision = await http(origin, "POST", "/oauth/mcp/decision", { json: { authorization, decision: { _tag: "pairing-code", access, code: pairing.body.credential } } });
  if (!decision.body?.redirectTo) throw new Error(`${origin}: no sign-in: ${JSON.stringify([pairing.body, decision.body])}`);
  const code = new URL(decision.body.redirectTo).searchParams.get("code")!;
  const issued = await http(origin, "POST", "/oauth/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: authorization.client_id, code_verifier: verifier, resource: authorization.resource } });
  return issued.body.access_token as string;
};

try {
  const token = await exchange(ts.origin, ts.credential);
  const rpc = await Rpc.connect(ts.origin, token);
  const forgeDir = makeRepo(path.join(ts.root, "forge-project"));
  await forge.setup(forgeDir);
  const forgeProject = await createProject(rpc, forgeDir);
  const plainProject = await createProject(rpc, ts.project);

  const seen = new Set<string>();
  const credential = async () => {
    for (let i = 0; i < 600; i++) {
      for (const name of fs.readdirSync(scratch)) {
        if (!name.startsWith("claude.") || seen.has(name)) continue;
        const found = /"Authorization":"Bearer ([^"\\]+)"/i.exec(fs.readFileSync(path.join(scratch, name), "utf8"));
        if (found) {
          seen.add(name);
          return found[1]!;
        }
      }
      await sleep(50);
    }
    throw new Error(`no session was given a credential\n${ts.output().slice(-3000)}`);
  };
  const tokens: Record<string, string> = {};
  const threads: Record<string, string> = {};
  for (const [who, project] of [["agent", forgeProject], ["plain", plainProject]] as const) {
    threads[who] = (await launchThread(rpc, project, `Wait. [[slow:900:1000]] bench-run-${who.length}`)).threadId;
    tokens[who] = await credential();
  }
  // Rows the tools read: links with and without a snapshot, a stack, a legacy link, a subagent, a
  // branch pull request. Written to both homes at once, before the copy.
  await sleep(1500);
  const db = new DatabaseSync(path.join(ts.baseDir, "userdata/statev2.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  const row = (id: string) => db.prepare("SELECT * FROM orchestration_v2_projection_threads WHERE thread_id = ?").get(id) as Record<string, any>;
  const clone = (id: string, from: string, change: (payload: any) => void) => {
    const base = { ...row(from) };
    const payload = JSON.parse(base.payload_json);
    payload.id = id;
    change(payload);
    base.thread_id = id;
    base.payload_json = JSON.stringify(payload);
    const keys = Object.keys(base);
    db.prepare(`INSERT INTO orchestration_v2_projection_threads (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => base[k]));
  };
  const link = (number: number, more: object = {}) => ({
    host: "github.com", repository: "bench/project", number, url: `https://github.com/bench/project/pull/${number}`, source: "manual",
    linkedAt: `2026-01-01T00:00:${String(number % 60).padStart(2, "0")}.000Z`, snapshot: null, stack: null, ...more,
  });
  const snapshot = (state: string, headBranch: string, baseBranch: string) => ({ state, title: `PR on ${baseBranch}`, headBranch, baseBranch, isDraft: false, updatedAt: null, syncedAt: "2026-01-02T00:00:00.000Z" });
  const stack = { kind: "native", id: "S1", number: 3, url: "https://github.com/s/3", base: "main", layers: [{ number: 21, headBranch: "a", state: "open" }, { number: 22, headBranch: "b", state: "open" }] };
  clone("mcp:linked", threads.agent!, (p) => {
    p.pullRequests = [
      link(11, { snapshot: snapshot("open", "one", "main") }), link(12, { snapshot: snapshot("open", "two", "one") }), link(13, { snapshot: snapshot("merged", "three", "main") }),
      link(14, { snapshot: snapshot("closed", "four", "main") }), link(15), link(16, { source: "stack-dismissed" }),
      link(22, { stack, snapshot: snapshot("open", "b", "a") }), link(21, { stack, snapshot: snapshot("open", "a", "main") }),
      link(17, { repository: "bench/other", url: "https://github.com/bench/other/pull/17", snapshot: snapshot("merged", "x", "main") }),
    ];
    p.issues = [{ tracker: "github", host: "github.com", scope: "bench/project", key: "7", projectId: forgeProject, url: "https://github.com/bench/project/issues/7", source: "manual", linkedAt: "2026-01-01T00:00:00.000Z", displayKey: "#7", title: "A bench issue" }];
  });
  clone("mcp:many", threads.agent!, (p) => { p.pullRequests = Array.from({ length: 53 }, (_, i) => link(100 + i)); });
  clone("mcp:legacy", threads.agent!, (p) => { delete p.pullRequests; p.linkedPullRequest = { projectId: forgeProject, repository: "bench/project", number: 5, url: "https://github.com/bench/project/pull/5" }; });
  clone("mcp:child", threads.agent!, (p) => { p.lineage = { ...p.lineage, parentThreadId: threads.agent, relationshipToParent: "subagent" }; });
  clone("mcp:gone", threads.agent!, (p) => { p.deletedAt = "2026-01-02T00:00:00.000Z"; });
  const gone = db.prepare("PRAGMA table_info(orchestration_v2_projection_threads)").all().some((c: any) => c.name === "deleted_at");
  if (gone) db.prepare("UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-02T00:00:00.000Z' WHERE thread_id = 'mcp:gone'").run();

  const copy = path.join(scratch, "base");
  fs.cpSync(ts.baseDir, copy, { recursive: true, filter: (f) => !/\.sqlite|\.sock$/.test(f) });
  db.exec(`VACUUM INTO '${path.join(copy, "userdata/statev2.sqlite")}'`);
  db.close();

  const port = await freePort();
  const given: string[] = [];
  let said = "";
  const run = (argv: string[], ready: string) => {
    home = spawn(argv[0]!, argv.slice(1), {
      env: { HOME: ts.home, USER: "user", LANG: "C.UTF-8", SHELL: "/bin/bash", T3CODE_TELEMETRY_ENABLED: "false", ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: "sk-bench", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    home.stdout!.on("data", (d) => (said += d));
    home.stderr!.on("data", (d) => (said += d));
    return (async () => {
      for (let i = 0; i < 400 && !said.includes(ready); i++) await sleep(50);
      if (!said.includes(ready)) throw new Error(`the Blood side did not start:\n${said}`);
    })();
  };
  if (server) {
    // The server itself: its own threads in the same projects, with the credentials it gives Claude.
    await run([server, "serve", "--base-dir", copy, "--port", `${port}`, "--host", "127.0.0.1", ts.project], "Token: ");
    const other = await Rpc.connect(`http://127.0.0.1:${port}`, token);
    // The same threads as on the TypeScript side, each started again so its session gets a credential.
    for (const who of ["agent", "plain"] as const) await dispatch(other, threads[who]!, randomUUID(), `Wait. [[slow:900:1000]] bench-run-${who.length + 100}`);
    await sleep(3000);
    // A server may resume a cut run by itself, so each credential is asked whose it is.
    const probe: Side = { name: "probe", origin: `http://127.0.0.1:${port}`, tokens: {}, sessions: new Map(), id: 0 };
    const mine: Record<string, string> = {};
    for (let i = 0; i < 6 && Object.keys(mine).length < 2; i++) {
      probe.tokens.p = await credential();
      probe.sessions.delete("p");
      await open(probe, "p");
      const asked = await post(probe, "p", "tools/call", { name: "t3_worktree_status", arguments: {} });
      const root: string = asked.body?.result?.structuredContent?.projectWorkspaceRoot ?? "";
      if (root) mine[root === forgeDir ? "agent" : "plain"] = probe.tokens.p!;
    }
    given.push(mine.agent!, mine.plain!);
  } else {
    await run([binary, copy, `${port}`, `${threads.agent}:claudeAgent`, `${threads.plain}:claudeAgent`], "Listening");
    given.push(...[...said.matchAll(/^(\S+) Bearer (\S+)$/gm)].map((m) => m[2]!));
  }

  const sides: Side[] = [
    { name: "ts", origin: ts.origin, tokens: { ...tokens }, sessions: new Map(), id: 0 },
    { name: "blood", origin: `http://127.0.0.1:${port}`, tokens: { agent: given[0]!, plain: given[1]! }, sessions: new Map(), id: 0 },
  ];
  for (const side of sides) {
    side.tokens.client = await signIn(side.origin, token, "full-access");
    side.tokens.limited = await signIn(side.origin, token, "auto");
    side.tokens.reader = await signIn(side.origin, token, "read-only");
    for (const who of Object.keys(side.tokens)) await open(side, who);
  }

  // TypeScript reads a new link's pull request in the background; that reactor is not ported, so what it
  // fills in is left out where it may have run.
  const synced = /own, after linking|while watching/;
  const SYNCED = /\\?"state\\?":(null|\\?"\w+\\?"),\\?"title.*?\\?"stack\\?":(null|\{.*?\})|\\?"chains\\?":\[.*?\],/g;
  const counts = { same: 0, differ: 0 };
  const succeeded = new Map<string, number>();
  const compare = async (label: string, who: string, method: string, params: any, headers: Record<string, string> = {}) => {
    if (only && !label.includes(only)) return;
    await forge.log();
    const answers: Array<{ text: string; log: string; body: any }> = [];
    for (const side of sides) {
      const response = await post(side, who, method, params, headers);
      const { id: _, ...body } = typeof response.body === "object" ? response.body : { text: response.body };
      const shown = method === "tools/list" ? body.result?.tools?.map((t: any) => t.name) : body;
      const asked = await forge.log();
      if (verbose) console.log(`   ${side.name} asked ${asked.join(", ")}`);
      const writes = asked.filter((l) => /^[A-Z][a-z]+(?!.*(Request|List|Core|Activity)).*|^(POST|PUT|PATCH|DELETE)/.test(l) && /Merge|Update|Close|Reopen|Add|Resolve|Unresolve|Ready|Draft|POST|PUT|PATCH|DELETE|Set/.test(l));
      answers.push({ text: normal(JSON.stringify(shown)), log: writes.join(" | "), body });
    }
    const [a, b] = answers as [typeof answers[0], typeof answers[0]];
    if (synced.test(label)) for (const n of answers) n.text = n.text.replace(SYNCED, "<synced>");
    const same = a.text === b.text && a.log === b.log;
    counts[same ? "same" : "differ"]++;
    if (same && params?.name && a.body.result?.isError === false) succeeded.set(params.name, (succeeded.get(params.name) ?? 0) + 1);
    const cut = (s: string) => (verbose ? s : s.slice(0, 700));
    console.log(`${same ? "same  " : "DIFFER"} ${label} (${who})${same ? ` ${a.body.result?.isError === false ? "ok" : cut(a.body.result?.content?.[0]?.text ?? a.text).slice(0, 110)}` : ""}`);
    if (!same && method === "tools/list") {
      const [x, y] = answers.map((n) => new Set<string>(JSON.parse(n.text)));
      const [p, q] = answers.map((n) => JSON.parse(n.text) as string[]);
      const at = p!.findIndex((n, i) => n !== q![i]);
      console.log(`   order from ${at}: ts ${p!.slice(at, at + 8)} / blood ${q!.slice(at, at + 8)}`);
      console.log(`   only ts ${[...x!].filter((n) => !y!.has(n))}\n   only blood ${[...y!].filter((n) => !x!.has(n))}`);
    } else if (!same || verbose) console.log(`   ts    ${cut(a.text)}\n   blood ${cut(b.text)}${a.log !== b.log ? `\n   ts wrote ${a.log}\n   blood wrote ${b.log}` : ""}`);
    return a.body.result?.structuredContent;
  };
  const call = (name: string, args: object = {}, who = "agent", note = "") => compare(`${name} ${note || JSON.stringify(args).slice(0, 90)}`, who, "tools/call", { name, arguments: args });
  const URL_1 = "https://github.com/bench/project/pull/1";
  const ISSUE = "https://github.com/bench/project/issues/7";

  for (const who of ["agent", "plain", "client"]) await compare("tools/list", who, "tools/list", {});
  // Reads by default thread, by name and by nothing.
  for (const who of ["agent", "plain", "client", "reader"]) {
    for (const name of ["list_thread_pull_requests", "pull_request_read", "pull_request_list", "ci_logs", "list_thread_issues", "list_issues", "read_issue", "read_pull_request_guide"]) await call(name, {}, who);
    await call("list_thread_pull_requests", { threadId: "mcp:linked" }, who);
  }
  await call("list_thread_pull_requests", { threadId: "mcp:linked", states: ["open"] });
  await call("list_thread_pull_requests", { threadId: "mcp:linked", states: ["merged", "closed"] });
  await call("list_thread_pull_requests", { threadId: "mcp:legacy" });
  const page = await call("list_thread_pull_requests", { threadId: "mcp:many" });
  await call("list_thread_pull_requests", { threadId: "mcp:many", cursor: page?.nextCursor ?? "" });
  for (const threadId of ["nope", "linked", "mcp:gone", "t3-thread://v1/mcp:linked", "[x](t3-thread://v1/mcp:linked)", "a".repeat(64), "thread:delegated-task:a:b"]) await call("list_thread_pull_requests", { threadId });
  await call("list_thread_issues", { threadId: "mcp:linked" });
  await call("list_thread_issues", { threadId: "nope" });

  // Links.
  await call("link_pull_request", {});
  await call("link_pull_request", { url: "https://example.com/x" });
  await call("link_pull_request", { repository: "bench/project", number: 3, host: "nowhere.test" });
  await call("link_pull_request", { repository: "nope", number: 3 });
  await call("link_pull_request", { repository: "bench/project", number: 3 });
  await call("link_pull_request", { url: "https://github.com/bench/project/pull/3" }, "agent", "again");
  await call("link_pull_request", { url: "https://gitlab.com/Acme/Web/-/merge_requests/9" });
  await call("link_pull_request", { threadId: "mcp:child", url: URL_1 });
  await call("link_pull_request", { threadId: "mcp:linked", repository: "bench/project", number: 16 }, "client", "a dismissed member");
  await call("link_pull_request", { url: URL_1 }, "client", "no thread");
  await call("link_pull_request", { url: URL_1, threadId: "nope" }, "client");
  await call("link_pull_request", { url: URL_1, threadId: "mcp:linked" }, "reader");
  await call("link_pull_requests", { urls: [URL_1, `${URL_1}/files`, "https://github.com/bench/project/pull/3", "x", "https://gitlab.com/acme/web/-/merge_requests/10"] });
  await call("link_pull_requests", { threadId: "mcp:child", urls: ["nope"] });
  await call("unlink_pull_request", { url: "https://gitlab.com/acme/web/-/merge_requests/9" });
  await call("unlink_pull_request", { url: "https://gitlab.com/acme/web/-/merge_requests/9" }, "agent", "again");
  await call("unlink_pull_requests", { threadId: "mcp:linked", states: ["merged", "closed"] }, "client");
  await call("unlink_pull_requests", { threadId: "mcp:linked", states: ["merged"] });
  await call("list_thread_pull_requests", { threadId: "mcp:linked" }, "agent", "after unlinking");
  await call("list_thread_pull_requests", {}, "agent", "own, after linking");

  // Limits: a client below the thread's modes, another environment, tools that only a thread may use.
  await call("link_pull_request", { url: URL_1, threadId: "mcp:child" }, "limited");
  await call("unwatch_pull_request", { url: URL_1, threadId: "mcp:child" }, "limited");
  await call("link_issue", { url: ISSUE, threadId: "mcp:child" }, "limited");
  await call("create_issue", { title: "x" }, "limited");
  for (const who of ["agent", "client", "reader"]) {
    await call("link_pull_request", { url: URL_1, environmentId: "elsewhere" }, who);
    await call("pull_request_read", { number: 1, environmentId: "elsewhere" }, who);
  }
  await call("pull_request_create", { title: "x", body: "" }, "client");
  await call("pull_request_create", { title: "x", body: "" }, "reader");

  // Watching.
  await call("watch_pull_request", { repository: "bench/project", number: 2 });
  await call("watch_pull_request", { repository: "bench/project", number: 2, until: "merged" });
  await call("unwatch_pull_request", { repository: "bench/project", number: 2 });
  await call("unwatch_pull_request", { repository: "bench/project", number: 2 }, "agent", "again");
  await call("watch_pull_request", { repository: "bench/project", number: 2 }, "agent", "watched again");
  await call("watch_pull_request", { repository: "bench/project", number: 99 }, "agent", "missing on the host");
  await call("watch_pull_request", { threadId: "mcp:child", url: URL_1 });
  await call("watch_pull_request", { threadId: "nope", url: URL_1 }, "client");
  await call("watch_pull_request", { url: URL_1 }, "client");
  await call("watch_pull_request", { url: "https://bitbucket.org/acme/web/pull-requests/1" }, "agent", "another host");
  await call("list_thread_pull_requests", {}, "agent", "while watching");

  // Pull requests.
  for (const include of [[], ["body"], ["checks"], ["threads"], ["comments"], ["diff"], ["body", "checks", "threads", "comments", "diff"]]) await call("pull_request_read", { number: 1, include });
  await call("pull_request_read", { number: 1, include: ["threads"], includeResolved: true });
  await call("pull_request_read", { number: 1, repository: "acme/none" });
  await call("pull_request_read", { number: 99 });
  await call("pull_request_read", { number: 1, cursor: "zzz" });
  await call("pull_request_read", { number: 1, cursor: Buffer.from(JSON.stringify({ threads: null, comments: 2, includeResolved: false })).toString("base64url") }, "agent", "from the third comment");
  await call("pull_request_read", { number: 1, cursor: Buffer.from(JSON.stringify({ threads: null })).toString("base64url") }, "agent", "a short cursor");
  await call("pull_request_read", {}, "agent", "the branch's");
  await call("pull_request_list", { state: "all", limit: 2 });
  await call("pull_request_list", { state: "closed", involvement: "authored", query: "bench" });
  await call("pull_request_list", { cursor: "zzz" });
  await call("pull_request_update", { number: 1 });
  await call("pull_request_update", { number: 1, title: "New", body: "Text" });
  await call("pull_request_update", { number: 1, addLabels: ["bug"], removeLabels: ["old"] });
  await call("pull_request_update", { number: 1, requestReviewers: ["OCTO"] });
  await call("pull_request_update", { number: 1, requestReviewers: ["nobody"] });
  await call("pull_request_update", { number: 1, ready: false });
  await call("pull_request_update", { number: 1, ready: true, state: "closed" });
  await call("pull_request_update", { number: 1, state: "open" });
  await call("pull_request_update", { number: 1, title: "x" }, "client");
  await call("pull_request_update", { number: 1, title: "x" }, "reader");
  await call("pull_request_respond", {});
  await call("pull_request_respond", { resolved: true });
  await call("pull_request_respond", { number: 1, resolved: true, body: "x" });
  await call("pull_request_respond", { number: 1, body: "Thanks" });
  await call("pull_request_respond", { number: 1, reviewThreadId: "PRRT_1", body: "Done", resolved: true });
  await call("pull_request_respond", { number: 1, reviewThreadId: "PRRT_1", resolved: false });
  await call("pull_request_respond", { number: 1, reviewThreadId: "PRRT_other", body: "x" });
  await call("pull_request_review", { number: 1, verdict: "approve" });
  await call("pull_request_review", { number: 1, verdict: "comment", body: "Fine" });
  await call("pull_request_review", { number: 1, verdict: "request-changes", expectedHeadSha: "abcdef1", body: "No" });
  await call("pull_request_review", { number: 1, verdict: "comment", comments: [{ path: "src/module0.ts", line: 1, body: "Here" }] });
  await call("pull_request_review", { number: 1, verdict: "comment", comments: [{ path: "src/none.ts", line: 4, startLine: 2, side: "old", body: "Here" }] });
  const head = git(forgeDir, "rev-parse", "HEAD").trim();
  await call("pull_request_review", { number: 1, verdict: "approve", expectedHeadSha: head, body: "" });
  await call("pull_request_merge", { number: 1, expectedHeadSha: "abcdef1" });
  await call("pull_request_merge", { number: 1, expectedHeadSha: head, method: "squash" });
  await call("pull_request_merge", { number: 1, expectedHeadSha: head, auto: true });
  await call("pull_request_merge", { number: 1, expectedHeadSha: head, stack: true });
  await call("pull_request_merge", { number: 5, expectedHeadSha: git(forgeDir, "rev-parse", "main").trim(), stack: true });
  await call("pull_request_merge", { number: 5, expectedHeadSha: "abcdef1", stack: true });
  await call("pull_request_merge", { number: 1, expectedHeadSha: head }, "client");
  await call("ci_logs", { number: 1 });
  await call("ci_logs", { number: 1, check: "broken", tailLines: 3 });
  await call("ci_logs", { number: 1, check: "nope" });
  await call("ci_rerun", { number: 1 });
  await call("ci_rerun", { number: 1, check: "test" });
  await call("ci_rerun", { number: 1, check: "broken" }, "client");

  // Guides.
  await call("read_pull_request_guide", { url: URL_1 });
  await call("read_pull_request_guide", { url: URL_1 }, "client");
  await call("read_pull_request_guide", { url: "https://gitlab.com/acme/web/-/merge_requests/1" });
  await call("read_pull_request_guide", { url: "x" });
  await call("write_pull_request_guides", { pullRequests: [{ url: URL_1 }, { url: "x" }, { url: "https://gitlab.com/acme/web/-/merge_requests/1" }, { repository: "bench/project", number: 2 }] });
  await call("write_pull_request_guides", { pullRequests: [{ url: URL_1 }] }, "reader");

  // Issues.
  await call("list_issues", { state: "all", query: "bench", limit: 5 });
  await call("list_issues", { projectId: plainProject });
  await call("list_issues", { projectId: "nope" });
  await call("read_issue", { url: ISSUE });
  await call("read_issue", { key: "7" });
  await call("read_issue", { key: "404" });
  await call("read_issue", { url: "https://example.com/1" });
  await call("read_issue", { url: "https://github.com/bench/elsewhere/issues/7" }, "agent", "another repository");
  await call("read_issue", { key: "7" }, "plain");
  await call("read_issue", { key: "7", projectId: forgeProject }, "plain");
  await call("create_issue", { title: "Filed", body: "b", labels: ["bug"], assignees: ["octo"] });
  await call("create_issue", { title: "Filed", scope: "QA" });
  await call("create_issue", { title: "Filed" }, "plain");
  await call("create_issue", { title: "Filed", projectId: forgeProject }, "client");
  await call("create_issue", { title: "Filed", projectId: forgeProject }, "reader");
  await call("comment_on_issue", { key: "7", body: "Hello" });
  await call("comment_on_issue", { url: ISSUE, body: "Hello", audience: "internal" });
  await call("comment_on_issue", { url: "https://github.com/bench/elsewhere/issues/7", body: "x" });
  await call("comment_on_issue", { body: "x" });
  await call("set_issue_state", { key: "7", state: "closed" });
  await call("set_issue_state", { key: "7", state: "nonsense" });
  await call("set_issue_state", { key: "7", state: "Octo" });
  await call("link_issue", { url: ISSUE });
  await call("link_issue", { key: "7" }, "agent", "again by key");
  await call("link_issue", { key: "7", threadId: "mcp:many" });
  await call("link_issue", { key: "7", threadId: "mcp:many" }, "client");
  await call("link_issue", { key: "404" });
  await call("link_issue", { key: "7", threadId: "nope" });
  await call("list_thread_issues", {}, "agent", "after linking");
  await call("unlink_issue", { key: "7" });
  await call("unlink_issue", { url: ISSUE }, "agent", "again");
  await call("list_thread_issues", {}, "agent", "after unlinking");

  // A client that cannot defer tools itself asks T3 to.
  const deferred = { "t3-tool-exposure": "deferred-proxy" };
  await compare("tool_search", "agent", "tools/call", { name: "tool_search", arguments: { query: "theme" } }, deferred);
  await compare("tool_call", "agent", "tools/call", { name: "tool_call", arguments: { name: "list_thread_pull_requests", arguments: {} } }, deferred);
  await call("pull_request_create", { title: "Bench change 1", body: "A body." }, "agent", "on a branch that has one");

  const shot: any = [];
  for (const side of sides) {
    const response = await post(side, "agent", "tools/call", { name: "html_preview", arguments: { html: "<!doctype html><h1>Look</h1>" } });
    const result = response.body?.result;
    for (const block of result?.content ?? []) if (block.type === "image") block.data = "<image>";
    shot.push(JSON.stringify({ ...response.body, id: 0 }));
  }
  counts[shot[0] === shot[1] ? "same" : "differ"]++;
  console.log(`${shot[0] === shot[1] ? "same  " : "DIFFER"} html_preview (agent)${shot[0] === shot[1] ? " ok" : `\n   ts    ${shot[0]}\n   blood ${shot[1]}`}`);

  console.log(`\n${counts.same} same, ${counts.differ} different`);
  console.log(`succeeded alike: ${[...succeeded].map(([name, n]) => `${name} ×${n}`).join(", ")}`);
  if (verbose) console.log(said.replace(/Bearer \S+/g, "Bearer <...>").slice(-3000));
} finally {
  await stop();
}
