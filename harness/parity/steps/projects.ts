// Projects beyond the first create: refusals, tracked folders, clones that run, fail and are stopped,
// scratch folders, editors and the HTTP twins. Nothing here needs a thread.
import * as fs from "node:fs";
import * as net from "node:net";

import { sleep } from "../../lib/clock.ts";
import { makeRepo } from "../../lib/server.ts";
import type { Side } from "../core.ts";
import type { Group } from "./index.ts";

const create = (id: string, workspaceRoot: string, more: object = {}) => ({ type: "project.create", commandId: `lc-create-${id}`, projectId: id, title: id, workspaceRoot, ...more });
const update = (id: string, command: string, more: object) => ({ type: "project.update", commandId: `lc-${command}`, projectId: id, ...more });

/** Waits until the project's clone leaves `running`; answers its last snapshot. */
const cloneEnd = async (t: Side, projectId: string) => {
  const rpc = await t.rpc();
  let last: any;
  const request = rpc.request("subscribeProjectClones", {}, (list: any) => {
    last = list.find((c: any) => c.projectId === projectId) ?? last;
  });
  for (let i = 0; i < 200 && (last === undefined || last.phase === "running"); i++) await sleep(50);
  request.interrupt();
  if (last === undefined) return { missing: true };
  // How far a transfer got when it ended depends on the moment.
  const { sequence: _s, detail: _d, stage: _g, percent, ...rest } = last;
  return { ...rest, percent: last.phase === "done" ? percent : null };
};

const script = { id: "test", name: "Test", command: "vp test", icon: "test", runOnWorktreeCreate: false };
const tool = (file: string, body: string) => {
  fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};

