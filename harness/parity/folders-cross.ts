// Task folders and layout approvals across servers that share one state folder: the TypeScript server
// lays folders out and answers, the Blood server answers the same questions on the same disk and
// database and changes them, and the TypeScript server reads what it left.
// T3_BLOOD=<binary> node parity/folders-cross.ts
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { modelSelection } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { exchange, Rpc, RpcError } from "../lib/rpc.ts";
import { git, makeRepo, removeRoot, start, target, type Server } from "../lib/server.ts";

const api = await startFakeApi();
let server: Server | undefined;
let rpc: Rpc;
let same = 0;
const wrong: string[] = [];

const boot = async (name: string, scope?: string) => {
  const root = server?.root;
  if (server) {
    rpc.close();
    await server.stop();
  }
  server = await start(target(name), api.port, root ? { root } : {});
  rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential, scope));
};
const ask = async (method: string, payload: unknown) => {
  try {
    return { ok: await rpc.call(method, payload) };
  } catch (error) {
    if (!(error instanceof RpcError) || error.exit._tag !== "Failure") throw error;
    const [reason] = error.exit.cause;
    if (reason?.error === undefined) return { die: true };
    const { cause: _, ...rest } = reason.error;
    return { fail: rest };
  }
};
const check = (label: string, left: unknown, right: unknown) => {
  if (isDeepStrictEqual(left, right)) same++;
  else wrong.push(`${label}\n  ts:    ${JSON.stringify(left)}\n  blood: ${JSON.stringify(right)}`);
};

process.on("uncaughtException", async (error) => {
  console.log(error, server?.output().slice(-1500));
  await server?.stop();
  process.exit(2);
});

await boot("ts-src");
const at = (...parts: string[]) => path.join(server!.root, ...parts);
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// A wrapper with repositories, a workspace file, a submodule list, links and folders that are not one.
const shop = at("shop");
const apiRepo = makeRepo(path.join(shop, "services/api"));
const web = makeRepo(path.join(shop, "web"));
const outside = makeRepo(at("outside"));
git(shop, "init", "-q", path.join(shop, "unborn"));
write(path.join(shop, "AGENTS.md"), "rules\n");
write(path.join(shop, "services/notes.md"), "notes\n");
write(path.join(shop, "tools/run.sh"), "#!/bin/sh\n");
write(path.join(shop, "docs/x"), "x");
write(path.join(shop, "tree/.git"), `gitdir: ${web}/.git/worktrees/none\n`);
fs.symlinkSync(outside, path.join(shop, "linked"));
fs.symlinkSync("nowhere", path.join(shop, "dangling"));
write(path.join(shop, "vendor/sub/.git/HEAD"), "x");
write(path.join(shop, ".gitmodules"), '[submodule "s"]\n\tpath = "vendor/sub" ; pinned\n');
write(path.join(shop, "a.code-workspace"), "{ broken");
write(
  path.join(shop, "b.code-workspace"),
  `{ // comment\n "folders": [{"path":"docs","name":"  Docs  "},{"path":"../outside"},{"path":"."},{"path":"gone"},{"path":"docs "},], }`,
);
// A project that lays its own folder out.
const mono = makeRepo(at("mono"));
const layout = (note: string) =>
  JSON.stringify({
    worktreeLayout: {
      create: `git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH" && touch "${at("made")}-${note}"`,
      remove: `touch "${at("torn")}-${note}"`,
    },
  });
write(path.join(mono, "t3.json"), `/* ours */ ${layout("1")}`);

const project = async (id: string, workspaceRoot: string) =>
  rpc.call("projects.mutate", { type: "project.create", commandId: randomUUID(), projectId: id, title: id, workspaceRoot, defaultModelSelection: modelSelection });
// Gone once it is tracked.
fs.mkdirSync(at("never"));
await project("shop", shop);
await project("mono", mono);
await rpc.call("projects.mutate", {
  type: "project.update", commandId: randomUUID(), projectId: "shop",
  trackedFolders: [{ path: outside, name: "Outside" }, { path: path.join(shop, "docs"), name: "Docs" }, { path: at("never"), name: "Never" }],
});

fs.rmdirSync(at("never"));

const worktree = async (cwd: string, newRefName: string) =>
  (await rpc.call("vcs.createWorktree", { cwd, refName: "main", newRefName, path: null })).worktree.path as string;
const shopTree = await worktree(shop, "feature");
// A repository only since: its place in the task folder is behind the link that stands for `tools`.
const late = makeRepo(path.join(shop, "tools/late"));
const thread = async (id: string, projectId: string, worktreePath: string, branch: string) =>
  rpc.call("orchestration.dispatchCommand", {
    type: "thread.create", commandId: randomUUID(), threadId: id, projectId, title: id, modelSelection,
    runtimeMode: "full-access", interactionMode: "default", branch, worktreePath, createdBy: "user", creationSource: "web",
  });
