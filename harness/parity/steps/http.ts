// The HTTP routes: discovery, sign-in, sessions, snapshots, guests and MCP.
import { createHash } from "node:crypto";

import { PROTOCOL } from "../../lib/rpc.ts";
import type { Group } from "./index.ts";

const volatile = { ignore: ["expiresAt", "expires_in", "issuedAt", "lastConnectedAt", "serverVersion"] };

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
    name: "snapshots",
    async run(t) {
      const thread = await t.thread();
      const at = { token: t.token, shape: true };
      const base = `/api/orchestration/threads/${thread.id}`;
      await t.http("HTTP GET /api/orchestration/shell", "GET", "/api/orchestration/shell", at);
      await t.http("HTTP GET /api/orchestration/shell", "GET", "/api/orchestration/shell", { ...at, label: "old protocol", headers: { "x-t3-orchestration-protocol": "1" } });
      await t.http("HTTP GET /api/orchestration/threads/:threadId", "GET", base, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId", "GET", "/api/orchestration/threads/nope", { ...at, label: "missing" });
      await t.http("HTTP GET /api/orchestration/threads/:threadId/transcript", "GET", `${base}/transcript`, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId/bounded", "GET", `${base}/bounded?compactTurnItems=1&dedupeBodies=1&compactIds=1&deferWork=1`, at);
      await t.http("HTTP GET /api/orchestration/threads/:threadId/history", "GET", `${base}/history?cursor=nope`, at);
      await t.http("HTTP GET /api/projects", "GET", "/api/projects", { token: t.token, ignore: ["createdAt", "updatedAt", "snapshotSequence"], sort: true });
      await t.http("HTTP POST /api/projects/mutate", "POST", "/api/projects/mutate", { token: t.token, json: { type: "project.delete", commandId: "http-1", projectId: "nope" } });
      await t.http("HTTP GET /api/voice/cloud/keys", "GET", "/api/voice/cloud/keys", { token: t.token });
      await t.http("HTTP POST /api/voice/cloud/:provider/key", "POST", "/api/voice/cloud/openai/key", { token: t.token, json: { key: null } });
    },
  },
  {
    name: "guest",
    async run(t) {
      for (const [method, url] of [
        ["POST", "/api/guest/redeem"],
        ["POST", "/api/guest/messages"],
        ["GET", "/api/guest/stream"],
        ["GET", "/api/guest/session"],
        ["GET", "/api/guest/history"],
      ] as const)
        await t.http(`HTTP ${method} ${url}`, method, url, method === "POST" ? { json: {} } : {});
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
