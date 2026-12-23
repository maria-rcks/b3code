// node app.mjs <t3-blood> <t3code checkout>: `t3 app` of both CLIs against a stand-in for the desktop app.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
const [binary, checkout] = process.argv.slice(2);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-app-")), home = path.join(root, "home"), temp = path.join(root, "t");
fs.mkdirSync(home); fs.mkdirSync(temp);
const dir = path.join(temp, `t3code-${process.getuid()}`);
const socket = (state) => path.join(dir, `${createHash("sha256").update(path.join(home, ".t3", state)).digest("hex").slice(0, 24)}.sock`);
const listen = async (state, answer) => { const s = net.createServer((c) => { let got = ""; c.on("error", () => {}); c.on("data", (d) => { got += d; if (got.includes("\n")) answer(c, JSON.parse(got)); }); }); await new Promise((r) => s.listen(socket(state), r)); return s; };
const ok = (q, more = {}) => `${JSON.stringify({ version: 1, requestId: q.requestId, ok: true, projectId: "p", threadId: "t", ...more })}\n`;
const run = (cmd, args) => new Promise((done) => { const c = spawn(cmd[0], [...cmd.slice(1), "app", ...args], { cwd: home, env: { HOME: home, PATH: process.env.PATH, TMPDIR: `${temp}/` } }); let out = ""; for (const s of [c.stdout, c.stderr]) s.on("data", (d) => (out += d)); c.on("close", (code) => done(`${out.replaceAll(root, "ROOT").replace(/^\[[\d:.]+\] /gm, "").split("\n").filter((l) => !/^ +at |^  \[cause\]|^}|^  }|^ {4}\w|^  (code|errno|syscall)/.test(l)).join("\n").replace(/ \{$/gm, "").trim()} [${code}]`)); });
let seen;
const cases = {
  "opens the current folder": { userdata: (c, q) => { seen = q; c.write(ok(q)); }, args: [] },
  "opens a named folder, answer in two pieces": { userdata: (c, q) => { seen = q; const t = ok(q); c.write(t.slice(0, 20)); setTimeout(() => c.write(t.slice(20)), 200); }, args: ["~/some project"] },
  "falls back to a development app": { dev: (c, q) => { seen = q; c.write(ok(q)); }, args: ["/tmp/../usr"] },
  "a named home has no fallback": { dev: (c, q) => c.write(ok(q)), args: ["--base-dir", path.join(home, ".t3")] },
  "is refused": { userdata: (c, q) => c.write(`${JSON.stringify({ version: 1, requestId: q.requestId, ok: false, code: "project-create-failed", message: "no" })}\n`), args: [] },
  "another request's answer": { userdata: (c, q) => c.write(ok(q, { requestId: "other" })), args: [] },
  "an answer that is no answer": { userdata: (c) => c.write("{}\n"), args: [] },
  "hangs up": { userdata: (c) => c.end(), args: [] },
  "a folder others can read": { userdata: (c, q) => c.write(ok(q)), args: [], mode: 0o755 },
};
let differ = 0;
for (const [name, k] of Object.entries(cases)) {
  const results = [];
  for (const cmd of [[binary], [process.execPath, path.join(checkout, "apps/server/src/bin.ts")]]) {
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { mode: 0o700 }); fs.chmodSync(dir, k.mode ?? 0o700);
    seen = undefined;
    const servers = []; for (const state of ["userdata", "dev"]) if (k[state]) servers.push(await listen(state, k[state]));
    const said = await run(cmd, k.args);
    for (const s of servers) s.close();
    results.push(`${said} asked ${JSON.stringify(seen && { ...seen, requestId: /^[0-9a-f-]{36}$/.test(seen.requestId) } || null).replaceAll(root, "ROOT")}`.replace("asked null", ""));
  }
  const same = results[0] === results[1]; differ += !same;
  console.log(`${same ? "same   " : "DIFFER "} ${name}: ${results[0]}${same ? "" : `\n         TypeScript: ${results[1]}`}`);
}
fs.rmSync(root, { recursive: true, force: true });
console.log(`${differ} differ`); process.exit(differ ? 1 : 0);
