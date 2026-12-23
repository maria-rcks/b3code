// node sweep.mjs <t3-blood> <port>: a real server removes a real worktree. Makes a home, a repository and a
// thread that has been quiet for 30 days, turns the rule on over RPC, sweeps, and prints what happened.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [binary, port] = process.argv.slice(2);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-"));
const home = path.join(root, "home"), repo = path.join(root, "repo"), worktree = path.join(home, "worktrees/repo/feature");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" });
const start = async () => {
  const child = spawn(binary, ["serve", "--base-dir", home, "--port", port, repo], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: root } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => process.env.DEBUG && process.stderr.write(d));
  for (let i = 0; i < 200 && !/Token: (\S+)/.test(out); i++) await new Promise((r) => setTimeout(r, 50));
  return { child, code: /Token: (\S+)/.exec(out)?.[1], stop: () => new Promise((r) => { child.on("exit", r); child.kill("SIGTERM"); }) };
};
export const connect = async (origin, code) => {
  const token = await (await fetch(`${origin}/oauth/token`, { method: "POST", body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token" }) })).json();
  const ticket = await (await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token.access_token}` } })).json();
  const ws = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket.ticket)}`);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  return { close: () => ws.close(), call: (tag, payload) => new Promise((resolve) => {
    const mine = String(++id);
    ws.addEventListener("message", (e) => { for (const m of [JSON.parse(e.data)].flat()) if (m._tag === "Exit" && m.requestId === mine) resolve(m.exit); });
    ws.send(JSON.stringify({ _tag: "Request", id: mine, tag, payload, headers: [] }));
  }) };
};

fs.mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
fs.writeFileSync(path.join(repo, "a.txt"), "x".repeat(100_000));
git(repo, "add", "."); git(repo, "commit", "-qm", "one");
let server = await start();
await server.stop();
git(repo, "worktree", "add", "-q", "-b", "feature", worktree);
const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
const db = new DatabaseSync(path.join(home, "userdata/statev2.sqlite"));
db.prepare("INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES ('p','P',?,'[]',?,?)").run(repo, old, old);
db.prepare("INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json,provider_instance_id) VALUES ('t','p','Quiet','codex','full-access','default',?,?,?,'codex')").run(old, old, JSON.stringify({
  id: "t", projectId: "p", title: "Quiet", providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.4" }, runtimeMode: "full-access", interactionMode: "default",
  branch: "feature", worktreePath: worktree, activeProviderThreadId: null, lineage: { rootThreadId: "t", parentThreadId: null, relationshipToParent: null }, forkedFrom: null,
  createdBy: "user", creationSource: "web", createdAt: old, updatedAt: old, archivedAt: null, settledOverride: null, settledAt: null, deletedAt: null }));
db.close();
server = await start();
const rpc = await connect(`http://127.0.0.1:${port}`, server.code);
const report = async () => { const exit = await rpc.call("server.runStorageCleanup", {}); return exit._tag === "Success" ? exit.value : exit; };
console.log("rules off", JSON.stringify((await report()).entries), "worktree there:", fs.existsSync(worktree));
const set = await rpc.call("server.updateSettings", { patch: { storageCleanup: { worktreeAfterDays: 8 } } });
console.log("settings", set._tag);
const after = await report();
console.log("rules on", JSON.stringify(after.entries ?? after), "freed", after.bytesFreed, "worktree there:", fs.existsSync(worktree), "| git lists", git(repo, "worktree", "list").trim().split("\n").length, "| branch kept", git(repo, "branch", "--list", "feature").trim());
rpc.close();
await server.stop();
fs.rmSync(root, { recursive: true, force: true });
