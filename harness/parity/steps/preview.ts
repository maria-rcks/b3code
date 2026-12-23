// Preview tabs, their events and discovered local servers.
import * as http from "node:http";
import * as net from "node:net";

import type { Side } from "../core.ts";
import { exchange, http as request } from "../../lib/rpc.ts";
import type { Group } from "./index.ts";

const volatile = { ignore: ["updatedAt", "createdAt", "serverEpoch", "tabId", "scannedAt"] };

/** A handshake that may be refused: the status, the headers that matter and the body. */
export const handshake = (origin: string, url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve) => {
    const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
    const req = http.request(new URL(url, origin), { headers: { ...upgrade, ...headers }, agent: false });
    const picked = (all: http.IncomingHttpHeaders) =>
      Object.fromEntries(["x-t3-tunnel-port-refused", "x-t3-tunnel-disabled", "sec-websocket-accept"].flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])));
    req.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: 101, headers: picked(response.headers), body: "" });
    });
    req.on("response", (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: picked(response.headers), body: body.startsWith("{") ? (JSON.parse(body).code ?? body) : body }));
    });
    req.on("error", (error) => resolve({ status: 0, headers: {}, body: error.message }));
    req.setTimeout(8_000, () => req.destroy(new Error("timeout")));
    req.end();
  });

export const mediaTicket = async (t: Side, token = t.token) =>
  (await request(t.server.origin, "POST", "/api/auth/websocket-ticket/media", { token })).body?.ticket ?? "none";

/** A session holding only `scopes`. */
export const scoped = async (t: Side, scopes: string[]) => {
  const pairing = await request(t.server.origin, "POST", "/api/auth/pairing-token", { token: t.token, json: { scopes } });
  return exchange(t.server.origin, pairing.body.credential);
};

/** Everything a tunnel carried back for `send`, and how it closed. */
const through = (t: Side, port: number, ticket: string, send: Buffer, during?: () => Promise<unknown>) =>
  new Promise<{ bytes: number; same: boolean; closed: boolean }>((resolve) => {
    const socket = new WebSocket(`${t.server.origin.replace("http", "ws")}/api/preview/tunnel?port=${port}&wsTicket=${ticket}`);
    socket.binaryType = "arraybuffer";
    const got: Buffer[] = [];
    let size = 0;
    let closed = false;
    const done = () => {
      clearTimeout(timer);
      const all = Buffer.concat(got);
      resolve({ bytes: all.length, same: all.equals(send), closed });
      socket.close();
    };
    const timer = setTimeout(done, 8_000);
    socket.onopen = () => {
      for (let at = 0; at < send.length; at += 100_000) socket.send(send.subarray(at, at + 100_000));
    };
    socket.onmessage = async (event) => {
      got.push(Buffer.from(event.data as ArrayBuffer));
      size += got.at(-1)!.length;
      if (size < send.length) return;
      if (!during) return done();
      await during();
    };
    socket.onclose = () => {
      closed = true;
      done();
    };
  });

