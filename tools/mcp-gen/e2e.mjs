// End to end against scripted peers, in a VM: e2e.mjs <t3-blood> <mcp-probe>
// 1. The real server signs a user's OAuth server in over RPC.
// 2. The probe (the same mcp package, plus a way to issue a thread credential) relays the gateway.
// 3. The claude CLI, on a fake Messages API, calls a T3 tool, the gateway server and the stdio one.
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { exchange, Rpc, http } from "../../harness/lib/rpc.ts";
import { post, rpc, token } from "./client.mjs";
import { serve as upstream } from "./upstream.mjs";
import { serve as anthropic } from "./fake-anthropic.mjs";

const [server, probe] = process.argv.slice(2);
const here = import.meta.dirname;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-e2e-"));
const base = path.join(root, "home");
const userHome = path.join(root, "user");
fs.mkdirSync(path.join(base, "userdata"), { recursive: true });
fs.mkdirSync(path.join(userHome, ".codex"), { recursive: true });
fs.mkdirSync(path.join(root, "project"));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
};

const peer = await upstream();
const plain = await upstream({ oauth: false });
fs.writeFileSync(
  path.join(base, "userdata", "settings.json"),
  JSON.stringify({
    mcpGatewayEnabled: true,
    mcpServers: {
      open: { enabled: true, transport: { type: "http", url: `${plain.origin}/open`, headers: [{ name: "X-Custom", value: "kept", sensitive: false }] } },
      private: { enabled: true, transport: { type: "http", url: `${peer.origin}/private`, headers: [] } },
      local: { enabled: true, transport: { type: "stdio", command: process.execPath, args: [path.join(here, "upstream.mjs"), "stdio"], env: [{ name: "UPSTREAM_SUFFIX", value: " (env ok)", sensitive: false }] } },
    },
  }),
);
fs.writeFileSync(path.join(userHome, ".claude.json"), JSON.stringify({ mcpServers: { mine: { command: "npx", args: ["-y", "thing"], env: { KEY: "sk-secret" }, timeout: 5 } } }));
fs.writeFileSync(path.join(userHome, ".codex", "config.toml"), '[mcp_servers.remote]\nurl = "https://example.invalid/mcp"\nbearer_token_env_var = "REMOTE_TOKEN"\n');

const children = [];
const start = (command, args, ready, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let out = "";
    const read = (chunk) => {
      out += chunk;
      if (ready.test(out)) resolve({ child, out: () => out });
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", (code) => reject(new Error(`${command} exited ${code}: ${out}`)));
  });

