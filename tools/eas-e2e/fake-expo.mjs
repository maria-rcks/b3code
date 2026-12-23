// Plays Expo for a T3 Code server, TypeScript or Blood, without changing either: an HTTPS proxy that
// answers `api.expo.dev` itself, plus the preview host and agent-device daemon of every session, on
// one loopback port. Nothing leaves the machine; other hosts are refused.
//
//   node fake-expo.mjs <port> <dir>      writes <dir>/ca.pem, then prints "ready"
//
// Start a server under test with
//   NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:<port> NO_PROXY=127.0.0.1,localhost
//   NODE_EXTRA_CA_CERTS=<dir>/ca.pem EXPO_TOKEN=fake-token
// (Blood ignores NODE_USE_ENV_PROXY.)
//
// GET  /__calls            what was asked, as JSON lines; clears it
// POST /__set {...}        startPolls: reads before a session is ready; createStatus, stopStatus,
//                          listStatus: HTTP status of those answers; refuseCreate: true
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

const port = Number(process.argv[2]);
const dir = process.argv[3];
const base = `http://127.0.0.1:${port}`;
mkdirSync(dir, { recursive: true });
const at = (name) => path.join(dir, name);
const ssl = (...args) => execFileSync("openssl", args, { stdio: "ignore" });
const pair = (key, cert) => ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert];
ssl("req", "-x509", ...pair(at("ca.key"), at("ca.pem")), "-days", "30", "-subj", "/CN=fake expo ca", "-addext", "keyUsage=critical,keyCertSign");
ssl("req", ...pair(at("api.key"), at("api.csr")), "-subj", "/CN=api.expo.dev");
writeFileSync(at("api.ext"), "subjectAltName=DNS:api.expo.dev\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n");
ssl("x509", "-req", "-in", at("api.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-days", "30", "-extfile", at("api.ext"), "-out", at("api.pem"));

const settings = { startPolls: 1, createStatus: 200, stopStatus: 200, listStatus: 200, refuseCreate: false };
let calls = [];
const sessions = [];
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const body = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
};
const json = (response, status, value) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};

const operations = {
  T3ExpoViewer: () => ({
    meActor: {
      __typename: "User",
      username: "fake-user",
      accounts: [{ name: "fake", appsPaginated: { edges: [{ node: { id: "app-1", fullName: "@fake/one" } }] } }],
    },
  }),
  T3CreateEasSimulatorSession: ({ input }) => {
    const id = `session-${sessions.length + 1}`;
    sessions.push({ id, name: input.name, platform: input.platform, status: "NEW", reads: 0 });
    return { deviceRunSession: { createDeviceRunSession: { id } } };
  },
  T3EasSimulatorSession: ({ id }) => {
    const session = sessions.find((entry) => entry.id === id);
    if (session.status !== "STOPPED" && ++session.reads > settings.startPolls) session.status = "IN_PROGRESS";
    const remoteConfig = session.status !== "IN_PROGRESS" ? null : {
      __typename: "AgentDeviceRunSessionRemoteConfig",
      agentDeviceRemoteSessionUrl: `${base}/agent`,
      agentDeviceRemoteSessionToken: `agent-${id}`,
      webPreviewToken: `preview-${id}`,
      previewApiUrl: `${base}?token=preview-${id}`,
    };
    return { deviceRunSessions: { byId: { id, status: session.status, remoteConfig } } };
  },
  T3ActiveEasSimulatorSessions: () => ({
    app: { byId: { deviceRunSessionsPaginated: { edges: sessions.filter((entry) => entry.status !== "STOPPED").map(({ id, status, name }) => ({ node: { id, status, name } })) } } },
  }),
  T3StopEasSimulatorSession: ({ id }) => {
    const session = sessions.find((entry) => entry.id === id);
    if (session) session.status = "STOPPED";
    return { deviceRunSession: { ensureDeviceRunSessionStopped: { id, status: "STOPPED" } } };
  },
};

const graphql = async (request, response) => {
  const asked = JSON.parse(await body(request));
  const name = asked.operationName;
  calls.push({ operation: name, query: asked.query, variables: asked.variables, authorization: request.headers.authorization, session: request.headers["expo-session"] });
  const status = { T3CreateEasSimulatorSession: settings.createStatus, T3StopEasSimulatorSession: settings.stopStatus, T3ActiveEasSimulatorSessions: settings.listStatus }[name] ?? 200;
  if (status !== 200) return response.writeHead(status, { "content-type": "text/plain" }).end("bad gateway");
  if (name === "T3CreateEasSimulatorSession" && settings.refuseCreate)
    return json(response, 200, { errors: [{ message: "Device run sessions are not enabled for this account.", extensions: { errorType: "USER" } }], data: null });
  json(response, 200, { data: operations[name](asked.variables ?? {}) });
};

const local = async (request, response) => {
  const url = new URL(request.url, base);
  if (url.pathname === "/__calls") {
    response.end(calls.map((call) => JSON.stringify(call)).join("\n"));
    calls = [];
    return;
  }
  if (url.pathname === "/__set") {
    Object.assign(settings, JSON.parse(await body(request)));
    return json(response, 200, settings);
  }
  const sent = await body(request);
  calls.push({ method: request.method, url: request.url, authorization: request.headers.authorization, ...(sent ? { body: JSON.parse(sent) } : {}) });
  if (url.pathname === "/agent/rpc") return json(response, 200, { jsonrpc: "2.0", id: JSON.parse(sent).id, result: { ok: true } });
  if (url.pathname.endsWith("/api/screenshot")) return response.writeHead(200, { "content-type": "image/png" }).end(png);
  if (url.pathname === "/vendor/serve-emu/api") return json(response, 200, { serial: "emulator-5554" });
  if (url.pathname === "/api") return json(response, 200, { device: "UDID-1" });
  json(response, 404, { error: "not found" });
};

const expo = https.createServer({ key: readFileSync(at("api.key")), cert: readFileSync(at("api.pem")) }, graphql);
const server = http.createServer(local);
server.on("connect", (request, socket, head) => {
  if (request.url !== "api.expo.dev:443") return socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  socket.on("error", () => {});
  socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  if (head.length > 0) socket.unshift(head);
  expo.emit("connection", socket);
});
server.listen(port, "127.0.0.1", () => console.log("ready"));
