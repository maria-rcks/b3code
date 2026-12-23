// node sweep.mjs <server command> <port> [t3code checkout]: a real server removes real worktrees. Makes a home, a repository, a folder
// of two repositories and threads that have been quiet for 30 days, turns the rule on over RPC, sweeps, and prints
// what happened. The command is t3-blood or "node <t3code>/apps/server/src/bin.ts"; both must print the same.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect } from "../service/rpc.mjs";

const [binary, port, checkout = path.join(os.homedir(), "t3code")] = process.argv.slice(2);
const { CodexProviderCapabilitiesV2 } = await import(`${checkout}/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-"));
const home = path.join(root, "home"), repo = path.join(root, "repo"), worktree = path.join(home, "worktrees/repo/feature");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" });
const start = async () => {
  const [program, ...first] = binary.split(" ");
  const child = spawn(program, [...first, "serve", "--base-dir", home, "--port", port, repo], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: root } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => process.env.DEBUG && process.stderr.write(d));
  child.on("exit", (code) => code && console.log(out.slice(-1500)));
  for (let i = 0; i < 1200 && !/Token: (\S+)/.test(out); i++) await new Promise((r) => setTimeout(r, 50));
  return { child, code: /Token: (\S+)/.exec(out)?.[1], stop: () => new Promise((r) => { child.on("exit", r); child.kill("SIGTERM"); }) };
};
fs.mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
fs.writeFileSync(path.join(repo, "a.txt"), "x".repeat(100_000));
git(repo, "add", "."); git(repo, "commit", "-qm", "one");
let server = await start();
await server.stop();
git(repo, "worktree", "add", "-q", "-b", "feature", worktree);
const SESSION = (cwd) => ({ id: "ps", driver: "codex", providerInstanceId: "codex", status: "ready", cwd, model: null, capabilities: CodexProviderCapabilitiesV2, createdAt: old, updatedAt: old, lastError: null });
const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
const database = () => new DatabaseSync(path.join(home, "userdata/statev2.sqlite"));
const addProject = (db, id, folder) => db.prepare("INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES (?,?,?,'[]',?,?)").run(id, id, folder, old, old);
const addThread = (db, id, projectId, worktreePath, branch) => db.prepare("INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json,provider_instance_id) VALUES (?,?,'Quiet','codex','full-access','default',?,?,?,'codex')").run(id, projectId, old, old, JSON.stringify({
  id, projectId, title: "Quiet", providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.4" }, runtimeMode: "full-access", interactionMode: "default",
  branch, worktreePath, activeProviderThreadId: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null }, forkedFrom: null,
  createdBy: "user", creationSource: "web", createdAt: old, updatedAt: old, archivedAt: null, settledOverride: "settled", settledAt: old, deletedAt: null }));
// A folder of two repositories: a worktree of it is a task folder with a worktree of each.
const shop = path.join(root, "shop");
for (const name of ["api", "web"]) {
  const at = path.join(shop, name);
  fs.mkdirSync(at, { recursive: true });
  git(at, "init", "-q", "-b", "main"); fs.writeFileSync(path.join(at, "a.txt"), name); git(at, "add", "."); git(at, "commit", "-qm", "one");
}
fs.writeFileSync(path.join(shop, "notes.md"), "notes");
let db = database();
addProject(db, "p", repo); addProject(db, "s", shop);
db.close();
server = await start();
let rpc = await connect(`http://127.0.0.1:${port}`, server.code);
const made = await rpc.call("vcs.createWorktree", { cwd: shop, refName: "main", newRefName: "both", path: null });
const taskTree = made.value?.worktree?.path;
console.log("task folder", made._tag, taskTree?.replace(root, "ROOT"));
fs.writeFileSync(path.join(taskTree, "web/unsaved.txt"), "mine");
rpc.close(); await server.stop();
db = database();
addThread(db, "t", "p", worktree, "feature"); addThread(db, "u", "s", taskTree, "both");
// Left by an earlier run: its process is long gone, so it must not hold the folder.
db.prepare("INSERT INTO orchestration_v2_projection_provider_sessions (provider_session_id, thread_id, provider, status, model, updated_at, payload_json) VALUES ('ps',NULL,'codex','ready',NULL,?,?)").run(old, JSON.stringify(SESSION(worktree)));
db.close();
server = await start();
rpc = await connect(`http://127.0.0.1:${port}`, server.code);
const report = async () => { const exit = await rpc.call("server.runStorageCleanup", {}); return exit._tag === "Success" ? exit.value : exit; };
console.log("rules off", JSON.stringify((await report()).entries), "worktree there:", fs.existsSync(worktree));
const set = await rpc.call("server.updateSettings", { patch: { storageCleanup: { worktreeAfterDays: 8 } } });
console.log("settings", set._tag);
// A change of the rules sweeps by itself.
for (let i = 0; i < 100 && fs.existsSync(worktree); i++) await new Promise((r) => setTimeout(r, 100));
console.log("swept by itself:", !fs.existsSync(worktree));
const after = await report();
console.log("rules on", JSON.stringify(after.entries ?? after), "freed", after.bytesFreed, "worktree there:", fs.existsSync(worktree), "| git lists", git(repo, "worktree", "list").trim().split("\n").length, "| branch kept", git(repo, "branch", "--list", "feature").trim());
const tell = (list) => JSON.stringify((list ?? []).map((e) => `${e.outcome} ${e.path?.replace(root, "ROOT")}: ${e.reason}`).sort(), null, 2);
fs.rmSync(path.join(taskTree, "web/unsaved.txt"));
console.log("with an unsaved file:", tell(after.entries), "\nweb there:", fs.existsSync(path.join(taskTree, "web")), "| api there:", fs.existsSync(path.join(taskTree, "api")));
console.log("once it is gone:", tell((await report()).entries), "\ntask folder there:", fs.existsSync(taskTree), "| git lists", ["api", "web"].map((n) => git(path.join(shop, n), "worktree", "list").trim().split("\n").length).join(" "));
// Deleting a thread frees its worktree at once, whatever its age.
await rpc.call("server.updateSettings", { patch: { storageCleanup: { worktreeAfterDays: null, worktreeOnDelete: true } } });
const fresh = (await rpc.call("vcs.createWorktree", { cwd: repo, refName: "main", newRefName: "fresh", path: null })).value.worktree.path;
const command = (c) => rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...c });
const added = await command({ type: "thread.create", threadId: "v", projectId: "p", title: "New", modelSelection: { instanceId: "codex", model: "gpt-5.4" }, runtimeMode: "full-access", interactionMode: "default", branch: "fresh", worktreePath: fresh, createdBy: "user", creationSource: "web" });
await new Promise((r) => setTimeout(r, 2500));
const before = fs.existsSync(fresh);
const deleted = await command({ type: "thread.delete", threadId: "v" });
for (let i = 0; i < 150 && fs.existsSync(fresh); i++) await new Promise((r) => setTimeout(r, 100));
console.log("thread made and deleted:", added._tag, deleted._tag, "| worktree there before:", before, "after:", fs.existsSync(fresh));
rpc.close();
await server.stop();
fs.rmSync(root, { recursive: true, force: true });
