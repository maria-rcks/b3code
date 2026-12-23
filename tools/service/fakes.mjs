// node fakes.mjs <t3-blood> <t3code checkout>: this launcher and the TypeScript one over the same fake runtimes.
// A fake writes down what it sees (arguments, context, messages, the stop mark) and acts out a script per start;
// then the exit, the state file, the notes and what the launcher said must be the same. Only the TypeScript
// launcher first tries to copy the database while the server runs, so its note about that is left out.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [binary, checkout] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAKE = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const home = process.env.T3CODE_HOME, version = path.basename(path.dirname(__filename)), notes = path.join(home, "notes");
const note = (text) => fs.appendFileSync(notes, version + " " + text + "\\n");
const db = path.join(home, "userdata/statev2.sqlite");
const starts = fs.existsSync(notes) ? fs.readFileSync(notes, "utf8").split("\\n").filter((l) => l.startsWith(version + " start")).length : 0;
const script = JSON.parse(process.env.FAKE_SCRIPT)[version] ?? [["serve"]], steps = script[Math.min(starts, script.length - 1)];
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT ?? "null");
note("start " + process.argv.slice(2).join(" ") + " context " + JSON.stringify(context) + " database " + fs.readFileSync(db, "utf8").length + " extra " + process.env.EXTRA + " pending " + fs.existsSync(path.join(home, "runtime/.restart-pending")));
const heard = []; let wake = () => {};
process.on("message", (m) => { note("heard " + JSON.stringify(m)); heard.push(m); wake(); if (m.type === "stop") stop("message"); });
const stop = (why) => { note("stops by " + why + ", marked " + fs.existsSync(path.join(home, "runtime/.service-stopping"))); process.exit(0); };
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
const until = async (type) => { while (!heard.some((m) => m.type === type)) await new Promise((r) => (wake = r)); };
(async () => {
  for (const step of steps) {
    const [what, arg] = step.split("=");
    if (what === "serve") { note("serves"); setInterval(() => {}, 1000); await new Promise(() => {}); }
    if (what === "exit") { note("exits " + arg); process.exit(Number(arg)); }
    if (what === "die") process.kill(process.pid, "SIGKILL");
    if (what === "update") process.send({ type: "request-update", targetVersion: arg, dbPath: db });
    if (what === "elsewhere") process.send({ type: "request-update", targetVersion: arg, dbPath: "/tmp/other.sqlite" });
    if (what === "send") process.send(JSON.parse(arg));
    if (what === "prepared") process.send({ type: "prepared", updateId: arg ?? context.update.id });
    if (what === "wait") await until(arg);
    if (what === "sleep") await new Promise((r) => setTimeout(r, Number(arg)));
    if (what === "ruin") { fs.writeFileSync(db, "ruined!!!"); }
  }
})();
`;
const UP = '{"protocol":4,"activeVersion":"1.0.0"}';
const pending = (status, extra = "") => (home) => JSON.stringify({ protocol: 4, activeVersion: status === "committed" ? "1.1.0" : "1.0.0", update: { id: "u-1", fromVersion: "1.0.0", targetVersion: "1.1.0", ...(status === "pending" ? { dbPath: path.join(home, "userdata/statev2.sqlite") } : {}), status, ...(extra ? { reason: extra } : {}) } });
const cases = [
  { name: "serves until SIGTERM", state: UP, script: {}, after: "1.0.0 serves" },
  { name: "SIGINT", state: UP, script: {}, after: "1.0.0 serves", signal: "SIGINT" },
  { name: "a clean exit is unexpected too", state: UP, script: { "1.0.0": [["exit=0"]] } },
  { name: "exit 7", state: UP, script: { "1.0.0": [["exit=7"]] } },
  { name: "killed", state: UP, script: { "1.0.0": [["die"]] } },
  { name: "exits right after asking nothing, restart mark cleared", state: UP, mark: "1.0.0\n", script: { "1.0.0": [["exit=0"]] } },
  { name: "a restart mark of another version stays", state: UP, mark: "1.1.0\n", script: { "1.0.0": [["exit=0"]] } },
  { name: "adopts a legacy record", state: '{ "protocol": 2, "activeVersion": "1.0.0" }', script: { "1.0.0": [["exit=0"]] } },
  { name: "adopts protocol 3", state: '{ "protocol": 3, "activeVersion": "1.0.0" }', script: { "1.0.0": [["exit=0"]] } },
  { name: "no state file", state: null, script: { "1.1.0": [["exit=0"]] } },
  { name: "no state file and no runtime", state: null, bare: true, script: {} },
  ...["{ invalid", '{"protocol":2,"activeVersion":"1.0.0","update":null}', '{"protocol":2,"activeVersion":"1.0.0","extra":true}', '{"protocol":1,"activeVersion":"1.0.0"}', '{"protocol":5,"activeVersion":"1.0.0"}', '{"protocol":4,"activeVersion":"latest"}', '{"protocol":4,"activeVersion":"9.9.9"}'].map((state) => ({ name: `state ${state}`, state, script: {} })),
  { name: "an update commits", state: UP, script: { "1.0.0": [["update=1.1.0", "serve"]], "1.1.0": [["prepared", "wait=committed", "serve"]] }, after: "1.1.0 serves" },
  { name: "a candidate that exits", state: UP, script: { "1.0.0": [["update=1.1.0", "serve"], ["serve"]], "1.1.0": [["ruin", "exit=4"]] }, after: "1.0.0 serves", times: 2 },
  { name: "a candidate that is killed", state: UP, script: { "1.0.0": [["update=1.1.0", "serve"], ["serve"]], "1.1.0": [["ruin", "die"]] }, after: "1.0.0 serves", times: 2 },
  { name: "a candidate that names another update", state: UP, script: { "1.0.0": [["update=1.1.0", "serve"], ["serve"]], "1.1.0": [["ruin", "prepared=nope", "serve"]] }, after: "1.0.0 serves", times: 2 },
  { name: "a candidate that asks for an update", state: UP, script: { "1.0.0": [["update=1.1.0", "serve"], ["serve"]], "1.1.0": [["update=1.0.0", "sleep=300", "prepared", "wait=committed", "serve"]] }, after: "serves", times: 2 },
  { name: "refuses a version that is not there", state: UP, script: { "1.0.0": [["update=2.0.0", "wait=update-rejected", "serve"]] }, after: "1.0.0 serves" },
  { name: "refuses a word for a version", state: UP, script: { "1.0.0": [["update=latest", "wait=update-rejected", "serve"]] }, after: "1.0.0 serves" },
  { name: "refuses its own version", state: UP, script: { "1.0.0": [["update=1.0.0", "wait=update-rejected", "serve"]] }, after: "1.0.0 serves" },
  { name: "refuses another database", state: UP, script: { "1.0.0": [["elsewhere=1.1.0", "sleep=1000", "serve"]] }, after: "1.0.0 serves" },
  { name: "messages it does not know", state: UP, script: { "1.0.0": [['send={"type":"dance"}', "send=5", "prepared=x", "sleep=500", "serve"]] }, after: "1.0.0 serves" },
  { name: "goes on with a pending update", state: pending("pending"), script: { "1.1.0": [["prepared", "wait=committed", "serve"]] }, after: "1.1.0 serves" },
  { name: "goes on with a pending update that fails", state: pending("pending"), script: { "1.1.0": [["exit=1"]] }, after: "1.0.0 serves" },
  { name: "tells the next server about a rollback", state: pending("rolled-back", "candidate-exited:1"), script: { "1.0.0": [["exit=0"]] } },
  { name: "tells the next server about a commit", state: pending("committed"), script: { "1.1.0": [["exit=0"]] } },
];

async function play(launcher, c) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-fakes-")), home = path.join(root, "t3");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(path.join(home, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(home, "userdata/statev2.sqlite"), "x".repeat(1000));
  if (!c.bare) for (const v of ["1.0.0", "1.1.0"]) {
    const dir = path.join(home, "runtime/versions", v);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "t3"), FAKE, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, ".install-complete"), `${v}\n`);
  }
  const statePath = path.join(home, "runtime/service-state.json");
  if (c.state !== null) fs.writeFileSync(statePath, typeof c.state === "function" ? c.state(home) : c.state);
  if (c.mark) fs.writeFileSync(path.join(home, "runtime/.restart-pending"), c.mark);
  fs.writeFileSync(path.join(home, "service.env"), 'EXTRA="from the file"\nT3CODE_HOME=/nope\n');
  const child = spawn(launcher[0], [...launcher.slice(1), "__service-launcher"], { env: { HOME: root, PATH: process.env.PATH, T3CODE_HOME: home, FAKE_SCRIPT: JSON.stringify(c.script) }, stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  child.stderr.on("data", (d) => (said += d));
  const ended = new Promise((r) => child.on("exit", (code, signal) => r(`${code}/${signal}`)));
  const notes = () => (fs.existsSync(path.join(home, "notes")) ? fs.readFileSync(path.join(home, "notes"), "utf8") : "");
  if (c.after) {
    for (let i = 0; i < 300 && notes().split("\n").filter((l) => l.includes(c.after)).length < (c.times ?? 1) && child.exitCode === null; i++) await sleep(50);
    await sleep(300);
    child.kill(c.signal ?? "SIGTERM");
  }
  const exit = await Promise.race([ended, sleep(20_000).then(() => (child.kill("SIGKILL"), "did not end"))]);
  const ids = new Map();
  const plain = (text) => text.replaceAll(root, "ROOT").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => { if (!ids.has(id)) ids.set(id, `ID${ids.size + 1}`); return ids.get(id); });
  const left = fs.readdirSync(path.join(home, "runtime")).filter((f) => f !== "versions").sort().join(" ");
  const result = [`exit ${exit}`, notes(), fs.existsSync(statePath) ? fs.readFileSync(statePath, "utf8") : "no state", `left: ${left}`, `database ${fs.readFileSync(path.join(home, "userdata/statev2.sqlite"), "utf8").length}`, said.split("\n").filter((l) => l.startsWith("[service-launcher]") && !l.includes("Copying the database while the server runs failed")).join("\n")].map(plain).join("\n");
  fs.rmSync(root, { recursive: true, force: true });
  return result;
}

let differ = 0;
const only = process.env.ONLY;
for (const c of cases) {
  if (only && !c.name.includes(only)) continue;
  const [mine, theirs] = await Promise.all([play([binary], c), play([process.execPath, path.join(checkout, "apps/server/src/bin.ts")], c)]);
  if (mine === theirs) { console.log(`same    ${c.name}`); if (process.env.SHOW) console.log(mine.replace(/^/gm, "          ")); }
  else { differ++; console.log(`DIFFER  ${c.name}\n--- t3-blood\n${mine}\n--- TypeScript\n${theirs}`); }
}
console.log(`${differ} differ`);
process.exit(differ ? 1 : 0);