export const previewGroups: Group[] = [
  {
    name: "previewTunnel",
    async run(t) {
      const name = "HTTP GET /api/preview/tunnel";
      const echo = net.createServer((socket) => socket.pipe(socket));
      await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
      const port = (echo.address() as net.AddressInfo).port;
      const dead = net.createServer();
      await new Promise<void>((resolve) => dead.listen(0, "127.0.0.1", resolve));
      const deadPort = (dead.address() as net.AddressInfo).port;
      dead.close();
      const check = async (label: string, url: string, headers: Record<string, string> = {}) => {
        const answer = await handshake(t.server.origin, url, headers);
        // Free ports differ between runs.
        t.check(name, label, true, { ...answer, body: answer.body.replace(/port \d+/i, "port <n>") });
      };
      const at = async (p: number | string, ticket?: string) => `/api/preview/tunnel?port=${p}&wsTicket=${ticket ?? (await mediaTicket(t))}`;

      t.check(name, "echo", true, await through(t, port, await mediaTicket(t), Buffer.from("hello tunnel")));
      t.check(name, "echo 3 MiB", true, await through(t, port, await mediaTicket(t), Buffer.alloc(3 * 1024 * 1024, 7)));
      await check("bearer", `/api/preview/tunnel?port=${port}`, { authorization: `Bearer ${t.token}` });
      await check("no port", await at(""));
      await check("bad port", await at(70000));
      await check("not an upgrade", await at(port), { upgrade: "h2c" });
      await check("anonymous", `/api/preview/tunnel?port=${port}`);
      await check("forged ticket", await at(port, "eyJ2IjoxfQ.AAAA"));
      const rpcTicket = (await request(t.server.origin, "POST", "/api/auth/websocket-ticket", { token: t.token })).body.ticket;
      await check("ticket for the rpc socket", await at(port, rpcTicket));
      await check("cookie from another site", `/api/preview/tunnel?port=${port}`, { cookie: `t3_session=${t.token}`, origin: "https://evil.example" });
      await check("without terminal:operate", await at(port, await mediaTicket(t, await scoped(t, ["orchestration:read"]))));
      await check("nothing listens", await at(deadPort));
      await check("the server itself", await at(t.server.port));
      // Revoking the session closes its tunnel.
      const other = await scoped(t, ["terminal:operate", "access:write"]);
      const session = (await request(t.server.origin, "GET", "/api/auth/session", { token: other })).body.sessionId;
      t.check(name, "revoked session", true, await through(t, port, await mediaTicket(t, other), Buffer.from("x"), () => request(t.server.origin, "POST", "/api/auth/clients/revoke", { token: t.token, json: { sessionId: session } })));
      // So does switching the tunnel off.
      t.check(name, "switched off", true, await through(t, port, await mediaTicket(t), Buffer.from("x"), () => t.call("server.updateSettings", { patch: { enablePreviewTunnel: false } }, { shape: true, label: "tunnel off" })));
      await check("while off", await at(port));
      await t.call("server.updateSettings", { patch: { enablePreviewTunnel: true } }, { shape: true, label: "tunnel on" });
      echo.close();
    },
  },
  {
    name: "previewSessions",
    async run(t) {
      const threadId = "harness-preview";
      let tabId = "";
      await t.stream("subscribePreviewEvents", {}, {
        ...volatile,
        until: (event) => event.type === "closed",
        during: async () => {
          const tab = await t.call("preview.open", { threadId, url: "localhost:4321/a b" }, { ...volatile, label: "events" });
          tabId = tab?.tabId ?? "x";
          await t.call("preview.reportStatus", { threadId, tabId, navStatus: { _tag: "LoadFailed", url: "http://localhost:4321/", title: "t", code: -102, description: "refused" }, canGoBack: true, canGoForward: false }, { label: "failed load" });
          await t.call("preview.resize", { threadId, tabId, viewport: { _tag: "freeform", width: 800, height: 600 } }, volatile);
          await t.call("preview.adjust", { threadId, tabId, colorScheme: "dark", hardReload: true }, volatile);
          await t.call("preview.list", { threadId }, volatile);
          await t.call("preview.close", { threadId, tabId });
        },
      });
      await t.call("preview.list", { threadId }, { ...volatile, label: "empty" });
      await t.call("preview.resize", { threadId, tabId: "nope", viewport: { _tag: "fill" } }, { label: "missing" });
      for (const url of ["", "file:///etc/passwd", "http://", "ws://x"])
        await t.call("preview.open", { threadId, url }, { ...volatile, label: `url ${url}`, ignore: [...volatile.ignore, "cause"] });
      await t.call("preview.close", { threadId: "nobody" }, { label: "nothing to close" });
    },
  },
  {
    name: "localServers",
    async run(t) {
      const page = http.createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<p>"));
      const api = http.createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
      const port = async (server: http.Server) => {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return (server.address() as { port: number }).port;
      };
      const ports = [await port(page), await port(api)];
      const configuredUrls = [...ports.map((p) => `http://localhost:${p}/`), "http://example.com/"];
      await t.stream("subscribeDiscoveredLocalServers", { configuredUrls }, { shape: true, until: (list) => list.servers.length === 1 });
      await t.call("preview.stopLocalServer", { pid: 1, port: ports[0] }, { label: "not ours" });
      page.close();
      api.close();
    },
  },
];
