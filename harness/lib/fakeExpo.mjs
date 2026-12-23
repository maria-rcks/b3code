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
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

// With FAKE_EXPO_TLS=1 the preview host is an HTTPS server of its own, as Expo's are, with a
// WebSocket that echoes and a stream that does not end.
const port = Number(process.argv[2]);
const dir = process.argv[3];
const base = `http://127.0.0.1:${port}`;
let previewOrigin = base;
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
      previewApiUrl: `${previewOrigin}?token=preview-${id}`,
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
const preview = async (request, response) => {
  const url = new URL(request.url, previewOrigin);
  if (url.pathname.endsWith("/stream.mjpeg")) {
    calls.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "multipart/x-mixed-replace; boundary=frame" });
    response.write("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\nAAAA\r\n");
    return;
  }
  return local(request, response);
};

const echo = (request, socket, head) => {
  const protocol = request.headers["sec-websocket-protocol"];
  calls.push({ upgrade: request.url, authorization: request.headers.authorization, protocol });
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n${protocol ? `sec-websocket-protocol: ${protocol}\r\n` : ""}\r\n`);
  const frame = (opcode, data) => {
    const size = data.length < 126 ? Buffer.from([0x80 | opcode, data.length]) : data.length < 65536 ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127, 0, 0, 0, 0]), Buffer.from([data.length >>> 24, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255])]);
    socket.write(Buffer.concat([size, data]));
  };
  frame(1, Buffer.from(JSON.stringify({ path: request.url, authorization: request.headers.authorization, protocol })));
  let buffer = head;
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      let length = buffer[1] & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        at = 10;
      }
      if (buffer.length < at + 4 + length) return;
      const mask = buffer.subarray(at, at + 4);
      const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      const opcode = buffer[0] & 0x0f;
      buffer = buffer.subarray(at + 4 + length);
      if (opcode === 8 || (opcode === 1 && data.toString() === "bye")) return socket.end(Buffer.from([0x88, 2, 0x03, 0xe8]));
      frame(opcode, data);
    }
  });
  socket.on("error", () => {});
};

const listen = () => server.listen(port, "127.0.0.1", () => console.log("ready"));
if (!process.env.FAKE_EXPO_TLS) listen();
else {
  ssl("req", ...pair(at("preview.key"), at("preview.csr")), "-subj", "/CN=127.0.0.1");
  writeFileSync(at("preview.ext"), "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n");
  ssl("x509", "-req", "-in", at("preview.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-days", "30", "-extfile", at("preview.ext"), "-out", at("preview.pem"));
  const secure = https.createServer({ key: readFileSync(at("preview.key")), cert: readFileSync(at("preview.pem")) }, preview);
  secure.on("upgrade", echo);
  secure.listen(0, "127.0.0.1", () => {
    previewOrigin = `https://127.0.0.1:${secure.address().port}`;
    listen();
  });
}
