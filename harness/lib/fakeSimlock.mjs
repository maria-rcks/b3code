// A pretend Simlock pool for checks of either server: the gateway's HTTP API, and the agent-device CLI
// both servers run against it.
//
//   node fakeSimlock.mjs gateway <port> <log>    serves it; every request becomes a line in <log>
//   node fakeSimlock.mjs install <baseDir> <v>   puts the CLI where a server with that base dir looks
//                                                for agent-device <v> (device/deviceToolVersions.json),
//                                                so neither server runs npm
//
// Any token but `agent-token` is refused, and `admin-token` belongs to an admin. Leases are real to the
// gateway: a renewal of one that ended answers 404. `POST /fake/end` ends them all, as Simlock may.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const [mode, ...rest] = process.argv.slice(2);

const catalog = {
  platforms: [
    { platform: "ios", modelRuntimes: { "iPhone 17 Pro": ["26.4", "27.0"], "Apple TV 4K": ["27.0"] }, modelClasses: { "iPhone 17 Pro": "phone", "Apple TV 4K": "tv" } },
    { platform: "android", modelRuntimes: { "Pixel 9": ["36"] }, modelWorkers: { "Pixel 9": ["worker-a"] } },
  ],
};
const status = {
  workers: [{ id: "worker-a", connection: "connected", drained: false }],
  devices: [{ spec: { platform: "ios", model: "iPhone 15", osVersion: "18.6" }, state: "ready", physical: true, class: "phone", workerId: "worker-a" }],
};

function gateway(port, log) {
  const leases = new Set();
  let made = 0;
  http
    .createServer(async (req, res) => {
      const url = new URL(req.url, "http://x");
      let body = "";
      for await (const chunk of req) body += chunk;
      const token = req.headers.authorization ?? "";
      fs.appendFileSync(log, `${req.method} ${url.pathname} ${token} ${body}\n`);
      const answer = (code, value) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (url.pathname === "/fake/end") return leases.clear(), answer(200, {});
      const role = token === "Bearer agent-token" ? "agent" : token === "Bearer admin-token" ? "admin" : null;
      if (!role) return answer(401, { error: { code: "UNAUTHENTICATED", message: "Unknown bearer token" } });
      if (url.pathname === "/v1/identity") return answer(200, { name: "fake laptop", role });
      if (url.pathname === "/v1/catalog") return answer(200, catalog);
      if (url.pathname === "/v1/status") return answer(200, status);
      if (url.pathname === "/v1/agent-device/fake-open") {
        const leaseId = `lease-${++made}`;
        leases.add(leaseId);
        return answer(200, { leaseId });
      }
      const [, id, route] = /^\/v1\/leases\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname) ?? [];
      if (!leases.has(decodeURIComponent(id ?? ""))) return answer(404, {});
      if (req.method === "DELETE") return leases.delete(decodeURIComponent(id)), answer(202, {});
      if (route === "renew") return answer(200, {});
      if (route === "stream") return res.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from([0, 0, 0, 1]));
      answer(404, {});
    })
    .listen(Number(port), "127.0.0.1", () => console.log("ready"));
}

function install(baseDir, version) {
  const dir = path.join(baseDir, "tools", "agent-device", version);
  const bin = path.join(dir, "node_modules", "agent-device", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(fileURLToPath(import.meta.url), path.join(bin, "agent-device.mjs"));
  fs.writeFileSync(path.join(dir, ".install-complete"), `${version}\n`);
}

async function agentDevice(args) {
  const option = (name) => args[args.indexOf(name) + 1];
  const config = JSON.parse(fs.readFileSync(option("--config"), "utf8"));
  const record = path.join(config.stateDir, "remote-connections", `${option("--session")}.json`);
  const ask = (method, url) => fetch(url, { method, headers: { authorization: `Bearer ${config.daemonAuthToken}` } });
  if (args[0] === "open") {
    const { leaseId } = await (await ask("POST", `${config.daemonBaseUrl}/fake-open`)).json();
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, JSON.stringify({ leaseId }));
  }
  if (args[0] === "close") {
    if (!fs.existsSync(record)) throw new Error("No such session.");
    const { leaseId } = JSON.parse(fs.readFileSync(record, "utf8"));
    await ask("DELETE", `${new URL(config.daemonBaseUrl).origin}/v1/leases/${leaseId}`);
  }
  // A 1x1 PNG.
  if (args[0] === "screenshot") fs.writeFileSync(args[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  console.log("{}");
}

if (mode === "gateway") gateway(...rest);
else if (mode === "install") install(...rest);
else
  await agentDevice(process.argv.slice(2)).catch((error) => {
    console.log(JSON.stringify({ error: { message: error.message } }));
    process.exitCode = 1;
  });
