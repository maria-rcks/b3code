// Managed Codex accounts against the built server, over the real socket, with made-up credentials.
//
//   unshare -rn sh -c "ip link set lo up && node e2e.mjs <t3-blood> <t3code checkout>"
//
// Run it without a network, as above: the server would otherwise offer the made-up token to OpenAI. The
// checkout, with dependencies, lends the TypeScript token helper and `proper-lockfile`, to show that both
// servers can share a machine. Prints one line per check and exits 1 if any failed.
import { spawn, spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";

const [bin, checkout] = process.argv.slice(2);
const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ca-e2e-"));
const state = path.join(base, "userdata");
const tmp = path.join(base, "tmp");
const secrets = path.join(state, "secrets");
for (const d of [tmp, secrets, path.join(base, "home")]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
const environmentId = crypto.randomUUID();
fs.writeFileSync(path.join(state, "environment-id"), environmentId + "\n");
fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({ providerInstances: { codex: { driver: "codex", config: { setupMode: "managed" } }, plain: { driver: "codex", config: {} } } }));
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const file = path.join(secrets, `provider-auth-${sha("13:codex-chatgptcodex")}.bin`);
const account = { clientId: "oaiapp_fake", accessToken: "made-up-token", refreshToken: "made-up-refresh", expiresAt: Date.now() + 3_600_000, earliestRefreshAt: null, scopes: ["chatgpt.tokens.use.direct"], subject: "nobody", email: "nobody@example.test", idToken: "made-up-id" };
fs.writeFileSync(file, JSON.stringify(account), { mode: 0o600 });
const profileKey = sha(JSON.stringify([account.clientId, account.subject, account.idToken]));

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok && !detail ? "" : `  ${detail}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 20_000 + Math.floor(Math.random() * 20_000);
const env = { ...process.env, TMPDIR: tmp, HOME: path.join(base, "home") };
const server = spawn(bin, ["serve", "--base-dir", base, "--port", String(port), base], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
server.stdout.on("data", (d) => (out += d));
server.stderr.on("data", (d) => (out += d));
const ended = new Promise((r) => server.once("exit", r));
for (let i = 0; i < 400 && !/Token: (\S+)/.test(out); i++) await sleep(25);
const code = /Token: (\S+)/.exec(out)?.[1];
if (!code) { console.log(out); process.exit(1); }
const origin = `http://127.0.0.1:${port}`;
const access = await (await fetch(`${origin}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code, subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: "urn:ietf:params:oauth:token-type:access_token" }) })).json();
const ticket = await (await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${access.access_token}` } })).json();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket.ticket)}`);
await new Promise((r) => (ws.onopen = r));
const waiting = new Map();
ws.onmessage = (e) => {
  for (const m of [JSON.parse(String(e.data))].flat()) {
    const w = waiting.get(m.requestId);
    if (m._tag === "Chunk" && w) { w.values.push(...m.values); ws.send(JSON.stringify({ _tag: "Ack", requestId: m.requestId })); }
    if (m._tag === "Exit" && w) w.exit = m.exit;
  }
};
let next = 1;
const send = (tag, payload) => {
  const id = String(next++), w = { values: [], exit: undefined };
  waiting.set(id, w);
  ws.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
  return w;
};
const until = async (f, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (f()) return true; return false; };
const call = async (tag, payload, ms) => { const w = send(tag, payload); await until(() => w.exit, ms); return w.exit; };
const reason = (exit) => exit?.cause?.[0]?.error ?? exit?.cause ?? exit;

const auth = send("provider.auth.subscribe", { instanceId: "codex" });
await until(() => auth.values.length);
check("sign-in state", auth.values[0]?.phase === "idle" && auth.values[0]?.credentialOwner === "t3", JSON.stringify(auth.values[0]?.methods?.map((m) => m.id)));
const install = send("provider.install.subscribe", { instanceId: "codex" });
await until(() => install.values.length);
check("installation state", install.values[0]?.driver === "codex" && typeof install.values[0]?.canRemove === "boolean", `${install.values[0]?.source} ${install.values[0]?.installedVersion}`);
const plain = reason(await call("provider.install.start", { instanceId: "plain" }));
check("an instance with its own setup is refused", plain?.detail === "Choose managed setup to install Codex in T3 Code.", plain?.detail);
const none = reason(await call("provider.auth.start", { instanceId: "plain" }));
check("sign-in of an unmanaged instance is refused", none?.detail === "This provider does not support sign-in in T3 Code.", none?.detail);

// The token helper, ours and TypeScript's.
const folder = fs.readdirSync(tmp).find((n) => n.startsWith("t3-token-"));
const socket = path.join(tmp, folder ?? "none", "s");
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
check("socket modes", mode(path.dirname(socket)) === "700" && mode(socket) === "600", `${mode(path.dirname(socket))} ${mode(socket)}`);
const helper = (cmd, args) => { const t = Date.now(), r = spawnSync(cmd, args, { encoding: "utf8", env }); return { ...r, ms: Date.now() - t }; };
const words = ["__managed-chatgpt-token", socket, "codex", environmentId];
const ours = helper(bin, [...words, profileKey]);
check("the helper prints the bare token", ours.status === 0 && ours.stdout === "made-up-token" && ours.stderr === "", `${ours.ms} ms`);
const wrong = helper(bin, [...words, "0".repeat(64)]);
check("another sign-in gets nothing", wrong.status === 1 && wrong.stdout === "" && wrong.stderr === "Could not access the managed ChatGPT connection. Reconnect in T3 Code.\n");
const theirs = helper(process.execPath, [path.join(checkout, "apps/server/src/bin.ts"), ...words, profileKey]);
check("the TypeScript helper works against this server", theirs.status === 0 && theirs.stdout === "made-up-token", `${theirs.ms} ms ${theirs.stderr.slice(0, 200)}`);

// The lock is the TypeScript server's own.
const { lock, check: locked } = createRequire(path.join(checkout, "apps/server/package.json"))("proper-lockfile");
const release = await lock(file, { realpath: false, stale: 120_000, update: 10_000 });
const blocked = spawn(bin, [...words, profileKey], { env });
let blockedEnd = 0;
blocked.once("exit", () => (blockedEnd = Date.now()));
await sleep(1500);
check("waits while the TypeScript server holds the lock", blockedEnd === 0);
const freed = Date.now();
await release();
check("and goes on once it is released", await until(() => blockedEnd, 5000), `${blockedEnd - freed} ms later`);
check("leaves no lock behind", !(await locked(file, { realpath: false })) && !fs.existsSync(`${file}.lock`));

// Provider status: asks the real `codex` when there is one, without a network.
const config = send("server.getConfig", {});
let codex;
await until(async () => { const e = await call("server.getConfig", {}); codex = e?.value?.providers?.find((p) => p.instanceId === "codex"); return false; }, 100);
for (let i = 0; i < 60 && !(codex?.auth?.status === "authenticated"); i++) { await sleep(500); codex = (await call("server.getConfig", {}))?.value?.providers?.find((p) => p.instanceId === "codex"); }
check("provider status", codex?.auth?.status === "authenticated" && codex?.auth?.subscriptionSharing === true && codex?.setup?.canInstall === true, JSON.stringify({ message: codex?.message, version: codex?.version, auth: codex?.auth?.profileId }));
void config;

const before = auth.values.length;
const begun = await call("provider.auth.start", { instanceId: "codex", methodId: "chatgpt" });
check("a sign-in starts", begun?.value?.phase === "starting", JSON.stringify(reason(begun))?.slice(0, 160));
await until(() => auth.values.slice(before).some((s) => s.phase === "failed"), 20_000);
check("and says OpenAI cannot be reached", auth.values.at(-1)?.message === "Could not reach ChatGPT sign-in. Try again.", auth.values.at(-1)?.message);
const outcome = await call("provider.auth.logout", { instanceId: "codex" }, 40_000);
check("signs out without a network", outcome?.value?.message?.startsWith("Signed out locally.") && !fs.existsSync(file), outcome?.value?.message);
const files = fs.readdirSync(secrets).filter((n) => n.startsWith("provider-auth-"));
check("no secret file is readable by others", files.every((n) => mode(path.join(secrets, n)) === "600"), files.join(" "));
check("no token in the server's output", !/made-up-(token|refresh|id)/.test(out));

const stopAt = Date.now();
server.kill("SIGTERM");
await ended;
check("stops and removes its socket", fs.readdirSync(tmp).filter((n) => n.startsWith("t3-token-")).length === 0, `${Date.now() - stopAt} ms`);
fs.rmSync(base, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
