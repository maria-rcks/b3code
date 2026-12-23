// Stand-ins for every device tool, answering as the fakes in apps/server/src/device/*.test.ts do:
// adb, emulator, ffmpeg, npm, expo-device-hub and agent-device. No simulator, emulator or account.
// Installed by `install()` (fixtures.ts) as `FAKE = { dir, mode }` wrappers around this file.
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

const dir = process.env.FAKE_DEVICE_DIR ?? FAKE_DIR;
const mode = FAKE_MODE;
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(path.join(dir, "calls.log"), `${line}\n`);
const booted = () => fs.existsSync(path.join(dir, "booted"));
const setBooted = (on) => (on ? fs.writeFileSync(path.join(dir, "booted"), "1") : fs.rmSync(path.join(dir, "booted"), { force: true }));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const say = (text) => process.stdout.write(`${text}\n`);

function adb() {
  log(`adb ${args.join(" ")}`);
  if (args[0] === "devices") return say(`List of devices attached\n${booted() ? "emulator-5554\tdevice" : ""}`);
  if (args[0] === "version") return say("Android Debug Bridge version 1.0.41");
  const rest = args.slice(2).join(" ");
  if (rest === "shell getprop sys.boot_completed") return say(booted() ? "1" : "");
  if (rest === "shell getprop") return say("[ro.kernel.qemu]: [1]\n[ro.build.version.release]: [15]");
  if (rest === "emu avd name") return say("Pixel_9\nOK");
  if (rest === "shell cmd uimode night") return say("Night mode: no");
  if (rest === "shell settings get system font_scale") return say("1.0");
  if (rest === "shell settings get global animator_duration_scale") return say("1.0");
  if (rest === "shell settings get global wifi_on") return say("1");
  if (rest === "shell dumpsys window") return say("  mCurrentFocus=Window{1a2b u0 com.example.app/com.example.app.MainActivity}");
  if (rest === "shell wm size") return say("Physical size: 1080x2400");
  if (rest.startsWith("shell pm grant") && rest.endsWith("READ_EXTERNAL_STORAGE")) process.exit(1);
  if (rest === "shell am force-stop com.example.broken") {
    process.stderr.write("Error: broken\n");
    process.exit(3);
  }
}

function emulator() {
  log(`emulator ${args.join(" ")}`);
  if (args[0] === "-list-avds") return say("Pixel_9\nTablet");
  if (args[0]?.startsWith("-help-camera")) return say("Use emulated or none.");
}

