// The HTTP routes: discovery, sign-in, sessions, snapshots, guests and MCP.
import { createHash, createHmac } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { PROTOCOL } from "../../lib/rpc.ts";
import type { Group } from "./index.ts";

const volatile = { ignore: ["expiresAt", "expires_in", "issuedAt", "lastConnectedAt", "serverVersion"] };

const exchangeForm = (code: string) => ({
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
  subject_token: code,
  subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
  requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
});

export const httpGroups: Group[] = [
  {
    name: "discovery",
    async run(t) {
      for (const url of [
        "/.well-known/t3/environment",
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
      ])
        await t.http(`HTTP GET ${url}`, "GET", url);
      await t.http("HTTP GET /", "GET", "/", {});
      await t.http("HTTP GET /pair", "GET", "/pair", {});
      await t.http("HTTP GET /ws", "GET", `/ws?orchestrationProtocol=${PROTOCOL}`, { label: "no credential" });
      await t.http("HTTP GET /ws", "GET", "/ws?orchestrationProtocol=1", { label: "old protocol" });
      await t.http("HTTP OPTIONS /api/auth/session", "OPTIONS", "/api/auth/session", {
        headers: { origin: "https://app.t3.codes", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
      });
      await t.http("HTTP POST /api/observability/v1/traces", "POST", "/api/observability/v1/traces", { token: t.token, json: { resourceSpans: [] } });
    },
  },
  {
    name: "auth",
    async run(t) {
      const token = t.token;
      const session = "HTTP GET /api/auth/session";
      await t.http(session, "GET", "/api/auth/session", { token, ignore: [...volatile.ignore, "sessionId"] });
      await t.http(session, "GET", "/api/auth/session", { label: "anonymous" });
      await t.http(session, "GET", "/api/auth/session", { label: "bad token", token: "nope" });
      const exchange = "HTTP POST /oauth/token";
      const form = {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "AAAAAAAAAAAA",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      };
      await t.http(exchange, "POST", "/oauth/token", { form, label: "bad code" });
      await t.http(exchange, "POST", "/oauth/token", { form: { grant_type: "password" }, label: "bad grant" });
      const pairing = "HTTP POST /api/auth/pairing-token";
      const made = await t.http(pairing, "POST", "/api/auth/pairing-token", { token, json: { label: "extra", scopes: ["orchestration:read"] }, ignore: ["id", "expiresAt"] });
      await t.http(pairing, "POST", "/api/auth/pairing-token", { json: {}, label: "anonymous" });
      const narrow = await t.http(exchange, "POST", "/oauth/token", { form: { ...form, subject_token: made?.body?.credential ?? "x" }, label: "scoped", ignore: volatile.ignore });
      await t.http(exchange, "POST", "/oauth/token", { form: { ...form, subject_token: made?.body?.credential ?? "x" }, label: "reused code" });
      await t.http(pairing, "POST", "/api/auth/pairing-token", { token: narrow?.body?.access_token, json: {}, label: "no scope" });
      const revocable = await t.http(pairing, "POST", "/api/auth/pairing-token", { token, json: {}, label: "to revoke", ignore: ["id", "expiresAt"] });
      await t.http("HTTP POST /api/auth/pairing-links/revoke", "POST", "/api/auth/pairing-links/revoke", { token, json: { id: revocable?.body?.id ?? "x" } });
      await t.http("HTTP POST /api/auth/browser-session", "POST", "/api/auth/browser-session", { json: { credential: "AAAAAAAAAAAA" }, label: "bad credential" });
      const cookiePair = await t.http(pairing, "POST", "/api/auth/pairing-token", { token, json: {}, label: "for cookie", ignore: ["id", "expiresAt"] });
      const browser = await t.http("HTTP POST /api/auth/browser-session", "POST", "/api/auth/browser-session", { json: { credential: cookiePair?.body?.credential ?? "x" }, ...volatile });
      const cookie = browser?.headers["set-cookie"]?.split(";")[0];
      if (cookie) await t.http(session, "GET", "/api/auth/session", { headers: { cookie }, label: "cookie", ignore: [...volatile.ignore, "sessionId"] });
      await t.http("HTTP POST /api/auth/websocket-ticket", "POST", "/api/auth/websocket-ticket", { token, ...volatile });
      await t.http("HTTP POST /api/auth/websocket-ticket", "POST", "/api/auth/websocket-ticket", { label: "anonymous" });
      await t.http("HTTP POST /api/auth/websocket-ticket/:use", "POST", "/api/auth/websocket-ticket/media", { token, ...volatile });
      await t.http("HTTP POST /api/auth/connect-devices/approve", "POST", "/api/auth/connect-devices/approve", { token, json: { pairingLinkId: "nope" } });
      await t.http("HTTP POST /api/auth/connect-devices/revoke", "POST", "/api/auth/connect-devices/revoke", { token, json: { proofKeyThumbprint: "nope" } });
      await t.http("HTTP POST /api/auth/clients/revoke", "POST", "/api/auth/clients/revoke", { token, json: { sessionId: "nope" } });
      // Ends every session but the harness's own, so it runs after the others above.
      await t.http("HTTP POST /api/auth/clients/revoke-others", "POST", "/api/auth/clients/revoke-others", { token });
    },
  },
  {
    name: "auth-access",
    async run(t) {
      const post = (url: string, options: object) => t.http(`HTTP POST ${url}`, "POST", url, { token: t.token, ignore: ["id", "expiresAt", "revokedCount"], ...options });
      const ids = { ignore: ["id", "sessionId", "createdAt", "expiresAt", "issuedAt", "lastConnectedAt", "ipAddress", "userAgent"] };
      const link = async (label: string) =>
        (await post("/api/auth/pairing-token", { json: { label, scopes: ["orchestration:read"] }, label }))?.body as { id: string; credential: string } | undefined;
      let session = "";
      await t.stream("subscribeAuthAccess", {}, {
        ...ids,
        during: async () => {
          const revoked = await link("to revoke");
          await post("/api/auth/pairing-links/revoke", { json: { id: revoked?.id ?? "x" } });
          await post("/api/auth/pairing-links/revoke", { json: { id: revoked?.id ?? "x" }, label: "again" });
          await t.http("HTTP POST /oauth/token", "POST", "/oauth/token", { label: "revoked code", form: exchangeForm(revoked?.credential ?? "x") });
          const used = await link("to use");
          const made = await t.http("HTTP POST /oauth/token", "POST", "/oauth/token", { label: "watched", form: exchangeForm(used?.credential ?? "x"), ignore: ["access_token", "expires_in"] });
          session = (made?.body as { access_token?: string })?.access_token ?? "";
          const state = (await t.http("HTTP GET /api/auth/session", "GET", "/api/auth/session", { token: session, label: "watched", ignore: ["sessionId", "expiresAt"] }))?.body as { sessionId?: string };
          await t.http("HTTP POST /api/auth/clients/revoke", "POST", "/api/auth/clients/revoke", { token: session, label: "no scope", json: { sessionId: state?.sessionId ?? "x" } });
          await t.http("HTTP POST /api/auth/pairing-links/revoke", "POST", "/api/auth/pairing-links/revoke", { token: session, label: "no scope", json: { id: "x" } });
          await t.http("HTTP POST /api/auth/clients/revoke-others", "POST", "/api/auth/clients/revoke-others", { token: session, label: "no scope" });
          await post("/api/auth/clients/revoke", { json: { sessionId: state?.sessionId ?? "x" }, label: "watched" });
          await t.http("HTTP GET /api/auth/session", "GET", "/api/auth/session", { token: session, label: "after revoke", ignore: ["sessionId", "expiresAt"] });
        },
      });
      const me = (await t.http("HTTP GET /api/auth/session", "GET", "/api/auth/session", { token: t.token, label: "own", ignore: ["sessionId", "expiresAt"] }))?.body as { sessionId?: string };
      await post("/api/auth/clients/revoke", { json: { sessionId: me?.sessionId ?? "x" }, label: "own session" });
      // A cookie from another site is refused even though the browser sends it.
      const cookie = await link("cookie");
      const browser = await t.http("HTTP POST /api/auth/browser-session", "POST", "/api/auth/browser-session", { json: { credential: cookie?.credential ?? "x" }, label: "cookie", ignore: ["expiresAt"] });
      const sent = browser?.headers["set-cookie"]?.split(";")[0] ?? "a=b";
      const state = { ignore: ["sessionId", "expiresAt"] };
      for (const [label, headers] of [
        ["cookie other origin", { cookie: sent, origin: "http://localhost:1" }],
        ["cookie own origin", { cookie: sent, origin: t.server.origin }],
        ["cookie desktop origin", { cookie: sent, origin: "t3code://app" }],
        ["cookie with dpop scheme", { cookie: sent, authorization: "DPoP abc" }],
        ["basic scheme", { authorization: "Basic abc" }],
      ] as const)
        await t.http("HTTP GET /api/auth/session", "GET", "/api/auth/session", { headers, label, ...state });
      await t.http("HTTP POST /api/auth/websocket-ticket", "POST", "/api/auth/websocket-ticket", { headers: { cookie: sent, origin: "http://localhost:1" }, label: "cookie other origin" });
    },
  },
  {
    name: "snapshots",
    async run(t) {
      const thread = await t.thread();
      const at = { token: t.token, shape: true };
      const base = `/api/orchestration/threads/${thread.id}`;
      await t.http("HTTP GET /api/orchestration/shell", "GET", "/api/orchestration/shell", { ...at, ignore: ["trackedFolders"] });
      await t.http("HTTP GET /api/orchestration/shell", "GET", "/api/orchestration/shell", { ...at, label: "old protocol", headers: { "x-t3-orchestration-protocol": "1" } });
      await t.http("HTTP GET /api/orchestration/threads/:threadId", "GET", base, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId", "GET", "/api/orchestration/threads/nope", { ...at, label: "missing" });
      await t.http("HTTP GET /api/orchestration/threads/:threadId/transcript", "GET", `${base}/transcript`, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId/bounded", "GET", `${base}/bounded?compactTurnItems=1&dedupeBodies=1&compactIds=1&deferWork=1`, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId/history", "GET", `${base}/history?cursor=nope`, at);
      await t.http("HTTP GET /api/projects", "GET", "/api/projects", { token: t.token, ignore: ["createdAt", "updatedAt", "snapshotSequence"], sort: true });
      await t.http("HTTP POST /api/projects/mutate", "POST", "/api/projects/mutate", { token: t.token, json: { type: "project.delete", commandId: "http-1", projectId: "nope" } });
    },
  },
  {
    // What leaves the machine (transcription, downloads) is compared by harness/speech/run.sh instead.
    name: "voice",
    async run(t) {
      const at = { token: t.token };
      const audio = { ...at, headers: { "content-type": "application/octet-stream" } };
      const get = (path: string, options: object = {}) => t.http(`HTTP GET /api/voice${path.split("?")[0]}`, "GET", `/api/voice${path}`, { ...at, ...options });
      const post = (route: string, path: string, options: object = {}) => t.http(`HTTP POST /api/voice${route}`, "POST", `/api/voice${path}`, { ...at, ...options });
      await get("/cloud/keys");
      await get("/cloud/keys", { token: "nope", label: "bad session" });
      await post("/cloud/:provider/key", "/cloud/openai/key", { json: { key: "sk-parity" } });
      await get("/cloud/keys", { label: "with one" });
      await post("/cloud/:provider/key", "/cloud/openai/key", { json: { key: "op://a/b" }, label: "address of a secret" });
      await post("/cloud/:provider/key", "/cloud/openai/key", { json: { key: null }, label: "forget" });
      await post("/cloud/:provider/key", "/cloud/nobody/key", { json: { key: "k" }, label: "unknown provider" });
      await post("/cloud/:provider/transcribe", "/cloud/openai/transcribe", { ...audio, body: new Uint8Array(3), label: "bad recording" });
      const options = new TextEncoder().encode(
        JSON.stringify({ speechLanguage: "en", speechTranslateToEnglish: false, speechCustomWords: [], speechRemoveFillerWords: true }),
      );
      const recording = Buffer.concat([Buffer.from(new Uint32Array([options.length]).buffer), options, Buffer.alloc(64)]);
      await post("/cloud/:provider/transcribe", "/cloud/openai/transcribe", { ...audio, body: recording, label: "no key" });
      await get("/models");
      await get("/models?benchmarks=1", { label: "benchmarks" });
      const model = "handy-computer/moonshine-tiny-gguf";
      for (const route of ["select", "cancel", "remove"]) await post(`/models/${route}`, `/models/${route}`, { json: { modelId: model } });
      await post("/models/select", "/models/select", { json: { modelId: "nope" }, label: "unknown" });
      await post("/models/link", "/models/link", { json: { path: t.path("nowhere") } });
      await post("/models/download", "/models/download", { json: { modelId: "nope" }, label: "unknown" });
      await post("/models/unload", "/models/unload");
      // These describe or use the local engine.
      await get("/status", { shape: true });
      await post("/models/prepare", "/models/prepare");
      await post("/transcribe", "/transcribe", { ...audio, body: recording });
      await post("/transcribe", "/transcribe", { ...audio, body: new Uint8Array(3), label: "bad recording" });
      await post("/acceleration", "/acceleration", { json: { acceleration: "cpu" }, shape: true });
      await post("/acceleration", "/acceleration", { json: { acceleration: "fast" }, label: "bad" });
      await post("/model-unload-timeout", "/model-unload-timeout", { json: { timeout: "never" }, shape: true });
      const draft = { text: "", selection: { start: 0, end: 0 } };
      const cleanup = { speechCustomWords: [], speechPostProcessingPrompt: { mode: "default", customInstructions: "" } };
      await post("/post-process", "/post-process", { json: { options: cleanup, transcript: "", draft }, label: "nothing said" });
      await t.http("HTTP GET /ws/voice", "GET", "/ws/voice", { token: "nope", label: "bad session" });
    },
  },
  {
    // Neither server has a T3 Connect tunnel here, so no share opens: these compare every refusal, with
    // sessions and invites signed by the server's own key. What an open share allows is proved by
    // pkg/guest's tests.
    name: "guest",
    async run(t) {
      const file = path.join(t.server.baseDir, "userdata/secrets/guest-share-signing-key.bin");
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, Buffer.alloc(32, 7), { mode: 0o600 });
      }
      const key = fs.readFileSync(file);
      await t.call("guestShare.create", { threadId: "nope" }, { label: "no tunnel" });
      const mac = (text: string) => createHmac("sha256", key).update(text).digest();
      const signed = (claims: object) => {
        const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
        return `${body}.${mac(body).toString("base64url")}`;
      };
      const share = "AAECAwQFBgcICQoLDA0ODw";
      // A server that cannot run a turn yet still answers these: the share is what is missing.
      const threadId = await t.thread().then((thread) => thread.id, () => "nope");
      const good = signed({ kind: "session", threadId, shareId: share });
      const sessions: Array<[string, string | undefined]> = [
        ["no cookie", undefined],
        ["not a token", "a.b"],
        ["tampered", `${good}A`],
        ["three parts", `${good}.x`],
        ["wrong kind", signed({ kind: "invite", threadId, shareId: share })],
        ["no such share", good],
        ["no such thread", signed({ kind: "session", threadId: "nope", shareId: share })],
      ];
      const routes = ["session", "stream", "item?item=x", "history?cursor=x", "command-output?item=x", "render?item=x", "attachment?id=x", "media?path=/etc/x.png"];
      for (const route of routes) {
        const [name, query] = route.split("?");
        const at = `/api/guest/${name}?share=${share}${query ? `&${query}` : ""}`;
        for (const [label, token] of sessions)
          await t.http(`HTTP GET /api/guest/${name}`, "GET", at, { label, headers: token ? { cookie: `t3_guest_${share}=${token}` } : {} });
        await t.http(`HTTP GET /api/guest/${name}`, "GET", `/api/guest/${name}?share=other${query ? `&${query}` : ""}`, { label: "another share's cookie", headers: { cookie: `t3_guest_${share}=${good}` } });
        await t.http(`HTTP GET /api/guest/${name}`, "GET", `/api/guest/${name}?share=${share}`, { label: "nothing asked for", headers: { cookie: `t3_guest_${share}=${good}` } });
      }
      const invite = `${share}.${mac(`guest-invite:${share}`).subarray(0, 16).toString("base64url")}`;
      for (const [label, json] of [
        ["empty", {}],
        ["not signed", { credential: "a.b", name: "Sam" }],
        ["no such share", { credential: invite, name: "Sam" }],
        ["a session", { credential: good, name: "Sam" }],
        ["name of two lines", { credential: invite, name: "Sam\nEve" }],
        ["name with an override", { credential: invite, name: "Sam\u202Eeve" }],
        ["name too long", { credential: invite, name: "x".repeat(41) }],
        ["body too large", { credential: invite, name: "x".repeat(70_000) }],
      ] as const)
        await t.http("HTTP POST /api/guest/redeem", "POST", "/api/guest/redeem", { label, json });
      const to = `/api/guest/messages?share=${share}`;
      const cookie = { cookie: `t3_guest_${share}=${good}` };
      await t.http("HTTP POST /api/guest/messages", "POST", "/api/guest/messages", { label: "no share", json: {} });
      await t.http("HTTP POST /api/guest/messages", "POST", to, { label: "no cookie", json: { shareId: share, text: "hi" } });
      await t.http("HTTP POST /api/guest/messages", "POST", to, { label: "no such share", headers: cookie, json: { shareId: share, text: "hi" } });
    },
  },
  {
    name: "mcpHttp",
    async run(t) {
      const base = t.server.origin;
      await t.http("HTTP POST /mcp", "POST", "/mcp", { json: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, label: "no token" });
      const redirect = "http://127.0.0.1:9/callback";
      const registered = await t.http("HTTP POST /oauth/mcp/register", "POST", "/oauth/mcp/register", { json: { client_name: "harness", redirect_uris: [redirect] } });
      const clientId = registered?.body?.client_id ?? "x";
      const verifier = "harness-pkce-verifier-0123456789abcdefghijklmn";
      const authorization = {
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirect,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state: "s1",
        resource: `${base}/mcp`,
      };
      await t.http("HTTP GET /oauth/mcp/authorize", "GET", `/oauth/mcp/authorize?${new URLSearchParams(authorization)}`, {});
      await t.http("HTTP POST /oauth/mcp/approval", "POST", "/oauth/mcp/approval", { token: t.token, json: authorization, ignore: ["csrfToken"] });
      const pairing = await t.http("HTTP POST /api/auth/pairing-token", "POST", "/api/auth/pairing-token", { token: t.token, json: { access: "full-access" }, label: "mcp", ignore: ["id", "expiresAt"] });
      const decision = await t.http("HTTP POST /oauth/mcp/decision", "POST", "/oauth/mcp/decision", {
        json: { authorization, decision: { _tag: "pairing-code", access: "full-access", code: pairing?.body?.credential ?? "x" } },
        ignore: ["redirectTo"],
      });
      const code = decision?.body?.redirectTo ? (new URL(decision.body.redirectTo).searchParams.get("code") ?? "x") : "x";
      const issued = await t.http("HTTP POST /oauth/mcp/token", "POST", "/oauth/mcp/token", {
        form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: `${base}/mcp` },
        ignore: ["expires_in"],
      });
      const token = issued?.body?.access_token ?? "x";
      let sessionId: string | undefined;
      let id = 0;
      const mcp = async (label: string, method: string, params: object, options: object = {}) => {
        const response = await t.http(`HTTP POST /mcp ${method}`, "POST", "/mcp", {
          token,
          label,
          json: { jsonrpc: "2.0", id: ++id, method, params },
          headers: {
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            ...(sessionId ? { "mcp-session-id": sessionId } : {}),
          },
          ...options,
        });
        sessionId ??= response?.headers["mcp-session-id"];
        return response;
      };
      await mcp("", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "harness", version: "1" } }, { ignore: ["version"] });
      // Tool names and input schemas are the contract agents see, so they compare exactly.
      const listed = await mcp("", "tools/list", {}, { sort: true });
      const names: string[] = listed?.body?.result?.tools?.map((tool: any) => tool.name) ?? [];
      for (const name of names.filter((n) => /(list|read|status|capabilities|search)/.test(n)).sort())
        await mcp(name, "tools/call", { name, arguments: {} }, { shape: true });
      await mcp("unknown tool", "tools/call", { name: "nope", arguments: {} });
      await mcp("", "resources/list", {}, { shape: true });
      await mcp("", "nope/method", {});
      await t.http("HTTP POST /oauth/mcp/revoke", "POST", "/oauth/mcp/revoke", { form: { token } });
      await mcp("after revoke", "tools/list", {});
    },
  },
];