export const projectGroups: Group[] = [
  {
    name: "projectLifecycle",
    async run(t) {
      const mutate = (payload: unknown, label: string) => t.call("projects.mutate", payload, { label });
      const root = t.path("lifecycle");
      for (const name of ["a", "docs", "plain"]) fs.mkdirSync(`${root}/${name}`, { recursive: true });
      makeRepo(`${root}/a/inner`);
      fs.symlinkSync(`${root}/docs`, `${root}/alias`);
      fs.symlinkSync(root, `${root}/up`);

      await mutate(create("lc", `${root}/missing`), "root missing");
      await mutate(create("lc", `${root}/new/deep`, { createWorkspaceRootIfMissing: true, scripts: [script] }), "root made, with a script");
      await mutate(create("lc", `${root}/new/deep`, { createWorkspaceRootIfMissing: true }), "same command again");
      await mutate({ ...create("lc", `${root}/plain`), commandId: "lc-other" }, "id taken");
      await mutate(create("lc-bad", `${root}/plain`, { scripts: [{ ...script, id: "Bad Id" }] }), "bad script id");
      await mutate(create("a", ` ${root}/a/../a/ `, { trackedFolders: [{ path: `${root}/docs`, name: "docs" }] }), "tracked and found folders");
      await mutate(update("a", "t1", { trackFolders: [{ path: `${root}/alias`, name: "x" }] }), "tracked twice through a link");
      await mutate(update("a", "t2", { trackFolders: [{ path: "docs", name: "x" }] }), "tracked relative");
      await mutate(update("a", "t3", { trackFolders: [{ path: `${root}/up`, name: "x" }] }), "tracked parent through a link");
      await mutate(update("a", "t4", { trackFolders: [{ path: `${root}/a`, name: "x" }] }), "tracked itself");
      await mutate(update("a", "t5", { trackFolders: [{ path: `${root}/nope`, name: "x" }] }), "tracked missing");
      await mutate(update("a", "t6", { untrackFolders: [`${root}/docs/`] }), "untracked");
      await mutate(update("a", "u1", { projectIcon: { kind: "monogram", text: "abc", color: "red" } }), "monogram too long");
      await mutate(update("a", "u2", { projectIcon: { kind: "emoji", emoji: "🚀" }, archived: true, defaultThreadEnvMode: "worktree", autoPull: true }), "icon, archive and defaults");
      await mutate(update("a", "u3", { projectIcon: null, archived: false, defaultThreadEnvMode: null }), "cleared");
      await mutate(update("a", "u4", { workspaceRoot: `${root}/new/deep` }), "folder of another");
      await mutate(update("a", "u5", { workspaceRoot: `${root}/plain` }), "moved");
      await mutate(update("nope", "u6", { title: "x" }), "update missing");
      await t.call("server.getSettings", {}, { label: "after project defaults", as: "projects.mutate", ignore: ["providerInstances"] });

      // Repository and icon are looked up after the first read; ask until they are there.
      const linked = makeRepo(`${root}/linked`, { "index.html": '<link rel="shortcut&Tab;icon" href="/brand/a&amp;b.svg?v=1">', "public/brand/a&b.svg": "<svg/>" });
      t.git(linked, "remote", "add", "origin", "https://me:secret@github.com/Julius/t3code-fork.git");
      t.git(linked, "remote", "add", "upstream", "git@github.com:T3Tools/t3code.git");
      await mutate(create("linked", linked), "with remotes");
      // A plain read: repeating the create would drop what was looked up each time.
      const list = async () => ((await (await fetch(`${t.server.origin}/api/projects`, { headers: { authorization: `Bearer ${t.token}` } })).json()) as any);
      let all = await list();
      const linkedNow = () => all.projects.find((p: any) => p.id === "linked");
      for (let i = 0; i < 80 && !(linkedNow()?.repositoryIdentity && linkedNow()?.faviconPath); i++) {
        await sleep(100);
        all = await list();
      }
      if (!linkedNow()?.repositoryIdentity || !linkedNow()?.faviconPath) throw new Error("the repository or icon never showed up");
      t.check("projects.mutate", "repository and icon", true, { repositoryIdentity: linkedNow()?.repositoryIdentity, faviconPath: linkedNow()?.faviconPath });

      // Other groups' projects differ with what those groups reached.
      const own = all.projects.filter((p: any) => ["lc", "a", "linked"].includes(p.id)).map(({ updatedAt: _u, ...p }: any) => p);
      t.check("HTTP GET /api/projects", "several", true, { keys: Object.keys(all).sort(), own: own.sort((x: any, y: any) => (x.id < y.id ? -1 : 1)) });
      await t.http("HTTP GET /api/projects", "GET", "/api/projects", { label: "no token" });
      const post = (label: string, json: unknown) => t.http("HTTP POST /api/projects/mutate", "POST", "/api/projects/mutate", { token: t.token, label, json });
      await post("update", update("a", "h1", { title: "over http" }));
      await post("conflict", create("dup", `${root}/plain`));
      await post("undecodable", { type: "project.create" });
      await post("delete", { type: "project.delete", commandId: "lc-h2", projectId: "a" });
      await post("delete again", { type: "project.delete", commandId: "lc-h3", projectId: "a" });
    },
  },
  {
    name: "projectClones",
    async run(t) {
      const source = makeRepo(t.path("clone-source"), { "a.txt": "a\n", "assets/icon.svg": "<svg/>" });
      const clone = (projectId: string, remoteUrl: string | undefined, destinationPath: string, more: object = {}) => ({ projectId, title: projectId, createdAt: "2026-01-01T00:00:00.000Z", remoteUrl, destinationPath, ...more });
      const record = async (id: string, label: string) => t.check("subscribeProjectClones", label, true, await cloneEnd(t, id));

      await t.call("projectClone.start", clone("cl-ok", `file://${source}`, t.path("clones/ok")), { label: "runs" });
      await record("cl-ok", "done");
      await t.call("projects.readFile", { cwd: t.path("clones/ok"), relativePath: "a.txt" }, { as: "projectClone.start", label: "cloned file" });
      await t.call("projectClone.cancel", { projectId: "cl-ok" }, { label: "finished" });
      await t.call("projectClone.start", clone("cl-ok2", `file://${source}`, t.path("clones/ok")), { label: "not empty" });
      await t.call("projectClone.start", clone("cl-x", undefined, t.path("clones/x")), { label: "no url" });

      await t.call("projectClone.start", clone("cl-bad", `file://${t.path("nowhere")}`, t.path("clones/bad")), { label: "fails later" });
      await record("cl-bad", "failed");
      await t.call("projectClone.retry", { projectId: "cl-bad" }, { label: "failed clone" });
      await record("cl-bad", "failed again");
      // The folder's project is adopted by the next clone into it.
      await t.call("projectClone.start", clone("cl-next", `file://${source}`, t.path("clones/bad")), { label: "adopts" });
      await record("cl-bad", "adopted");

      // A host that accepts and never answers keeps a clone running for as long as nobody stops it.
      const sockets = new Set<net.Socket>();
      const silent = net.createServer((s) => void sockets.add(s.on("error", () => {})));
      await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
      const url = `http://me:secret@127.0.0.1:${(silent.address() as net.AddressInfo).port}/x.git?token=secret`;
      try {
        await t.call("projectClone.start", clone("cl-slow", url, t.path("clones/slow")), { label: "hangs, login hidden" });
        // What a second start is told depends on whether git has made its `.git` yet, so wait until it has.
        for (let i = 0; i < 200 && !fs.existsSync(t.path("clones/slow/.git")); i++) await sleep(25);
        await t.call("projectClone.start", clone("cl-slow2", url, t.path("clones/slow")), { label: "folder busy" });
        await t.call("projectClone.retry", { projectId: "cl-slow" }, { label: "running" });
        await t.call("projectClone.cancel", { projectId: "cl-slow" }, { label: "running" });
        await record("cl-slow", "cancelled");
        t.check("projectClone.cancel", "folder left empty", true, { left: fs.readdirSync(t.path("clones/slow")) });
        await t.call("projectClone.retry", { projectId: "cl-slow" }, { label: "cancelled clone" });
        await t.call("projects.mutate", { type: "project.delete", commandId: "cl-del", projectId: "cl-slow" }, { label: "while cloning" });
        await t.call("projectClone.cancel", { projectId: "cl-slow" }, { label: "after its project went" });
      } finally {
        for (const s of sockets) s.destroy();
        silent.close();
      }
    },
  },
  {
    name: "editors",
    async run(t) {
      const log = t.path("editor.log");
      const bin = `${t.server.home}/.local/bin`;
      tool(`${bin}/codium`, `printf '%s\\n' "$*" >> '${log}'`);
      tool(`${bin}/idea`, `printf '%s\\n' "$*" >> '${log}'`);
      fs.mkdirSync(t.path("ed/build:2026"), { recursive: true });
      t.write(t.path("ed/f.ts"), "x");
      const open = async (label: string, payload: object) => {
        const before = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
        await t.call("shell.openInEditor", payload, { label });
        let after = before;
        for (let i = 0; i < 60 && after === before; i++) {
          await sleep(25);
          after = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
        }
        t.check("shell.openInEditor", `${label}: arguments`, true, { args: after.slice(before.length).replaceAll(t.root, "<root>") });
      };
      await open("file at a position", { editor: "vscodium", cwd: `${t.path("ed/f.ts")}:3:7` });
      await open("folder with a colon", { editor: "vscodium", cwd: t.path("ed/build:2026") });
      await open("exact path", { editor: "vscodium", cwd: t.path("ed/f.ts"), position: { line: 4 } });
      await open("home path in a JetBrains IDE", { editor: "idea", cwd: "~/n/a.ts:5:2", projectRoot: "~/n" });
      await open("not installed", { editor: "webstorm", cwd: t.path("ed/f.ts") });
      await open("no file manager", { editor: "file-manager", cwd: t.path("ed"), reveal: true });
    },
  },
];