function hub() {
  const port = Number(args[args.indexOf("--port") + 1]);
  const token = args.includes("--require-token") ? "hub-token.v1" : undefined;
  log(`hub ${args.filter((_, i) => args[i - 1] !== "--port").join(" ")}`);
  const devices = () => ({
    simulators: [{ id: "SIM-1", name: "iPhone 16", version: "iOS 18.0", platform: "ios", booted: false, physical: false }],
    emulators: booted() ? [{ id: "emulator-5554", name: "Pixel_9", version: "Android 15", platform: "android", booted: true, physical: false }] : [],
    errors: [],
  });
  const seen = (req) => Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length", "accept-encoding", "b3", "traceparent", "transfer-encoding"].includes(k)).sort());
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://hub");
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = (code, value) => res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(JSON.stringify(value)) }).end(JSON.stringify(value));
    if (url.pathname === "/readyz") return res.end("ok");
    if (req.headers.authorization !== `Bearer ${token}`) return json(401, { error: "unauthorized" });
    log(`hub ${req.method} ${url.pathname}${url.search}${body ? ` ${body}` : ""}`);
    if (url.pathname === "/api/devices") return json(200, devices());
    if (url.pathname === "/api/devices/boot") return setBooted(true), json(200, { ok: true, serial: "emulator-5554" });
    if (url.pathname === "/api/devices/shutdown") return setBooted(false), json(200, { ok: true });
    if (url.pathname === "/vendor/serve-emu/health") return json(200, { ok: true, status: "streaming" });
    if (url.pathname.endsWith("/api/screenshot")) return res.writeHead(200, { "content-type": "image/png", "content-length": PNG.length }).end(PNG);
    if (url.pathname === "/vendor/serve-emu/api") return json(200, { headers: seen(req), search: url.search });
    if (url.pathname === "/vendor/serve-emu/api/stream-mode" || url.pathname.endsWith("/webrtc/offer")) return json(201, { method: req.method, headers: seen(req), body });
    if (url.pathname === "/vendor/serve-sim/api") {
      res.writeHead(418, { "content-type": "text/html", "set-cookie": "a=b", "clear-site-data": '"*"', "cache-control": "max-age=60", "x-hub": "kept" });
      return res.end("<p>chunked</p>");
    }
    if (url.pathname.endsWith("/stream.mjpeg")) {
      res.writeHead(200, { "content-type": "multipart/x-mixed-replace; boundary=frame" });
      res.write("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\nAAAA\r\n");
      return void setTimeout(() => res.write("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 3\r\n\r\nBBB\r\n"), 400);
    }
    res.writeHead(404, { "content-type": "text/plain", "content-length": 7 }).end("missing");
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.authorization !== `Bearer ${token}`) return socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    log(`hub upgrade ${req.url}`);
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    const frame = (opcode, data) => {
      const head = data.length < 126 ? Buffer.from([0x80 | opcode, data.length]) : Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 255]);
      socket.write(Buffer.concat([head, data]));
    };
    const headers = seen(req);
    for (const name of ["sec-websocket-key", "sec-websocket-extensions", "upgrade"]) delete headers[name];
    frame(1, Buffer.from(JSON.stringify({ url: req.url, headers })));
    let buffer = head;
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let length = buffer[1] & 0x7f;
        let at = 2;
        if (length === 126) ((length = buffer.readUInt16BE(2)), (at = 4));
        if (length === 127) ((length = Number(buffer.readBigUInt64BE(2))), (at = 10));
        if (buffer.length < at + 4 + length) return;
        const mask = buffer.subarray(at, at + 4);
        const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length)).map((b, i) => b ^ mask[i % 4]);
        const opcode = buffer[0] & 0x0f;
        buffer = buffer.subarray(at + 4 + length);
        if (opcode === 8) return socket.end(Buffer.from([0x88, 0]));
        if (opcode === 1 && data.toString() === "bye") return socket.end(Buffer.from([0x88, 2, 0x03, 0xe8]));
        frame(opcode, data);
      }
    });
    socket.on("error", () => {});
  });
  server.listen(port, "127.0.0.1", () => console.log(`  Local:   http://localhost:${port}/${token ? `?token=${token}` : ""}`));
  // The server that started it may be killed without a chance to stop it.
  setTimeout(() => process.exit(0), 600_000).unref();
}

async function agent() {
  const [command, action] = args;
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (command === "serve") {
    const state = process.env.AGENT_DEVICE_STATE_DIR;
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (req.url === "/rpc") {
        const { params } = JSON.parse(body);
        log(`agent rpc ${params.command} ${req.headers.authorization}`);
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", result: { ok: true } }));
      }
      res.end("ok");
    });
    server.listen(0, "127.0.0.1", () =>
      fs.writeFileSync(path.join(state, "daemon.json"), JSON.stringify({ pid: process.pid, httpPort: server.address().port, token: "daemon-token", version: "0.21.41" })),
    );
    setTimeout(() => process.exit(0), 600_000).unref();
  } else if (command === "devices") {
    log("agent devices");
    const file = path.join(process.env.AGENT_DEVICE_STATE_DIR, "daemon.json");
    spawn(process.execPath, [process.argv[1], "serve"], { detached: true, stdio: "ignore" }).unref();
    while (!fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 20));
  } else if (command === "daemon" && action === "stop") {
    log("agent daemon stop");
    const file = path.join(args[args.indexOf("--state-dir") + 1], "daemon.json");
    if (fs.existsSync(file)) {
      const { pid } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (alive(pid)) process.kill(pid);
      while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 20));
      fs.rmSync(file, { force: true });
    }
  } else log(`agent ${command}`);
}

if (mode === "adb") adb();
if (mode === "emulator") emulator();
if (mode === "ffmpeg") say(" V..... libx264              libx264 H.264");
if (mode === "npm") {
  if (args[0] === "--version") say("10.0.0");
  else {
    log(`npm install ${args.at(-1)}`);
    // On the SSH host the tools are not installed yet: publish the stand-ins as npm would.
    const prefix = args[args.indexOf("--prefix") + 1];
    const [name, entry] = args.at(-1).startsWith("expo-device-hub@") ? ["expo-device-hub", "dist/server/cli.mjs"] : ["agent-device", "bin/agent-device.mjs"];
    const to = path.join(prefix, "node_modules", name, entry);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dir, `${name}.mjs`), to);
  }
}
if (mode === "hub") hub();
if (mode === "agent") await agent();
