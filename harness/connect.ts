// T3 Connect from start to stop, with a relay and a cloudflared that live on this machine only: a server
// that was asked to link with `t3 connect` links itself, starts its tunnel, publishes what a thread does,
// asks for held webhooks when its tunnel returns, and gives the tunnel back when it stops. Prints what the
// relay received, and compares two servers.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node connect.ts ts-src blood'
import { spawnSync } from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as fs from "node:fs";
import * as plain from "node:http";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import { createProject, session, TERMINAL_RUN } from "./lib/client.ts";
import { sleep } from "./lib/clock.ts";
import { freePort, removeRoot, SERVER_DIR, start, target } from "./lib/server.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-connect-"));
const pem = (name: string) => path.join(dir, name);
const openssl = (...args: string[]) => {
  const done = spawnSync("openssl", args, { cwd: dir });
  if (done.status !== 0) throw new Error(String(done.stderr));
};
// A root and a certificate it signed, as a real relay has.
const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
openssl("req", "-x509", ...ec, "-days", "2", "-subj", "/CN=fake root", "-addext", "keyUsage=critical,keyCertSign", "-keyout", "ca-key.pem", "-out", "ca.pem");
fs.writeFileSync(pem("leaf.cnf"), "subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n");
openssl("req", ...ec, "-subj", "/CN=fake relay", "-keyout", "key.pem", "-out", "leaf.csr");
openssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca-key.pem", "-CAcreateserial", "-days", "2", "-extfile", "leaf.cnf", "-out", "cert.pem");

const relayKey = NodeCrypto.generateKeyPairSync("ed25519");
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
const verified = (token: string, key: string) => {
  const [head, body, signature] = token.split(".");
  return NodeCrypto.verify(null, Buffer.from(`${head}.${body}`), NodeCrypto.createPublicKey(key), Buffer.from(signature!, "base64url"));
};