try {
  const serverPort = 4871;
  const probePort = 4872;
  const live = await start(server, ["serve", "--base-dir", base, "--port", `${serverPort}`, path.join(root, "project")], /Token: \S+/, { HOME: userHome });
  const origin = `http://127.0.0.1:${serverPort}`;
  const session = await exchange(origin, /Token: (\S+)/.exec(live.out())[1]);
  const client = await Rpc.connect(origin, session);

  check("the server's /mcp refuses without a credential", (await post(`${origin}/mcp`, rpc(1, "ping"))).status === 401);
  const apps = await client.call("mcpApps.toolInfo", { threadId: "t", itemId: "i", name: "x" }).catch((e) => e.message);
  check("mcpApps answers a typed error", String(apps).includes("McpAppRequestError"), String(apps).slice(0, 200));

  const states = async () => Object.fromEntries((await client.call("mcpGateway.servers")).servers.map((s) => [s.name, [s.signIn, s.unavailable ?? "", Boolean(s.icon)]]));
  const before = await states();
  check("gateway.servers before sign-in", before.private[0] === "signed-out" && before.open[0] === "no-sign-in" && before.local[1] === "runs-locally", JSON.stringify(before));
  const { authorizationUrl } = await client.call("mcpGateway.signIn.start", { server: "private" });
  const approved = await fetch(authorizationUrl, { redirect: "manual" });
  const callbackUrl = approved.headers.get("location");
  check("sign-in start", new URL(authorizationUrl).searchParams.get("code_challenge_method") === "S256" && callbackUrl.startsWith("http://127.0.0.1:"));
  const wrong = await client.call("mcpGateway.signIn.complete", { server: "private", callbackUrl: "http://127.0.0.1:1/callback?code=x&state=y" }).catch((e) => e.message);
  check("sign-in refuses another address", String(wrong).includes("isn't from this sign-in"), String(wrong).slice(0, 120));
  const done = await client.call("mcpGateway.signIn.complete", { server: "private", callbackUrl });
  check("sign-in complete", typeof done.signedInAt === "string");
  const after = await states();
  check("gateway.servers after sign-in", after.private[0] === "signed-in" && after.private[2] === true, JSON.stringify(after));
  const found = await client.call("tools.agentMcpServers");
  check("agents' own config files", found.servers.map((s) => s.name).join() === "mine,remote" && found.servers[0].transport.env[0].value === "" && found.servers[0].dropped.join() === "timeout" && found.servers[1].transport.headers[0].value === "Bearer ${REMOTE_TOKEN}", JSON.stringify(found).slice(0, 200));
  const settingsText = fs.readFileSync(path.join(base, "userdata", "settings.json"), "utf8");
  check("no token in settings", !settingsText.includes("access-") && !settingsText.includes("refresh-"));

  // The probe's credential names this thread; the tools refuse a caller they cannot find.
  const callerRoot = path.join(root, "caller-project");
  fs.mkdirSync(callerRoot, { recursive: true });
  await client.call("projects.mutate", { type: "project.create", commandId: "e2e-project", projectId: "e2e-project", title: "e2e", workspaceRoot: callerRoot });
  await client.call("orchestration.dispatchCommand", { type: "thread.create", commandId: "e2e-thread", threadId: "thread-probe", projectId: "e2e-project", title: "caller", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });

  const relay = await start(probe, [base, `${probePort}`, "live"], /Listening/);
  const authorization = /Authorization: (Bearer \S+)/.exec(relay.out())[1];
  const routed = Object.fromEntries(relay.out().split("\n").filter((l) => /^(open|private|local) /.test(l)).map((l) => l.split(" ")));
  const gateway = `http://127.0.0.1:${probePort}/mcp/up/private`;
  check("routing", routed.private === gateway && routed.open === `${plain.origin}/open` && routed.local === process.execPath, JSON.stringify(routed));

  const mine = { authorization };
  const init = await post(gateway, rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } }), mine);
  const upstreamSession = init.headers.get("mcp-session-id");
  check("gateway initialize", init.status === 200 && upstreamSession && init.text.includes("private-server") && init.headers.get("cache-control") === "no-store, no-transform", `${init.status} ${JSON.stringify([...init.headers])} ${init.text}`);
  const called = await post(gateway, rpc(2, "tools/call", { name: "echo", arguments: { text: "hi" } }), { ...mine, "mcp-session-id": upstreamSession });
  check("gateway tools/call over SSE", called.status === 200 && called.headers.get("content-type").startsWith("text/event-stream") && called.text.includes("private-server says hi"));
  const seenByPeer = peer.log.filter((e) => e.path === "/private" && e.method);
  check("upstream saw its own token, never T3's", seenByPeer.every((e) => e.authorization.startsWith("Bearer access-")) && !JSON.stringify(peer.log).includes(authorization.slice(7)));
  check("unknown upstream session", (await post(gateway, rpc(3, "ping"), { ...mine, "mcp-session-id": "someone-else" })).status === 404);
  check("no credential", (await post(gateway, rpc(3, "ping"))).status === 401);
  check("browser origin", (await post(gateway, rpc(3, "ping"), { ...mine, origin: "http://evil" })).status === 403);
  check("unrouted name", (await post(gateway.replace(/private$/, "open"), rpc(3, "ping"), mine)).status === 404);
  await fetch(`${peer.origin}/_revoke-access`);
  const refreshed = await post(gateway, rpc(4, "tools/call", { name: "echo", arguments: { text: "again" } }), { ...mine, "mcp-session-id": upstreamSession });
  check("revoked access token is refreshed once", refreshed.text.includes("says again") && peer.log.some((e) => e.grant === "refresh_token"));

  // Streaming: what the upstream sends first arrives first.
  const sessionHeaders = { ...mine, "mcp-session-id": upstreamSession };
  const sse = (body, headers = sessionHeaders, method = "POST", url = gateway) =>
    fetch(url, { method, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const timed = async (response, until) => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const started = performance.now();
    const at = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      at.push(performance.now() - started);
      if (until?.(text)) break;
    }
    return { text, first: at[0], last: at.at(-1), cancel: () => reader.cancel() };
  };
  const slow = await timed(await sse(rpc(10, "tools/call", { name: "echo", arguments: { text: "slow:1500" } })));
  check("progress arrives before the result", slow.text.includes("notifications/progress") && slow.text.includes("says slow:1500") && slow.last - slow.first > 1000, `${Math.round(slow.first)} ms, then ${Math.round(slow.last)} ms`);
  const silent = await sse(rpc(11, "tools/call", { name: "echo", arguments: { text: "silent:2500" } }));
  const late = await timed(silent);
  check("a call the upstream is slow to answer becomes an event stream", silent.status === 200 && silent.headers.get("content-type").startsWith("text/event-stream") && late.text.includes("says silent:2500"), late.text.slice(0, 80));
  if (process.env.LONG) {
    // Longer than the server's 95 s connection idle limit, with nothing sent meanwhile.
    const long = await (await sse(rpc(12, "tools/call", { name: "echo", arguments: { text: "slow:110000" } }))).text();
    check("a 110 s silent wait is not cut off", long.includes("says slow:110000"), long.slice(-80));
  }
  const standing = await sse(undefined, sessionHeaders, "GET");
  const stream = await timed(standing, (t) => (t.match(/notifications\/message/g)?.length ?? 0) >= 4);
  check("GET opens the upstream's standing stream", standing.status === 200 && stream.text.includes("é€😀"), `${stream.text.match(/notifications\/message/g)?.length} messages`);
  await stream.cancel();
  await new Promise((r) => setTimeout(r, 1500));
  check("leaving closes the upstream stream", peer.streams.open === 0, `${peer.streams.open} open`);

  // Waiting relays hold no HTTP worker: 40 of them, then an ordinary request.
  const waiting = Array.from({ length: 40 }, (_, i) => sse(rpc(100 + i, "tools/call", { name: "echo", arguments: { text: "slow:4000" } })).then((r) => r.text()));
  await new Promise((r) => setTimeout(r, 500));
  const asked = performance.now();
  const ping = await post(`http://127.0.0.1:${probePort}/mcp`, rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } }), mine);
  const took = performance.now() - asked;
  const page = await fetch(`${origin}/.well-known/t3/environment`);
  const answered = await Promise.all(waiting);
  check("40 waiting relays leave the HTTP workers free", ping.status === 200 && took < 500 && page.ok && answered.every((t) => t.includes("says slow:4000")), `${Math.round(took)} ms, ${answered.filter((t) => t.includes("says slow")).length}/40 answered`);

  const revoked = await sse(undefined, sessionHeaders, "GET");
  const reading = timed(revoked);
  const settingsFile = path.join(base, "userdata", "settings.json");
  const original = fs.readFileSync(settingsFile, "utf8");
  await client.call("server.updateSettings", { patch: { mcpGatewayEnabled: false } });
  const ended = await Promise.race([reading.then(() => true), new Promise((r) => setTimeout(() => r(false), 15_000))]);
  check("turning the gateway off ends an open stream", ended);
  await client.call("server.updateSettings", { patch: { mcpGatewayEnabled: true } });
  await new Promise((r) => setTimeout(r, 6000));

  const model = await anthropic([
    ["mcp__t3-code__t3_environment_read", {}],
    ["mcp__private__echo", { text: "through the gateway" }],
    ["mcp__local__echo", { text: "over stdio" }],
    ["mcp__t3-code__t3_mcp_servers_read", {}],
  ]);
  const config = path.join(root, "mcp.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      mcpServers: {
        "t3-code": { type: "http", url: `http://127.0.0.1:${probePort}/mcp`, headers: { Authorization: authorization } },
        private: { type: "http", url: routed.private, headers: { Authorization: authorization } },
        local: { type: "stdio", command: process.execPath, args: [path.join(here, "upstream.mjs"), "stdio"], env: { UPSTREAM_SUFFIX: " (env ok)" } },
      },
    }),
  );
  const claude = await new Promise((resolve) =>
    execFile(
      "claude",
      ["-p", "use the tools", "--model", "claude-haiku-4-5", "--mcp-config", config, "--strict-mcp-config", "--allowedTools", "mcp__t3-code,mcp__private,mcp__local", "--output-format", "json"],
      { cwd: path.join(root, "project"), timeout: 120_000, env: { PATH: process.env.PATH, HOME: userHome, ANTHROPIC_BASE_URL: model.origin, ANTHROPIC_API_KEY: "fake-key", CLAUDE_CONFIG_DIR: path.join(root, "claude"), DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false" } },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  );
  check("claude turn", !claude.error && claude.stdout.includes('"done"'), claude.error ? `${claude.error.message} ${claude.stderr}`.slice(0, 300) : "");
  const offered = model.seen.offered.filter((n) => n.startsWith("mcp__t3-code__"));
  check("claude was offered T3's tools", offered.length > 50, `${offered.length} t3-code tools`);
  const results = model.seen.results;
  check("claude called t3_environment_read", results[0] && !results[0].error && results[0].text.includes('"environmentId"') && results[0].text.includes('"preferences"'), results[0]?.text.slice(0, 160));
  check("claude called the gateway server", results[1]?.text.includes("private-server says through the gateway"), results[1]?.text);
  check("claude called the stdio server", results[2]?.text.includes("stdio-server says over stdio (env ok)"), results[2]?.text);
  check("claude called t3_mcp_servers_read", results[3]?.text.includes('"private"') && results[3]?.text.includes('"local"'), results[3]?.text.slice(0, 120));

  await client.call("mcpGateway.signOut", { server: "private" });
  const out = await post(gateway, rpc(5, "ping"), { ...mine, "mcp-session-id": upstreamSession });
  check("after sign-out the gateway asks for sign-in", out.status === 401 && out.text.includes("mcp_sign_in_required"), out.text);

  // The stdio bridge ACP agents use, and its one-call form.
  const bridgeEnv = { T3_ACP_MCP_ENDPOINT: `http://127.0.0.1:${probePort}/mcp`, T3_ACP_MCP_AUTHORIZATION: authorization };
  const bridged = await new Promise((resolve) => {
    const child = execFile(server, ["acp-mcp-bridge"], { env: { ...process.env, ...bridgeEnv }, timeout: 30_000 }, (error, stdout) => resolve({ error, stdout }));
    const lines = [
      rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "acp", version: "1" } }),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      rpc(2, "tools/list"),
      rpc(3, "tools/call", { name: "t3_environment_read", arguments: {} }),
    ];
    child.stdin.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n");
  });
  const replies = bridged.stdout.trim().split("\n").map((l) => JSON.parse(l));
  const byId = new Map(replies.map((r) => [r.id, r]));
  check("stdio bridge", byId.get(1)?.result.serverInfo.name === "T3 Code" && byId.get(2)?.result.tools.length > 50 && byId.get(3)?.result.isError === false && byId.get(null)?.error.code === -32700, `${replies.length} replies`);
  const one = await new Promise((resolve) => execFile(server, ["acp-mcp-call", "t3_environment_read", "{}"], { env: { ...process.env, ...bridgeEnv }, timeout: 30_000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })));
  check("acp-mcp-call", !one.error && JSON.parse(one.stdout).structuredContent?.label !== undefined && JSON.parse(one.stdout).content.length === 0, `${one.stdout}${one.stderr}`.slice(0, 160));
  client.close();
} catch (error) {
  failed++;
  console.log(`FAIL ${error.stack} ${error.cause?.code ?? ""} ${error.cause?.message ?? ""}`);
  for (const child of children) console.log(`${child.spawnfile} ${child.exitCode} ${child.signalCode}`);
} finally {
  for (const child of children) child.kill();
  peer.server.close();
  plain.server.close();
  if (!failed) fs.rmSync(root, { recursive: true, force: true });
  else console.log(`left ${root}`);
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
