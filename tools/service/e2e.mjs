// node e2e.mjs <port> <t3-blood> <next version> <the one after>: the background service for real, away from this
// machine's own. Starts a second `systemd --user` with its own home and runtime folder, serves the given builds
// (the same server with core.SERVER_VERSION counted up) as releases, and walks through install, status, up, update, a remote update, a rollback and uninstall.
// With T3_TS=<t3code checkout> the TypeScript CLI also reads what t3-blood installed. Linux with systemd only.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";

const [portText, binary, ...newer] = process.argv.slice(2);
const port = Number(portText), releasePort = port + 1;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-service-e2e-"));
const home = path.join(root, "home"), run = path.join(root, "run"), bin = path.join(root, "bin"), base = path.join(home, ".t3");
for (const d of [home, bin, path.join(base)]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(run, { mode: 0o700 });
const env = { HOME: home, XDG_RUNTIME_DIR: run, DBUS_SESSION_BUS_ADDRESS: `unix:path=${run}/bus`, PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/bash", LANG: "C.UTF-8",
  T3CODE_INSTALL_BIN_DIR: bin, T3CODE_RELEASE_BASE_URL: `http://127.0.0.1:${releasePort}` };
process.on("SIGTERM", () => { execFileSync("systemctl", ["--user", "stop", `t3-service-e2e-${process.pid}.scope`]); process.exit(1); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`); };
const clean = (text) => text.replaceAll(root, "ROOT");
const call = (program, args) => new Promise((done) => {
  const c = spawn(program, args, { env, cwd: home, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
  let out = "";
  for (const s of [c.stdout, c.stderr]) s.on("data", (d) => (out += d));
  c.on("close", (code) => done({ code, out: clean(out) }));
});
const show = (title, r) => console.log(`$ ${title}  [exit ${r.code}]\n${r.out.trimEnd().split("\n").map((l) => `    ${l}`).join("\n")}`);
const systemctl = async (...args) => (await call("systemctl", ["--user", ...args])).out.trim();

// ---- releases
const releases = path.join(root, "releases");
const own = /t3 v(\S+)/.exec(execFileSync(binary, ["--version"], { encoding: "utf8" }))[1];
const next = (n) => own.replace(/\d+$/, (d) => String(Number(d) + n));
const publish = (version, write) => {
  const key = `linux-${process.arch}`, name = `t3-${version}-${key}`, dir = path.join(releases, `v${version}`);
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  write(path.join(dir, name, "t3"));
  fs.chmodSync(path.join(dir, name, "t3"), 0o755);
  execFileSync("tar", ["-czf", `${name}.tar.gz`, name], { cwd: dir });
  fs.writeFileSync(path.join(dir, "SHA256SUMS"), `${createHash("sha256").update(fs.readFileSync(path.join(dir, `${name}.tar.gz`))).digest("hex")}  ${name}.tar.gz\n`);
};
for (const [i, file] of [binary, ...newer].entries()) publish(next(i), (to) => fs.copyFileSync(file, to));
// Says it is ready and then cannot serve.
publish(next(3), (to) => fs.writeFileSync(to, `#!/bin/sh\ncase "$1" in\n--version) echo "t3 v${next(3)}" ;;\n__service-preflight) echo '{"status":"ready","version":"${next(3)}","launcherProtocol":4}' ;;\n*) echo "broken candidate ran: $1"; sqlite=1; exit 3 ;;\nesac\n`));
let cutOnce = true, ranges = 0;
const web = http.createServer((q, s) => {
  const file = path.join(releases, decodeURIComponent(new URL(q.url, "http://x").pathname));
  if (!fs.existsSync(file)) { s.statusCode = 404; return s.end(); }
  const all = fs.readFileSync(file), from = Number(/bytes=(\d+)-/.exec(q.headers.range ?? "")?.[1] ?? 0);
  if (from > 0) { ranges++; s.writeHead(206, { "content-range": `bytes ${from}-${all.length - 1}/${all.length}`, "content-length": all.length - from }); return s.end(all.subarray(from)); }
  s.writeHead(200, { "content-length": all.length });
  // The first big download is cut in the middle, so it has to go on from there.
  if (cutOnce && file.endsWith(".gz")) { cutOnce = false; s.write(all.subarray(0, all.length >> 1)); return setTimeout(() => s.destroy(), 300); }
  s.end(all);
}).listen(releasePort, "127.0.0.1");

// ---- a user manager of our own
const manager = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "-p", "Delegate=yes", `--unit=t3-service-e2e-${process.pid}`, "env", "-i", ...Object.entries(env).filter(([k]) => k !== "T3CODE_RELEASE_BASE_URL" && k !== "T3CODE_INSTALL_BIN_DIR").map(([k, v]) => `${k}=${v}`), "/usr/lib/systemd/systemd", "--user"], { stdio: ["ignore", "ignore", "ignore"] });
for (let i = 0; i < 100 && !/running|degraded/.test(await systemctl("is-system-running")); i++) await sleep(100);
console.log("private user manager:", await systemctl("is-system-running"), "| units in", clean((await systemctl("show", "-p", "UnitPath", "--value")).split(" ").find((d) => d.endsWith("/systemd/user")) ?? "?"));

const runtimeState = () => { try { return JSON.parse(fs.readFileSync(path.join(base, "userdata/server-runtime.json"), "utf8")); } catch { return undefined; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const serving = async (version, not) => { for (let i = 0; i < 300; i++) { const s = runtimeState(); if (s && s.pid !== not && s.serverVersion === version && alive(s.pid)) { try { if ((await fetch(`${s.origin}/.well-known/t3/environment`)).ok) return s; } catch {} } await sleep(100); } return undefined; };
const t3 = path.join(bin, "t3");
const log = () => clean(fs.readFileSync(path.join(base, "userdata/logs/boot-service.log"), "utf8"));

try {
  // The server under the manager takes its releases from here too, not from GitHub.
  const mine = `# mine\nT3CODE_PORT=${port}\nT3CODE_RELEASE_BASE_URL=http://127.0.0.1:${releasePort}\n`;
  fs.writeFileSync(path.join(base, "service.env"), mine);
  let r = await call(binary, ["service", "install"]);
  show("service install", r);
  check("installs and starts", r.code === 0 && /^Service installed · t3@/m.test(r.out));
  check("a cut download went on from where it was", ranges === 1, `range requests: ${ranges}`);
  let s = await serving(own);
  check("the server runs under the launcher", s?.serviceManaged === true && await systemctl("is-active", "t3code.service") === "active" && await systemctl("is-enabled", "t3code.service") === "enabled", `pid ${s?.pid} ${s?.origin}`);
  check("new installs stay off the network, and the file keeps its lines", fs.readFileSync(path.join(base, "service.env"), "utf8") === `${mine}T3CODE_LAN=false\n`);
  const runtime = path.join(base, "runtime/versions", own, "t3");
  r = await call(runtime, ["install"]);
  show("install", r);
  check("t3 is a launcher script", fs.readFileSync(t3, "utf8") === `#!/bin/sh\nexec '${runtime}' "$@"\n`);
  show("service status", await call(t3, ["service", "status"]));
  r = await call(t3, ["service", "install"]);
  check("installing again changes nothing", /already installed with/.test(r.out) && runtimeState().pid === s.pid, r.out.trim());
  if (process.env.T3_TS) {
    const ts = (...args) => call(process.execPath, [path.join(process.env.T3_TS, "apps/server/src/bin.ts"), ...args]);
    r = await ts("service", "status"); show("(TypeScript) service status", r);
    check("the TypeScript CLI finds the unit current", r.code === 0 && r.out.includes(`Status: installed · t3@${own}`));
  }
  r = await call(t3, ["up", "--lan"]); show("up --lan", r);
  s = await serving(own, s.pid);
  check("up --lan restarts it on the network", s?.host === "0.0.0.0" && r.code === 0);
  r = await call(t3, ["up", "--no-lan"]);
  s = await serving(own, s.pid);
  check("up --no-lan takes it off", s !== undefined && s.host !== "0.0.0.0" && r.code === 0, `host ${s?.host}`);
  r = await call(t3, ["service", "restart"]);
  const before = s.pid; s = await serving(own, before);
  check("service restart", s !== undefined && /^Restarted the T3 Code service on t3@/.test(r.out), r.out.trim());

  // ---- Settings' Reclaim: a database from an old server that only grows.
  {
    const { DatabaseSync } = await import("node:sqlite");
    const { connect } = await import("./rpc.mjs");
    const file = path.join(base, "userdata/statev2.sqlite");
    await systemctl("stop", "t3code.service");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA auto_vacuum = NONE; VACUUM; CREATE TABLE junk(x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) INSERT INTO junk SELECT zeroblob(1000000) FROM n; DROP TABLE junk;");
    db.close();
    const big = fs.statSync(file).size;
    await systemctl("start", "t3code.service");
    s = await serving(own, s.pid);
    const paired = await call(t3, ["auth", "pairing", "create", "--json"]);
    const rpc = await connect(s.origin, /"credential": ?"([^"]+)"/.exec(paired.out)?.[1] ?? paired.out);
    const exit = await rpc.call("server.reclaimDatabaseSpace", {});
    const was = s.pid; s = await serving(own, was);
    const after = new DatabaseSync(file, { readOnly: true });
    const vacuum = after.prepare("PRAGMA auto_vacuum").get().auto_vacuum;
    after.close();
    check("reclaim restarts the server and shrinks the database", exit._tag === "Success" && s !== undefined && vacuum === 2 && fs.statSync(file).size < big / 10, `${JSON.stringify(exit)} ${big} -> ${fs.statSync(file).size} auto_vacuum ${vacuum}`);
  }

  r = await call(t3, ["update", next(1)]); show(`update ${next(1)}`, r);
  check("without a terminal the service stays", r.code === 0 && runtimeState().pid === s.pid && fs.readFileSync(t3, "utf8").includes(`/${next(1)}/t3'`));
  show("service status", await call(t3, ["service", "status"]));
  r = await call(t3, ["service", "restart"]);
  s = await serving(next(1), s.pid);
  check("restarting moves it over", s !== undefined, r.out.trim());
  r = await call(t3, ["update", own]);
  check("an older version is refused", r.code === 1 && /is older than the installed/.test(r.out), r.out.trim());

  // ---- a client updates the server
  const { connect } = await import("./rpc.mjs");
  const code = async () => {
    let r = await call(t3, ["auth", "pairing", "create", "--json"]);
    if (r.code !== 0 && process.env.T3_TS) r = await call(process.execPath, [path.join(process.env.T3_TS, "apps/server/src/bin.ts"), "auth", "pairing", "create", "--json"]);
    return /"(?:token|credential)": ?"([^"]+)"/.exec(r.out)?.[1] ?? r.out;
  };
  let rpc = await connect(s.origin, await code());
  let exit = await rpc.call("server.updateServer", { targetVersion: next(2) });
  console.log("server.updateServer", JSON.stringify(exit));
  let old = s.pid; s = await serving(next(2), old);
  check("a remote update commits", s !== undefined && JSON.parse(fs.readFileSync(path.join(base, "runtime/service-state.json"), "utf8")).activeVersion === next(2), fs.readFileSync(path.join(base, "runtime/service-state.json"), "utf8").replace(/\s+/g, " "));
  await sleep(1500);
  rpc = await connect(s.origin, await code());
  exit = await rpc.call("server.updateServer", { targetVersion: next(3) });
  console.log("server.updateServer (broken)", JSON.stringify(exit));
  old = s.pid; s = await serving(next(2), old);
  check("a release that cannot start is rolled back", s !== undefined);
  await sleep(1000);
  const config = await (await connect(s.origin, await code())).call("server.getConfig", {});
  console.log("outcome the clients see:", JSON.stringify(config.value?.environment?.serverSelfUpdateOutcome ?? config.value?.serverSelfUpdateOutcome ?? Object.keys(config.value ?? config)));
  console.log(log().split("\n").filter((l) => l.includes("[service-launcher]") || l.includes("broken candidate")).map((l) => `    ${l}`).join("\n"));

  // ---- the server crashes, then the machine asks it to stop
  process.kill(s.pid, "SIGKILL"); old = s.pid; s = await serving(next(2), old);
  check("a killed server comes back", s !== undefined);
  r = await call(t3, ["uninstall"]);
  check("uninstall asks", r.code === 1 && /Not a terminal, so nothing was removed/.test(r.out));
  r = await call(t3, ["uninstall", "--yes"]); show("uninstall --yes", r);
  check("everything of ours is gone and the data stays", r.code === 0 && !fs.existsSync(t3) && !fs.existsSync(path.join(base, "runtime")) && fs.existsSync(path.join(base, "userdata/statev2.sqlite")) && !alive(s.pid) && !fs.existsSync(path.join(home, ".config/systemd/user/t3code.service")));
} finally {
  if (failed) { try { console.log(log().split("\n").slice(-40).join("\n")); } catch {} }
  await systemctl("exit");
  web.close(); web.closeAllConnections();
  await Promise.race([new Promise((r) => manager.on("exit", r)), sleep(8000)]);
  if (!process.env.KEEP) { spawnSync("chmod", ["-R", "u+rwX", root]); fs.rmSync(root, { recursive: true, force: true }); }
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