/** A guest link over the running tunnel: what each request is answered, allowed and refused. */
const guests = async (origin: string, rpc: any, threadId: string, seen: string[]) => {
  const attempt = async (payload: object) => {
    try {
      return await rpc.call("guestShare.create", payload);
    } catch (error: any) {
      return { error: error.exit?.cause?.[0]?.error?.reason ?? error.message };
    }
  };
  const made = await attempt({ threadId });
  const url = new URL(made.url ?? "https://none.invalid/#");
  const credential = url.hash.slice(1);
  const share = made.share?.id as string;
  seen.push(`guest create host=${url.host} path=${url.pathname} named=${credential.startsWith(`${share}.`)}`);
  seen.push(`guest create missing thread ${JSON.stringify(await attempt({ threadId: "nope" }))}`);
  const item = async () => {
    const response = await fetch(`${origin}/api/guest/session?share=${share}`, { headers: { cookie } });
    return (await response.text()).length;
  };
  let cookie = "";
  const say = async (label: string, route: string, init: RequestInit = {}) => {
    const response = await fetch(origin + route, { ...init, signal: AbortSignal.timeout(5_000) });
    let body = "";
    if (route.includes("/stream") && response.ok) {
      const { value } = await response.body!.getReader().read();
      body = `starts ${new TextDecoder().decode(value).slice(0, 22)}`;
    } else {
      const text = await response.text();
      body = response.ok ? (text ? "a body" : "") : text.replace(/"traceId":"\w+"/, "");
    }
    seen.push(`guest ${label}: ${response.status} ${body}`);
    return response;
  };
  const json = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const reads = async (label: string) => {
    await say(`${label}: session`, `/api/guest/session?share=${share}`, { headers: { cookie } });
    await say(`${label}: stream`, `/api/guest/stream?share=${share}`, { headers: { cookie } });
    await say(`${label}: item`, `/api/guest/item?share=${share}&item=nope`, { headers: { cookie } });
    await say(`${label}: render`, `/api/guest/render?share=${share}&item=nope`, { headers: { cookie } });
    await say(`${label}: output`, `/api/guest/command-output?share=${share}&item=nope`, { headers: { cookie } });
    await say(`${label}: attachment`, `/api/guest/attachment?share=${share}&id=nope`, { headers: { cookie } });
    await say(`${label}: media`, `/api/guest/media?share=${share}&path=/etc/passwd`, { headers: { cookie } });
    await say(`${label}: message`, `/api/guest/messages?share=${share}`, json({ shareId: share, text: `hello ${label}` }, { cookie }));
  };
  await reads("before joining");
  await say("the invite as a cookie", `/api/guest/session?share=${share}`, { headers: { cookie: `t3_guest_${share}=${credential}` } });
  await say("redeem a forged invite", "/api/guest/redeem", json({ credential: `${credential.slice(0, -2)}AA`, name: "Eve" }));
  await say("redeem with a two-line name", "/api/guest/redeem", json({ credential, name: "a\nb" }));
  const joined = await say("redeem", "/api/guest/redeem", json({ credential, name: "Ada" }));
  cookie = (joined.headers.get("set-cookie") ?? "").split(";")[0]!;
  seen.push(`guest cookie ${(joined.headers.get("set-cookie") ?? "").replace(/=[^;]+/, "=<v>").replace(share, "<share>").replace(/Expires=[^;]+/, "Expires=<t>")}`);
  await say("redeem twice", "/api/guest/redeem", json({ credential, name: "Bob" }));
  await reads("joined");
  await say("message for another link", `/api/guest/messages?share=${share}`, json({ shareId: "other", text: "x" }, { cookie }));
  await say("a tampered cookie", `/api/guest/session?share=${share}`, { headers: { cookie: `${cookie.slice(0, -2)}AA` } });
  await say("an RPC ticket with the cookie", "/api/auth/websocket-ticket", { method: "POST", headers: { cookie } });
  await say("a thread snapshot with the cookie", `/api/orchestration/threads/${threadId}`, { headers: { cookie, "x-t3-orchestration-protocol": "2" } });
  await say("a second message", `/api/guest/messages?share=${share}`, json({ shareId: share, text: "two" }, { cookie }));
  await say("a third message", `/api/guest/messages?share=${share}`, json({ shareId: share, text: "three" }, { cookie }));
  await say("a fourth waiting message", `/api/guest/messages?share=${share}`, json({ shareId: share, text: "four" }, { cookie }));
  seen.push(`guest session has a view ${(await item()) > 0}`);
  await rpc.call("orchestration.dispatchCommand", { type: "thread.guest-share.close", commandId: NodeCrypto.randomUUID(), threadId, shareId: share });
  await reads("closed");
  const second = await attempt({ threadId });
  await say("the old cookie on the new link", `/api/guest/session?share=${second.share?.id}`, { headers: { cookie } });
  await rpc.call("orchestration.dispatchCommand", { type: "thread.archive", commandId: NodeCrypto.randomUUID(), threadId });
  await say("redeem on an archived thread", "/api/guest/redeem", json({ credential: new URL(second.url).hash.slice(1), name: "Ada" }));
  await rpc.call("orchestration.dispatchCommand", { type: "thread.unarchive", commandId: NodeCrypto.randomUUID(), threadId });
  await rpc.call("server.updateSettings", { patch: { guestSharingEnabled: false } });
  seen.push(`guest create with the beta off ${JSON.stringify(await attempt({ threadId }))}`);
  await say("session with the beta off", `/api/guest/session?share=${share}`, { headers: { cookie } });
  await rpc.call("server.updateSettings", { patch: { guestSharingEnabled: true } });
};