await thread("t-shop", "shop", shopTree, "feature");
await thread("t-single", "mono", at("somewhere"), "x");

const refusedLayout = await ask("vcs.createWorktree", { cwd: mono, refName: "main", newRefName: "one", path: null });
const [create, remove] = (await rpc.call("workspace.layoutCommands", { projectId: "mono" })).commands;
await rpc.call("workspace.approveLayoutCommands", { projectId: "mono", approvals: [{ kind: "create", command: create.command }] });
const monoTree = await worktree(mono, "two");

const questions: Array<[string, unknown]> = [
  ["workspace.listFolders", { projectId: "shop" }],
  ["workspace.listFolders", { projectId: "mono" }],
  ["workspace.listFolders", { projectId: "missing" }],
  ["workspace.scanFolders", { workspaceRoot: shop }],
  ["workspace.scanFolders", { workspaceRoot: `  ${shop}/services/../  ` }],
  ["workspace.scanFolders", { workspaceRoot: server!.root }],
  ["workspace.scanFolders", { workspaceRoot: at("gone") }],
  ["workspace.scanFolders", { workspaceRoot: path.join(shop, "AGENTS.md") }],
  ["workspace.scanFolders", {}],
  ["workspace.taskFolder", { worktreePath: shopTree }],
  ["workspace.taskFolder", { worktreePath: `${shopTree}/web/src/deep` }],
  ["workspace.taskFolder", { worktreePath: `${shopTree}/../elsewhere` }],
  ["workspace.taskFolder", { worktreePath: monoTree }],
  ["workspace.taskFolder", { worktreePath: shop }],
  ["workspace.taskFolder", { worktreePath: "relative" }],
  ["workspace.layoutCommands", { projectId: "mono" }],
  ["workspace.layoutCommands", { projectId: "shop" }],
  ["workspace.layoutCommands", { projectId: "missing" }],
  ["workspace.approveLayoutCommands", { projectId: "mono", approvals: [] }],
  ["workspace.approveLayoutCommands", { projectId: "mono", approvals: [{ kind: "build", command: "x" }] }],
  ["workspace.approveLayoutCommands", { projectId: "mono", approvals: [{ kind: "create", command: "x".repeat(4097) }] }],
  ["workspace.addTaskFolderRepository", { threadId: "missing", repositoryPath: web }],
  ["workspace.addTaskFolderRepository", { threadId: "t-single", repositoryPath: web }],
  ["workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: web }],
  ["workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: at("never") }],
  ["workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: path.join(shop, "docs") }],
  ["workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: `${shop}/../../etc` }],
];
const answers: unknown[] = [];
for (const [method, payload] of questions) answers.push(await ask(method, payload));

await boot("blood");
for (const [i, [method, payload]] of questions.entries()) check(`${method} ${JSON.stringify(payload).slice(0, 200)}`, answers[i], await ask(method, payload));
// The Blood server changes what both read: approvals and a task folder.
const approvals = [{ kind: "create", command: null }, { kind: "remove", command: remove.command }];
const changed = await ask("workspace.approveLayoutCommands", { projectId: "mono", approvals });
const added = await ask("workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: late });
const folder = await ask("workspace.taskFolder", { worktreePath: shopTree });
// It also makes and removes task folders itself.
const refusedByBlood = await ask("vcs.createWorktree", { cwd: mono, refName: "main", newRefName: "three", path: null });
const bloodTree = (await rpc!.call("vcs.createWorktree", { cwd: shop, refName: "main", newRefName: "by-blood", path: null })).worktree.path as string;
const bloodFolder = (await ask("workspace.taskFolder", { worktreePath: bloodTree })) as any;
const single = ((await rpc!.call("vcs.createWorktree", { cwd: outside, refName: "main", newRefName: "single", path: null })) as any).worktree.path as string;
const gone = (await rpc!.call("vcs.createWorktree", { cwd: shop, refName: "main", newRefName: "gone", path: null })).worktree.path as string;
const removals = [
  await ask("vcs.removeWorktree", { cwd: shop, path: gone, force: true }),
  await ask("vcs.removeWorktree", { cwd: outside, path: single, force: true }),
];

// Sessions that lack a method's scope, and ones that hold just what it asks for.
const guarded: Array<[string, unknown]> = [
  ["workspace.listFolders", { projectId: "mono" }],
  ["workspace.scanFolders", { workspaceRoot: shop }],
  ["workspace.taskFolder", { worktreePath: monoTree }],
  ["workspace.layoutCommands", { projectId: "mono" }],
  ["workspace.addTaskFolderRepository", { threadId: "missing", repositoryPath: web }],
  ["workspace.approveLayoutCommands", { projectId: "mono", approvals: [{ kind: "create", command: create.command }] }],
];
for (const scope of ["filesystem:read", "source-control:write", "source-control:write filesystem:read orchestration:operate"]) {
  const said: unknown[] = [];
  await boot("ts-src", scope);
  for (const [method, payload] of guarded) said.push(await ask(method, payload));
  await boot("blood", scope);
  for (const [i, [method, payload]] of guarded.entries()) check(`${method} with ${scope}`, said[i], await ask(method, payload));
  check(`approving is refused with ${scope}`, (said.at(-1) as any).fail?.requiredPermission, "terminal:operate");
}

await boot("ts-src");
check("approvals written by Blood", await ask("workspace.layoutCommands", { projectId: "mono" }), changed);
check("an approval Blood withdrew refuses", await ask("vcs.createWorktree", { cwd: mono, refName: "main", newRefName: "three", path: null }), {
  fail: { ...(refusedLayout as any).fail },
});
check("a refused layout command", refusedLayout, refusedByBlood);
check("removals by Blood", [{ ok: null }, { ok: null }, false, false], [...removals, fs.existsSync(gone), fs.existsSync(single)]);
check("the folder Blood made", await ask("workspace.taskFolder", { worktreePath: bloodTree }), bloodFolder);
{
  // The same request to the TypeScript server, name and root aside, lays out the same folder.
  const tsTree = await worktree(shop, "by-ts");
  const tsFolder = (await ask("workspace.taskFolder", { worktreePath: tsTree })) as any;
  const plain = (f: any) => {
    const own = f.ok.taskFolder;
    const text = JSON.stringify({ ...own, repositories: own.repositories.toSorted((a: any, b: any) => (a.name < b.name ? -1 : 1)) });
    return JSON.parse(text.replaceAll(own.root, "<root>"));
  };
  check("its layout", plain(tsFolder), plain(bloodFolder));
  const listing = (root: string): string[] =>
    (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((e) => !path.join(e.parentPath, e.name).includes("/.git/"))
      .map((e) => `${path.relative(root, path.join(e.parentPath, e.name))} ${e.isSymbolicLink() ? fs.readlinkSync(path.join(e.parentPath, e.name)) : e.isDirectory() ? "dir" : "file"}`)
      .sort();
  check("its files and links", listing(tsFolder.ok.taskFolder.root), listing(bloodFolder.ok.taskFolder.root));
  check("its branches' base", git(web, "config", "branch.by-ts.t3-merge-base"), git(web, "config", "branch.by-blood.t3-merge-base"));
  check("TypeScript removes the folder Blood made", { ok: null }, await ask("vcs.removeWorktree", { cwd: shop, path: bloodTree, force: true }));
  await rpc!.call("vcs.removeWorktree", { cwd: shop, path: tsTree, force: true });
  check("nothing of it is left", [false, false], [fs.existsSync(bloodTree), git(web, "worktree", "list").includes("by-blood")]);
}
check("the folder Blood extended", await ask("workspace.taskFolder", { worktreePath: shopTree }), folder);
check("its answer is the folder", (added as any).ok, (folder as any).ok?.taskFolder);
check("its branch", git(path.join(shopTree, "tools/late"), "symbolic-ref", "--short", "HEAD"), "feature\n");
check("its links", fs.readlinkSync(path.join(shopTree, "tools/run.sh")), path.join(shop, "tools/run.sh"));
check("a repository is added once", ((await ask("workspace.addTaskFolderRepository", { threadId: "t-shop", repositoryPath: late })) as any).fail?.detail, "late already has a worktree in this thread.");
check("TypeScript removes it", await ask("vcs.removeWorktree", { cwd: shop, path: shopTree, force: true }), { ok: null });
check("nothing is left", [fs.existsSync(shopTree), git(late, "worktree", "list").trim().split("\n").length], [false, 1]);
// Approved by the Blood server, so the TypeScript server runs it.
check("the teardown Blood approved runs", [await ask("vcs.removeWorktree", { cwd: mono, path: monoTree, force: true }), fs.existsSync(`${at("torn")}-1`)], [{ ok: null }, true]);

rpc!.close();
await server!.stop();
removeRoot(server!);
api.stop();
console.log(`folders-cross: ${same} same, ${wrong.length} different`);
for (const line of wrong) console.log(line);
process.exit(wrong.length === 0 ? 0 : 1);
