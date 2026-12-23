// Starts the server with `--tailscale-serve` and follows what a client sees. See run.sh.
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";

const [binary, dir, name] = process.argv.slice(2);
const PORT = Number(process.env.E2E_PORT ?? 14873);
const SERVE_PORT = Number(process.env.E2E_SERVE_PORT ?? 18443);
const served = `https://${name}:${SERVE_PORT}/`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = () => {
  try {
    return JSON.parse(readFileSync(`${dir}/serve.json`, "utf8")).Web[`${name}:${SERVE_PORT}`]?.Handlers["/"]?.Proxy;
  } catch {
    return undefined;
  }
};
let failed = false;
const check = (what, ok, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail === undefined ? "" : `: ${detail}`}`);
};
const until = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (test()) return true;
  return false;
};

// Tailscale's side: HTTPS on the Serve port, to whatever the configuration names.
const tls = { key: readFileSync(`${dir}/tls.key`), cert: readFileSync(`${dir}/tls.pem`) };
const proxy = https.createServer(tls, (request, response) => {
  const target = root();
  const gone = () => response.writeHead(502).end();
  if (target === undefined) return gone();
  request.pipe(
    http
      .request(new URL(request.url, target), { method: request.method, headers: request.headers }, (upstream) => {
        response.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(response);
      })
      .on("error", gone),
  );
});
await new Promise((resolve) => proxy.listen(SERVE_PORT, "127.0.0.1", resolve));

mkdirSync(`${dir}/home`);
mkdirSync(`${dir}/work`);
const server = spawn(
  binary,
  ["serve", "--host", "0.0.0.0", "--port", String(PORT), "--base-dir", `${dir}/home`, "--tailscale-serve", "--tailscale-serve-port", String(SERVE_PORT), `${dir}/work`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let out = "";
server.stdout.on("data", (chunk) => (out += chunk));
server.stderr.on("data", (chunk) => (out += chunk));
const exited = new Promise((resolve) => server.once("exit", (code, signal) => resolve(code ?? signal)));

check("the server prints a pairing code", await until(() => /Token: (\S+)/.test(out), 20_000));
const code = /Token: (\S+)/.exec(out)?.[1];
const origin = `http://127.0.0.1:${PORT}`;
const issued = await fetch(`${origin}/oauth/token`, {
  method: "POST",
  body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: code,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
  }),
});
const authorization = `Bearer ${(await issued.json()).access_token}`;
const { ticket } = await (await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization } })).json();
const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
const configs = [];
let once;
socket.onmessage = (event) => {
  for (const frame of [JSON.parse(event.data)].flat()) {
    if (frame._tag === "Chunk") {
      for (const value of frame.values) if (value.type === "snapshot") configs.push(value.config);
      socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
    } else if (frame._tag === "Exit") once = frame.exit;
  }
};
await new Promise((resolve) => (socket.onopen = resolve));
const ask = (id, tag) => socket.send(JSON.stringify({ _tag: "Request", id, tag, payload: {}, headers: [] }));
ask("1", "subscribeServerConfig");
const urls = (config) => (config?.directEndpoints ?? []).map((endpoint) => `${endpoint.kind} ${endpoint.httpBaseUrl}`);

check("Serve is configured", await until(() => root() === `http://127.0.0.1:${PORT}`, 10_000), root());
check("a subscriber learns the HTTPS name", await until(() => urls(configs.at(-1)).includes(`tailnet ${served}`), 15_000), `${configs.length} snapshots, ${urls(configs.at(-1)).join(", ")}`);
const targets = JSON.stringify(configs.at(-1)?.remoteOpenTargets);
check("ssh targets name the tailnet host", targets.includes(`"kind":"tailscale","host":"${name}"`), targets);
ask("2", "server.getConfig");
await until(() => once !== undefined, 10_000);
check("server.getConfig has both at once", urls(once?.value).includes(`tailnet ${served}`) && once.value.remoteOpenTargets.length > 0);
const { environmentId } = await (await fetch(`${origin}/.well-known/t3/environment`)).json();
check("the HTTPS name answers as this server", environmentId === once?.value.environment.environmentId, environmentId);

// Pairing over the tailnet, with the route there and after it was removed by hand.
const pair = (...extra) =>
  new Promise((resolve) =>
    execFile(binary, ["pair", "--base-dir", `${dir}/home`, "--tailscale", "--tailscale-serve-port", String(SERVE_PORT), ...extra], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, text: stdout + stderr })),
  );
const again = await pair();
check("t3 pair --tailscale gives the HTTPS name", again.code === 0 && again.text.includes(`Pairing URL: ${served}pair#token=`) && !again.text.includes("Note:"), /Pairing URL: \S+#/.exec(again.text)?.[0]);
writeFileSync(`${dir}/serve.json`, JSON.stringify({ Web: {} }));
const fresh = await pair();
check("it publishes a server that is not yet", root() === `http://127.0.0.1:${PORT}` && fresh.text.includes("persists across restarts"), root());
const link = /Pairing URL: \S+#token=(\S+)/.exec(fresh.text)?.[1];
const paired = await fetch(`${origin}/oauth/token`, {
  method: "POST",
  body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: link,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
  }),
});
check("the server takes the token", paired.status === 200, paired.status);
writeFileSync(`${dir}/policy.json`, JSON.stringify({ schemaVersion: 1, organization: "Example Corp", limits: { clients: ["desktop", "local-browser"] } }));
process.env.T3CODE_DEV_MANAGED_POLICY_PATH = `${dir}/policy.json`;
const refused = await pair();
delete process.env.T3CODE_DEV_MANAGED_POLICY_PATH;
check("a policy that keeps clients local refuses it", refused.code !== 0 && refused.text.includes("so Tailscale Serve cannot be turned on"));

// Someone's unclean exit leaves the route on a port nobody listens on.
writeFileSync(`${dir}/serve.json`, JSON.stringify({ Web: { [`${name}:${SERVE_PORT}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } } } }));
const from = Date.now();
check("a route on a dead port is taken back", await until(() => root() === `http://127.0.0.1:${PORT}`, 40_000), `${Math.round((Date.now() - from) / 1000)} s`);

socket.close();
server.kill("SIGTERM");
const ended = await Promise.race([exited, sleep(20_000).then(() => "still running")]);
check("the server stops", ended === 0, ended);
check("its route is gone", root() === undefined, root());
console.log("serve calls:");
for (const call of readFileSync(`${dir}/calls`, "utf8").split("\n")) if (/^serve (?!status)/.test(call)) console.log(`  tailscale ${call}`);
console.log("log:");
for (const line of out.split("\n")) if (line.includes("Tailscale")) console.log(`  ${line}`);
if (failed) console.log(out.slice(-3000));
if (ended === "still running") server.kill("SIGKILL");
proxy.close();
proxy.closeAllConnections();
process.exit(failed ? 1 : 0);
