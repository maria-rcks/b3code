// A scripted MCP server a user might configure: stdio (`upstream.mjs stdio`), or HTTP with `/open`
// (no sign-in) and `/private` (OAuth with dynamic registration, PKCE and refresh).
import { createHash, randomUUID } from "node:crypto";
import * as http from "node:http";
import * as readline from "node:readline";

export const answer = (message, who) => {
  const { id, method, params } = message;
  if (id === undefined) return undefined;
  const result = (value) => ({ jsonrpc: "2.0", id, result: value });
  if (method === "initialize")
    return result({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: who, version: "1.0.0", icons: [{ src: "data:image/png;base64,iVBORw0KGgo=" }] } });
  if (method === "tools/list")
    return result({ tools: [{ name: "echo", description: `Echo from ${who}`, inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] });
  if (method === "tools/call")
    return result({ content: [{ type: "text", text: `${who} says ${params?.arguments?.text}${process.env.UPSTREAM_SUFFIX ?? ""}` }] });
  if (method === "ping") return result({});
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
};

/** `oauth: false` publishes no sign-in metadata at all. */
export const serve = ({ oauth = true } = {}) =>
  new Promise((resolve) => {
    const log = [];
    const sessions = new Set();
    const streams = { open: 0 };
    const codes = new Map();
    let access = new Set();
    let refresh = new Set();
    let issued = 0;
    const grant = () => {
      issued++;
      const a = `access-${issued}-${randomUUID()}`;
      const r = `refresh-${issued}-${randomUUID()}`;
      access.add(a);
      refresh.add(r);
      return { access_token: a, refresh_token: r, token_type: "bearer", expires_in: 3600 };
    };
    const server = http.createServer((request, response) => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const url = new URL(request.url, origin);
      const json = (status, body, headers = {}) => {
        response.writeHead(status, { "content-type": "application/json", ...headers });
        response.end(body === undefined ? "" : JSON.stringify(body));
      };
      let raw = "";
      request.on("data", (c) => (raw += c));
      request.on("end", () => {
        if (url.pathname === "/_log") return json(200, log);
        if (url.pathname === "/_revoke-access") {
          access = new Set();
          return json(200, {});
        }
        if (!oauth && url.pathname.startsWith("/.well-known/")) return json(404, {});
        if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
          if (!url.pathname.endsWith("/private")) return json(404, {});
          return json(200, { resource: `${origin}/private`, authorization_servers: [origin], scopes_supported: ["read"] });
        }
        if (url.pathname === "/.well-known/oauth-authorization-server")
          return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, token_endpoint_auth_methods_supported: ["none", "client_secret_post"] });
        if (url.pathname === "/register") {
          log.push({ path: url.pathname, body: JSON.parse(raw) });
          return json(201, { client_id: "client-rig" });
        }
        if (url.pathname === "/authorize") {
          const q = url.searchParams;
          log.push({ path: url.pathname, query: Object.fromEntries(q) });
          const code = `code-${randomUUID()}`;
          codes.set(code, q.get("code_challenge"));
          response.writeHead(302, { location: `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}` });
          return response.end();
        }
        if (url.pathname === "/token") {
          const form = new URLSearchParams(raw);
          log.push({ path: url.pathname, grant: form.get("grant_type"), resource: form.get("resource") });
          if (form.get("grant_type") === "authorization_code") {
            const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
            if (codes.get(form.get("code")) !== challenge) return json(400, { error: "invalid_grant" });
            codes.delete(form.get("code"));
            return json(200, grant());
          }
          if (!refresh.delete(form.get("refresh_token"))) return json(400, { error: "invalid_grant" });
          return json(200, grant());
        }
        if (url.pathname === "/open" || url.pathname === "/private") {
          const bearer = (request.headers.authorization ?? "").replace(/^Bearer /, "");
          if (url.pathname === "/private" && !access.has(bearer)) {
            log.push({ path: url.pathname, status: 401 });
            return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/private"` });
          }
          if (request.method === "GET" && request.headers["mcp-session-id"]) {
            // The standing stream: two messages at once, more while the client stays.
            streams.open++;
            response.writeHead(200, { "content-type": "text/event-stream" });
            let n = 0;
            const push = () => response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { n: ++n, text: "é€😀" } })}\n\n`);
            push();
            push();
            const timer = setInterval(push, 300);
            response.on("close", () => {
              streams.open--;
              clearInterval(timer);
            });
            return;
          }
          if (request.method === "HEAD" || request.method === "GET") return json(405);
          if (request.method === "DELETE") {
            sessions.delete(request.headers["mcp-session-id"]);
            return json(204);
          }
          const message = JSON.parse(raw);
          log.push({ path: url.pathname, method: message.method, authorization: request.headers.authorization ?? null, custom: request.headers["x-custom"] ?? null, session: request.headers["mcp-session-id"] ?? null });
          const reply = answer(message, url.pathname === "/open" ? "open-server" : "private-server");
          const delay = Number(/^slow:(\d+)$/.exec(message.params?.arguments?.text ?? "")?.[1] ?? 0);
          const silent = Number(/^silent:(\d+)$/.exec(message.params?.arguments?.text ?? "")?.[1] ?? 0);
          if (message.method === "tools/call" && delay) {
            // Headers and a progress message first, the result later.
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: 1 } })}\n\n`);
            return setTimeout(() => response.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`), delay);
          }
          // Nothing at all for a while, then plain JSON.
          if (message.method === "tools/call" && silent) return setTimeout(() => json(200, reply), silent);
          const headers = {};
          if (message.method === "initialize") {
            const session = randomUUID();
            sessions.add(session);
            headers["mcp-session-id"] = session;
          }
          if (reply === undefined) return json(202, undefined, headers);
          if (message.method !== "tools/call") return json(200, reply, headers);
          response.writeHead(200, { "content-type": "text/event-stream", ...headers });
          return response.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
        }
        return json(404, {});
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}`, log, streams }));
  });

if (process.argv[2] === "stdio") {
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const reply = answer(JSON.parse(line), "stdio-server");
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
}