/** An app signing in: over the tunnel's host the approval is the hosted app's page, else this server's own. */
const signIn = async (port: number, seen: string[]) => {
  const send = (method: string, route: string, headers: Record<string, string>, body = "") =>
    new Promise<{ status: number; location: string; text: string }>((resolve, reject) => {
      const request = plain.request({ host: "127.0.0.1", port, method, path: route, headers }, (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode!, location: response.headers.location ?? "", text }));
      });
      request.on("error", reject);
      request.end(body);
    });
  const redirect = "http://127.0.0.1:4599/callback";
  const registered = await send("POST", "/oauth/mcp/register", { "content-type": "application/json" }, JSON.stringify({ redirect_uris: [redirect], client_name: "An agent" }));
  const query = new URLSearchParams({ response_type: "code", client_id: JSON.parse(registered.text).client_id, redirect_uri: redirect, code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s1" });
  for (const [label, headers] of [["on the tunnel", { host: "env.t3.invalid", "x-forwarded-proto": "https" }], ["on this machine", {}], ["on another host", { host: "other.t3.invalid", "x-forwarded-proto": "https" }]] as const) {
    const answer = await send("GET", `/oauth/mcp/authorize?${query}`, headers);
    const to = answer.location
      .replace(/client_id=[^&]+/, "client_id=CLIENT")
      .replace(/environment=[0-9a-f-]{36}/, "environment=ENVIRONMENT");
    seen.push(`sign-in ${label}: ${answer.status} ${to}`);
  }
};

const run = async (name: string) => {
  const seen: string[] = [];
  let environmentKey = "";
  let serverPort = 0;
  const endpoint = {
    endpoint: { httpBaseUrl: "https://env.t3.invalid", wsBaseUrl: "wss://env.t3.invalid", providerKind: "cloudflare_tunnel" },
    endpointRuntime: { providerKind: "cloudflare_tunnel", connectorToken: "connector-token", tunnelId: "tunnel-1", tunnelName: "tunnel" },
  };
  const port = await freePort();
  const relayUrl = `https://127.0.0.1:${port}`;
  const answer = (method: string, route: string, bearer: string, body: any): [number, unknown] => {
    const signed = (typ: string) => {
      const token = body.proof as string;
      const claims = claimsOf(token);
      const head = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString());
      return { ok: head.typ === typ && head.alg === "EdDSA" && verified(token, environmentKey), claims };
    };
    const say = (what: string) => void seen.push(`${method} ${route} [${bearer}] ${what}`.trim());
    if (route.endsWith("/environment-link-challenges")) {
      say(JSON.stringify(body));
      const input = `${b64({ alg: "EdDSA", typ: "t3-link-challenge+jwt" })}.${b64({ iat: Math.floor(Date.now() / 1000), nonce: "n" })}`;
      return [200, { challenge: `${input}.${NodeCrypto.sign(null, Buffer.from(input), relayKey.privateKey).toString("base64url")}`, expiresAt: "2099-01-01T00:00:00.000Z" }];
    }
    if (route === "/v1/client/environment-links" && method === "POST") {
      const claims = claimsOf(body.proof);
      environmentKey = claims.environmentPublicKey;
      serverPort = claims.origin.localHttpPort;
      const { proof: _, ...rest } = body;
      say(`${JSON.stringify(rest)} signed=${signed("t3-env-link+jwt").ok} aud=${claims.aud === relayUrl} scopes=${claims.scopes} endpoint=${claims.endpoint.providerKind}`);
      return [200, {
        ok: true, cloudUserId: "user_1", environmentId: claims.environmentId, relayIssuer: relayUrl, environmentCredential: "environment-credential", ...endpoint,
        cloudMintPublicKey: relayKey.publicKey.export({ format: "pem", type: "spki" }),
      }];
    }
    if (route.endsWith("/tunnel/recovery") || (route.endsWith("/tunnel") && method === "POST")) {
      const { ok, claims } = signed("t3-env-managed-tunnel-recovery+jwt");
      const { proof: _, origin, ...rest } = body;
      say(`signed=${ok} lifetime=${claims.exp - claims.iat} claims=${Object.keys(claims).sort()} here=${origin.localHttpPort === serverPort && isDeepStrictEqual(claims.origin, origin)} ${JSON.stringify(rest)}`);
      return [200, route.endsWith("/recovery") ? { status: "ready" } : endpoint];
    }
    if (route.endsWith("/agent-activity")) {
      const { ok, claims } = signed("t3-env-activity+jwt");
      const { updatedAt: _u, environmentId: _e, threadId: _t, deepLink: _d, ...state } = body.state ?? {};
      // Seen or not, depending on how soon the run gets past it.
      if (state.phase !== "starting") say(`signed=${ok} same=${isDeepStrictEqual(claims.state, body.state)} lifetime=${claims.exp - claims.iat} ${body.state ? JSON.stringify(state) : "null"}`);
      return [200, { ok: true, deliveries: [] }];
    }
    if (route.endsWith("/hooks/wake")) return say(""), [200, { pending: true }];
    if (route.endsWith("/link-preferences")) return say(JSON.stringify(body)), [200, body];
    say(JSON.stringify(body ?? null).slice(0, 200));
    return method === "DELETE" ? [200, { ok: true }] : [404, { _tag: "NotFound" }];
  };
  let threadId = "";
  const relay = https.createServer({ key: fs.readFileSync(pem("key.pem")), cert: fs.readFileSync(pem("cert.pem")) }, (request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const route = request.url!.replace(/environments\/[^/]+/, "environments/ENV").replace(/environment-links\/[^/]+/, "environment-links/ENV").replace(/threads\/[^/]+/, "threads/THREAD");
      let status = 500;
      let body: unknown = {};
      try {
        [status, body] = answer(request.method!, route, String(request.headers.authorization ?? "").replace("Bearer ", ""), text ? JSON.parse(text) : undefined);
      } catch (error) {
        seen.push(`the relay could not read ${route}: ${error}`);
      }
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  relay.on("tlsClientError", (error) => void (seen.at(-1) !== `TLS ${error.message}` && seen.push(`TLS ${error.message}`)));
  await new Promise<void>((resolve) => relay.listen(port, "127.0.0.1", resolve));

  const tunnelLog = pem(`tunnel-${name}.log`);
  fs.writeFileSync(tunnelLog, "");
  const tunnels = () => fs.readFileSync(tunnelLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const until = async (what: string, ready: () => unknown, ms = 60_000) => {
    for (let waited = 0; waited < ms; waited += 50) {
      if (ready()) return;
      await sleep(50);
    }
    throw new Error(`${name}: ${what} never happened\n${seen.join("\n")}\n${server.output().slice(-3000)}`);
  };
  const program = path.join(import.meta.dirname, "connect/cloudflared.mjs");
  fs.chmodSync(program, 0o755);
  const agent = path.join(SERVER_DIR, "scripts/dev-replay-agent.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
  const secrets = path.join(root, "base/userdata/secrets");
  fs.mkdirSync(secrets, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, "home"));
  fs.mkdirSync(path.join(root, "project"));
  fs.writeFileSync(path.join(root, "base/userdata/settings.json"), JSON.stringify({ guestSharingEnabled: true, providerInstances: { devReplay: { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [agent] } } } }));
  // What `t3 connect` leaves behind: a sign-in that is good for a while, and the wish to be linked.
  fs.writeFileSync(path.join(secrets, "cloud-cli-oauth-token.bin"), JSON.stringify({ accessToken: "cli-access", refreshToken: "cli-refresh", expiresAtEpochMs: Date.now() + 86_400_000 }), { mode: 0o600 });
  fs.writeFileSync(path.join(secrets, "cloud-cli-desired-link.bin"), "managed", { mode: 0o600 });
  const server = await start(target(name), 9, {
    root,
    env: {
      T3CODE_RELAY_URL: relayUrl,
      T3CODE_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.t3.invalid$").toString("base64")}`,
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "client",
      NODE_EXTRA_CA_CERTS: pem("ca.pem"),
      T3CODE_CLOUDFLARED_PATH: program,
      FAKE_TUNNEL_LOG: tunnelLog,
      FAKE_TUNNEL_ORIGIN: "http://127.0.0.1:1",
      T3_DEV_REPLAY_AGENT: agent,
      T3_NODE: process.execPath,
    },
  });
  try {
    await until("the tunnel's start", () => tunnels().length === 1);
    if (serverPort !== server.port) throw new Error(`${name}: the proof names port ${serverPort}, not ${server.port}`);
    const { token, rpc } = await session(server);
    const http = async (method: string, route: string, body?: unknown) => {
      const response = await fetch(`${server.origin}${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: (await response.json()) as any };
    };
    let state: any;
    for (let i = 0; i < 100 && !state?.tunnelHostname; i++) (state = (await http("GET", "/api/connect/link-state")).body), await sleep(100);
    const { reachability: _, relayUrl: url, relayIssuer: issuer, ...rest } = state;
    seen.push(`link-state ${JSON.stringify(rest)} here=${url === relayUrl && issuer === relayUrl}`);
    const saved = await http("POST", "/api/connect/preferences", { publishAgentActivity: true, holdWebhooksWhileOffline: true });
    const { relayUrl: _u, relayIssuer: _i, reachability: _r, ...kept } = saved.body;
    seen.push(`preferences ${saved.status} ${JSON.stringify(kept)}`);

    // The tunnel drops; its return asks for the webhooks the relay held.
    process.kill(tunnels()[0].pid, "SIGKILL");
    await until("the second tunnel", () => tunnels().length === 2);
    await until("the request for held webhooks", () => seen.some((line) => line.includes("/hooks/wake")));

    const db = () => new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"), { readOnly: true });
    const payloads = (table: string) => {
      const open = db();
      try {
        return open.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId).map((row: any) => JSON.parse(row.p));
      } finally {
        open.close();
      }
    };
    const projectId = await createProject(rpc, server.project);
    threadId = NodeCrypto.randomUUID();
    const id = () => NodeCrypto.randomUUID();
    const command = (value: object) => rpc.call("orchestration.dispatchCommand", { commandId: id(), threadId, ...value });
    await command({ type: "thread.create", projectId, title: "On the phone", modelSelection: { instanceId: "devReplay", model: "approval" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
    await command({ type: "message.dispatch", messageId: id(), text: "go", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
    const said = (phase: string) => seen.some((line) => line.includes("/agent-activity") && line.includes(phase));
    await until("the approval", () => said("waiting_for_approval"));
    const pending = payloads("runtime_requests").find((request) => request.status === "pending");
    await command({ type: "runtime-request.respond", requestId: pending.id, decision: "accept" });
    await until("the end of the run", () => payloads("runs").some((r) => TERMINAL_RUN.has(r.status)));
    await until("the completion", () => said('"completed"'));
    await guests(server.origin, rpc, threadId, seen);
    await signIn(server.port, seen);
    await command({ type: "thread.settle" });
    await until("the cleared card", () => seen.at(-1)!.endsWith(" null"));
    await rpc.close?.();
    await server.stop();
    await sleep(300);
    for (const start of tunnels()) seen.push(`cloudflared ${start.args.join(" ")} token=${start.token} gone=${!fs.existsSync(`/proc/${start.pid}`)}`);
    const left = fs.readdirSync(secrets).filter((file) => file.startsWith("cloud-")).sort();
    seen.push(`secrets ${left.join(" ")}`);
  } catch (error) {
    await server.stop();
    throw error;
  } finally {
    relay.closeAllConnections();
    relay.close();
    removeRoot({ root });
  }
  return seen;
};

const names = process.argv.slice(2);
const results: string[][] = [];
for (const name of names) {
  const lines = await run(name);
  console.log(`\n== ${name}\n${lines.join("\n")}`);
  results.push(lines);
}
fs.rmSync(dir, { recursive: true, force: true });
if (results.length === 2) console.log(`\n${isDeepStrictEqual(results[0], results[1]) ? "same" : "DIFFERENT"}: ${results[0]!.length} and ${results[1]!.length} lines`);
process.exit(0);
