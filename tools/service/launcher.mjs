// node launcher.mjs <port> <t3-blood> <next version> <t3code checkout>: the same scenario under this launcher and
// under the TypeScript one, both running t3-blood servers: start, commit an update, roll back one that breaks the
// database, wait for a home another server owns, stop. No service manager, one throwaway home each.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect } from "./rpc.mjs";

const [portText, binary, newer, checkout] = process.argv.slice(2);
const bin = path.join(checkout, "apps/server/src/bin.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const own = /t3 v(\S+)/.exec(execFileSync(binary, ["--version"], { encoding: "utf8" }))[1];
const next = (n) => own.replace(/\d+$/, (d) => String(Number(d) + n));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let failed = 0;

async function scenario(name, launcher, port) {
  const check = (what, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${what}${detail ? `  ${detail}` : ""}`); };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-launcher-")), base = path.join(root, "t3");
  const file = path.join(base, "userdata/statev2.sqlite"), statePath = path.join(base, "runtime/service-state.json");
  const put = (version, write) => { const dir = path.join(base, "runtime/versions", version); fs.mkdirSync(dir, { recursive: true }); write(path.join(dir, "t3")); fs.chmodSync(path.join(dir, "t3"), 0o755); fs.writeFileSync(path.join(dir, ".install-complete"), `${version}\n`); };
  put(own, (to) => fs.copyFileSync(binary, to));
  put(next(1), (to) => fs.copyFileSync(newer, to));
  put(next(2), (to) => fs.writeFileSync(to, `#!/bin/sh\ncase "$1" in\n--version) echo "t3 v${next(2)}" ;;\n__service-preflight) echo '{"status":"ready","version":"${next(2)}","launcherProtocol":'"$5"'}' ;;\n*) rm -f ${file}-wal ${file}-shm; echo ruined > ${file}; exit 3 ;;\nesac\n`));
  fs.writeFileSync(statePath, JSON.stringify({ protocol: 4, activeVersion: own }));
  fs.writeFileSync(path.join(base, "service.env"), `T3CODE_PORT=${port}\nT3CODE_LAN=false\n`);
  const env = { HOME: root, PATH: process.env.PATH, T3CODE_HOME: base };
  const start = () => { const c = spawn(launcher[0], [...launcher.slice(1), "__service-launcher"], { env, stdio: ["ignore", "pipe", "pipe"] }); c.text = ""; for (const s of [c.stdout, c.stderr]) s.on("data", (d) => (c.text += d)); c.ended = new Promise((r) => c.on("exit", (code, signal) => r({ code, signal }))); return c; };
  const state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
  const record = () => { try { return JSON.parse(fs.readFileSync(path.join(base, "userdata/server-runtime.json"), "utf8")); } catch { return undefined; } };
  const serving = async (version, not) => { for (let i = 0; i < 800; i++) { const s = record(); if (s && s.pid !== not && s.serverVersion === version && alive(s.pid)) { try { if ((await fetch(`${s.origin}/.well-known/t3/environment`)).ok) return s; } catch {} } await sleep(100); } return undefined; };
  const pair = async (s) => connect(s.origin, /"(?:token|credential)": ?"([^"]+)"/.exec(execFileSync(process.execPath, [bin, "auth", "pairing", "create", "--json", "--base-dir", base], { env, encoding: "utf8" }))[1]);
  let l = start();
  try {
    let s = await serving(own);
    check("starts the server", s?.serviceManaged === true, `pid ${s?.pid}`);
    let rpc = await pair(s);
    let exit = await rpc.call("server.updateServer", { targetVersion: next(1) });
    let before = s.pid; s = await serving(next(1), before);
    check("commits an update", exit._tag === "Success" && s !== undefined && state().update?.status === "committed", JSON.stringify(state()));
    await sleep(1500);
    const rows = () => { const d = new DatabaseSync(file, { readOnly: true }); const n = d.prepare("SELECT count(*) AS n FROM auth_sessions").get().n; const ok = d.prepare("PRAGMA integrity_check").get().integrity_check; d.close(); return `${n} sessions, ${ok}`; };
    rpc = await pair(s);
    const held = rows();
    exit = await rpc.call("server.updateServer", { targetVersion: next(2) });
    before = s.pid; s = await serving(next(1), before);
    check("brings the ruined database back with the old version", exit._tag === "Success" && s !== undefined && rows() === held, `${held} -> ${rows()} ${JSON.stringify(state())}`);
    check("leaves no backup", !fs.existsSync(path.join(base, "runtime/db-backup")) || fs.readdirSync(path.join(base, "runtime/db-backup")).length === 0);
    process.kill(l.pid, "SIGTERM");
    const ended = await l.ended;
    check("stops with its server", !alive(s.pid) && (ended.code === 0 || ended.signal === "SIGTERM"), JSON.stringify(ended));
    // Someone runs a server on this home by hand; the launcher waits for it instead of giving up.
    const hand = spawn(path.join(base, "runtime/versions", next(1), "t3"), ["serve", "--base-dir", base, "--port", String(port)], { env, stdio: "ignore" });
    s = await serving(next(1), s.pid);
    l = start(); await sleep(4000);
    const waits = record()?.pid === s.pid && l.exitCode === null;
    const gone = new Promise((r) => hand.on("exit", r));
    process.kill(hand.pid, "SIGTERM");
    await Promise.race([gone, sleep(15_000)]);
    if (alive(hand.pid)) console.log("      the server started by hand did not stop");
    before = s.pid; s = await serving(next(1), before);
    check("waits while another server owns the home, then starts", waits && s?.serviceManaged === true);
    process.kill(l.pid, "SIGTERM"); await l.ended;
    check("stops again", !alive(s.pid));
  } catch (e) { failed++; console.log(`FAIL ${name}: ${e.stack}`); }
  finally {
    console.log(l.text.split("\n").filter((x) => process.env.ALL || /service-launcher|T3 home/.test(x)).slice(process.env.ALL ? -40 : -12).map((x) => `      ${x.replaceAll(root, "ROOT")}`).join("\n"));
    if (l.exitCode === null && l.signalCode === null) { process.kill(l.pid, "SIGTERM"); await Promise.race([l.ended, sleep(10_000)]); }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
await scenario("t3-blood launcher", [binary], Number(portText));
await scenario("TypeScript launcher", [process.execPath, bin], Number(portText) + 1);
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
