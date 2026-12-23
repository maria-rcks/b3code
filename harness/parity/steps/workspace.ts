import * as path from "node:path";
// Files, git, terminals, previews and assets, on real temporary repositories.
import * as fs from "node:fs";

import { makeRepo } from "../../lib/server.ts";
import type { Group } from "./index.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export const workspaceGroups: Group[] = [
  {
    name: "projects",
    async run(t) {
      const cwd = makeRepo(t.path("files"), {
        "README.md": "# files\nhello needle\n",
        "src/a.ts": "export const needle = 1;\n",
        "src/b.ts": "export const Needle = 2;\n",
        ".gitignore": "ignored/\n",
      });
      t.write(t.path("files", "ignored/x.txt"), "x\n");
      const projectId = "harness-project";
      // Writes and reviews are refused outside a registered workspace.
      await t.call("projects.mutate", { type: "project.create", commandId: "p1", projectId, title: "files", workspaceRoot: cwd });
      await t.call("projects.listEntries", { cwd }, { sort: true });
      await t.call("projects.listEntries", { cwd, directoryPath: "src" }, { label: "subdir", sort: true });
      await t.call("projects.listIgnoredFiles", { cwd }, { sort: true });
      await t.call("projects.readFile", { cwd, relativePath: "README.md" });
      await t.call("projects.readFile", { cwd, relativePath: "nope.txt" }, { label: "missing" });
      await t.call("projects.readFile", { cwd, relativePath: "nope.txt", allowMissing: true }, { label: "allow missing" });
      await t.call("projects.readFile", { cwd, relativePath: "../../etc/passwd" }, { label: "escape" });
      await t.call("projects.writeFile", { cwd, relativePath: "new/file.txt", contents: "written\n" });
      await t.call("projects.readFile", { cwd, relativePath: "new/file.txt" }, { label: "read back" });
      await t.call("projects.writeFile", { cwd, relativePath: "../escape.txt", contents: "x" }, { label: "escape" });
      await t.call("projects.searchContents", { cwd, query: "needle", limit: 20, caseSensitive: false, wholeWord: false, useRegex: false }, { sort: true });
      await t.call("projects.searchContents", { cwd, query: "Need.e", limit: 20, caseSensitive: true, wholeWord: false, useRegex: true }, { sort: true, label: "regex" });
      await t.call("projects.searchEntries", { cwd, query: "a.ts", limit: 20 });

      await t.call("projects.mutate", { type: "project.update", commandId: "p2", projectId, title: "renamed", pinned: true }, { label: "update" });
      await t.call("projects.mutate", { type: "project.create", commandId: "p3", projectId: "dup", title: "dup", workspaceRoot: cwd }, { label: "duplicate root" });
      await t.call("workspace.listFolders", { projectId }, {});
      await t.call("workspace.scanFolders", { workspaceRoot: cwd }, {});
      await t.call("workspace.layoutCommands", { projectId });
      await t.call("workspace.approveLayoutCommands", { projectId, approvals: [] });
      await t.call("workspace.taskFolder", { worktreePath: cwd });
      await t.call("workspace.addTaskFolderRepository", { threadId: "nope", repositoryPath: cwd });
      await t.call("agentSessions.scan", {}, { shape: true });
      await t.call("agentSessions.import", { projectId }, { shape: true });
      await t.call("shell.openInEditor", { cwd, editor: "zed" });
      await t.call("projects.mutate", { type: "project.delete", commandId: "p4", projectId, force: true }, { label: "delete" });
      await t.call("projects.mutate", { type: "project.delete", commandId: "p5", projectId: "nope" }, { label: "delete missing" });
      await t.call("projects.ensureScratch", {});
      await t.call("projects.createNew", { name: "made-by-harness" });
      await t.call("projects.createFromThread", { threadId: "nope" });
      await t.call("threads.moveWorkspace", { threadId: "nope", target: { type: "scratch" } });
    },
  },
  {
    name: "workspace folders",
    async run(t) {
      const root = t.path("wrapper");
      makeRepo(t.path("wrapper", "services/api"));
      const web = makeRepo(t.path("wrapper", "web"));
      makeRepo(t.path("wrapper", "vendor/big"));
      t.write(t.path("wrapper", "docs/x.md"), "x\n");
      t.write(t.path("wrapper", "team.code-workspace"), '{ // ours\n "folders": [{ "path": "docs", "name": " Docs " }, { "path": "gone" }, { "path": "." }], }');
      const layout = { create: "exit 0", remove: "exit 0" };
      t.write(t.path("wrapper", "t3.json"), JSON.stringify({ ignoreRepositories: ["vendor/big"], worktreeLayout: layout }));
      await t.call("workspace.scanFolders", { workspaceRoot: ` ${root}/ ` }, { label: "wrapper" });
      await t.call("workspace.scanFolders", { workspaceRoot: t.path("wrapper", "gone") }, { label: "missing" });
      await t.call("workspace.taskFolder", { worktreePath: "relative" }, { label: "relative" });
      await t.call("workspace.listFolders", { projectId: "nope" }, { label: "missing project" });
      await t.call("workspace.layoutCommands", { projectId: "nope" }, { label: "missing project" });
      const projectId = "harness-wrapper";
      await t.call("projects.mutate", { type: "project.create", commandId: "w1", projectId, title: "wrapper", workspaceRoot: root });
      await t.call("workspace.listFolders", { projectId }, { label: "wrapper" });
      await t.call("workspace.layoutCommands", { projectId }, { label: "unapproved" });
      await t.call("workspace.approveLayoutCommands", { projectId, approvals: [{ kind: "create", command: layout.create }, { kind: "remove", command: "exit 1" }] }, { label: "one of two" });
      await t.call("workspace.approveLayoutCommands", { projectId, approvals: [{ kind: "create", command: null }] }, { label: "withdrawn" });
      await t.call("workspace.addTaskFolderRepository", { threadId: "nope", repositoryPath: web }, { label: "no thread" });
    },
  },
  {
    name: "filesystem",
    async run(t) {
      t.write(t.path("browse", "one", "f.txt"), "x");
      t.write(t.path("browse", "two.txt"), "xx");
      await t.call("filesystem.browse", { partialPath: `${t.path("browse")}/` });
      await t.call("filesystem.browse", { partialPath: "~/" }, { label: "home", shape: true });
      await t.call("filesystem.browse", { partialPath: "./relative" }, { label: "relative without cwd" });
      await t.call("filesystem.getMetadata", { paths: [t.path("browse", "two.txt"), t.path("browse", "one"), t.path("nope")] }, { ignore: ["mtimeMs", "modifiedAt"] });
    },
  },
  {
    name: "vcs",
    async run(t) {
      const cwd = makeRepo(t.path("vcs"), { "a.txt": "one\ntwo\n" });
      const remote = t.path("vcs-remote.git");
      t.git(t.root, "init", "-q", "--bare", "-b", "main", remote);
      t.git(cwd, "remote", "add", "origin", remote);
      t.git(cwd, "push", "-qu", "origin", "main");
      await t.call("projects.mutate", { type: "project.create", commandId: "v1", projectId: "vcs-project", title: "vcs", workspaceRoot: cwd });
      await t.call("vcs.refreshStatus", { cwd }, { ignore: ["refsDigest"] });
      await t.stream("subscribeVcsStatus", { cwd }, { ignore: ["refsDigest"] });
      await t.stream("subscribeVcsBranch", { cwd }, {});
      await t.call("vcs.refreshBranch", { cwd }, { ignore: ["refsDigest"] });
      await t.call("vcs.listRefs", { cwd });
      await t.call("vcs.createRef", { cwd, refName: "side" });
      await t.call("vcs.createRef", { cwd, refName: "side" }, { label: "duplicate" });
      await t.call("vcs.switchRef", { cwd, refName: "side" });
      await t.call("vcs.switchRef", { cwd, refName: "nope" }, { label: "missing" });
      await t.call("vcs.listRefs", { cwd, query: "si", refKind: "local" }, { label: "query" });
      await t.call("vcs.switchRef", { cwd, refName: "main" }, { label: "back" });
      const tree = await t.call("vcs.createWorktree", { cwd, refName: "main", newRefName: "wt", path: null });
      if (tree?.worktree?.path) await t.call("vcs.removeWorktree", { cwd, path: tree.worktree.path });
      await t.call("vcs.removeWorktree", { cwd, path: t.path("nope") }, { label: "missing" });
      await t.call("vcs.pull", { cwd });
      const bare = t.path("plain");
      fs.mkdirSync(bare);
      await t.call("vcs.refreshStatus", { cwd: bare }, { label: "not a repo", ignore: ["refsDigest"] });
      await t.call("vcs.init", { cwd: bare });
      await t.call("vcs.refreshStatus", { cwd: bare }, { label: "after init", ignore: ["refsDigest"] });

      t.write(t.path("vcs", "a.txt"), "one\nTWO\n");
      t.write(t.path("vcs", "new.txt"), "new\n");
      await t.call("vcs.refreshStatus", { cwd }, { label: "dirty", ignore: ["refsDigest"] });
      await t.call("review.getDiffPreview", { cwd }, { ignore: ["generatedAt"] });
      await t.call("review.getDiffFileContents", { cwd, sourceKind: "working-tree", changeType: "change", baseRef: "HEAD", headRef: null, oldPath: "a.txt", newPath: "a.txt" });
      // A commit can take seconds between two events, so wait for the end rather than for quiet.
      const acted = (item: any) => item.kind === "action_finished" || item.kind === "action_failed";
      await t.stream("git.runStackedAction", { actionId: "a1", cwd, action: "commit", commitMessage: "harness commit", featureBranch: false }, { until: acted, ignore: ["timestamp", "durationMs", "elapsedMs"] });
      await t.call("review.getBranchCommits", { cwd, baseRef: "origin/main" }, { ignore: ["authoredAt", "committedAt", "relativeDate"] });
      await t.stream("git.runStackedAction", { actionId: "a2", cwd, action: "push" }, { until: acted, ignore: ["timestamp", "durationMs", "elapsedMs"], label: "push" });
    },
  },
  {
    // Review reads are bound to the server's folder and its projects; this repository is inside the
    // server's folder, so it answers without the orchestrator.
    name: "review-bound",
    async run(t) {
      const cwd = makeRepo(path.join(t.project, "review-bound"), { "a.txt": "one\ntwo\n", "b.txt": "keep\nsame\nlines\nhere\n" });
      t.git(cwd, "checkout", "-qb", "feature");
      t.write(path.join(cwd, "c.txt"), "c\n");
      t.git(cwd, "add", "c.txt");
      t.git(cwd, "commit", "-qm", "add c");
      t.git(cwd, "mv", "b.txt", "moved.txt");
      t.write(path.join(cwd, "a.txt"), "one\nTWO\n");
      t.write(path.join(cwd, "new.txt"), "new\n");
      fs.writeFileSync(path.join(cwd, "bin.dat"), Buffer.from([0, 1, 2, 3]));
      const at = { ignore: ["generatedAt"] };
      await t.call("review.getDiffPreview", { cwd }, at);
      await t.call("review.getDiffPreview", { cwd, sourceKind: "working-tree", metadataOnly: true }, { ...at, label: "metadata" });
      await t.call("review.getDiffPreview", { cwd, file: { path: "moved.txt", previousPath: "b.txt", sourceKind: "working-tree", changeType: "rename-pure" } }, { ...at, label: "one file" });
      await t.call("review.getDiffPreview", { cwd, baseRef: "main", ignoreWhitespace: true }, { ...at, label: "against main" });
      await t.call("review.getBranchCommits", { cwd }, { ignore: ["committedAt", "sha"] });
      await t.call("review.getDiffFileContents", { cwd, sourceKind: "branch-range", changeType: "new", baseRef: "main", headRef: null, oldPath: "c.txt", newPath: "c.txt" });
      await t.call("review.getDiffFileContents", { cwd, sourceKind: "working-tree", changeType: "new", baseRef: "HEAD", headRef: null, oldPath: "bin.dat", newPath: "bin.dat" }, { label: "binary" });
      await t.call("review.getDiffFileContents", { cwd, sourceKind: "working-tree", changeType: "change", baseRef: "HEAD", headRef: null, oldPath: "a.txt", newPath: "../../outside" }, { label: "outside" });
    },
  },
  {
    name: "git",
    async run(t) {
      const forge = await t.forgeProject();
      await t.call("git.resolvePullRequest", { cwd: forge.dir, reference: "1" });
      await t.call("git.resolvePullRequest", { cwd: forge.dir, reference: "99" }, { label: "missing" });
      await t.call("git.preparePullRequestThread", { cwd: forge.dir, reference: "1", mode: "local" });
    },
  },
  {
    name: "terminal",
    async run(t) {
      const at = { threadId: "term-thread", terminalId: "default" };
      const volatile = { ignore: ["pid", "updatedAt", "history", "data", "sequence", "label", "createdAt"] };
      await t.call("terminal.open", { ...at, cwd: t.project, cols: 80, rows: 24 }, volatile);
      let output = "";
      await t.stream("terminal.attach", { ...at }, {
        shape: true,
        timeoutMs: 8000,
        during: () => t.call("terminal.write", { ...at, data: "echo answer-$((6*7))\n" }),
        until: (item) => (output += item.data ?? item.snapshot?.history ?? "").includes("answer-42"),
      });
      t.check("terminal.attach", "shell ran the command", output.includes("answer-42"));
      await t.stream("terminal.observe", { ...at }, { shape: true });
      await t.stream("subscribeTerminalMetadata", {}, { shape: true });
      await t.call("terminal.resize", { ...at, cols: 100, rows: 30 });
      await t.call("terminal.clear", at);
      await t.call("terminal.close", { ...at, deleteHistory: true });
      await t.call("terminal.write", { ...at, data: "x" }, { label: "closed" });
      await t.call("terminal.open", { ...at, terminalId: "t2", cwd: t.path("nope") }, { label: "bad cwd" });
    },
  },
  {
    name: "preview",
    async run(t) {
      const threadId = "preview-thread";
      await t.call("preview.list", { threadId }, { shape: true });
      const tab = await t.call("preview.open", { threadId, url: "http://127.0.0.1:1", runtime: "desktop" }, { shape: true });
      const tabId = tab?.tabId ?? "nope";
      await t.call("preview.reportStatus", { threadId, tabId, navStatus: { _tag: "Idle" }, canGoBack: false, canGoForward: false });
      await t.call("preview.resize", { threadId, tabId, viewport: { _tag: "freeform", width: 800, height: 600 } }, { shape: true });
      await t.call("preview.adjust", { threadId, tabId, colorScheme: "dark" }, { shape: true });
      await t.call("preview.reportProfiles", { profiles: [], defaultProfileId: "default" });
      await t.call("preview.clearProfile", { profileId: "nope" });
      await t.stream("subscribePreviewEvents", {}, {});
      await t.call("preview.close", { threadId, tabId });
      await t.call("preview.stopLocalServer", { pid: 999_999, port: 1 });
    },
  },
  {
    name: "assets",
    async run(t) {
      const thread = await t.thread();
      t.write(t.path("project", "asset.png"), Buffer.from(png, "base64"));
      for (const resource of [
        { _tag: "workspace-file", threadId: thread.id, path: "asset.png" },
        { _tag: "project-favicon", cwd: t.project },
      ]) {
        const made = await t.call("assets.createUrl", { resource }, { label: resource._tag, ignore: ["relativeUrl", "expiresAt"] });
        if (made?.relativeUrl) await t.http("HTTP GET /api/assets/*", "GET", made.relativeUrl, { label: resource._tag, ignore: ["expires"] });
      }
      await t.call("assets.createUrl", { resource: { _tag: "workspace-file", threadId: thread.id, path: "../../etc/passwd" } }, { label: "escape" });
      await t.call("assets.persistChatAttachments", {
        threadId: thread.id,
        messageId: "attach-message",
        attachments: [{ type: "image", name: "p.png", mimeType: "image/png", sizeBytes: 70, dataUrl: `data:image/png;base64,${png}` }],
      });
      const bytes = Buffer.from("attachment body\n");
      const upload = await t.call("attachments.createUploadUrl", { type: "file", name: "a.txt", mimeType: "text/plain", sizeBytes: bytes.length }, { ignore: ["relativeUrl", "expiresAt", "attachmentId", "id"] });
      if (upload?.relativeUrl) await t.http("HTTP POST /api/attachments/upload/*", "POST", upload.relativeUrl, { body: bytes, headers: { "content-type": "text/plain" }, ignore: ["id", "attachmentId"] });
      await t.call("attachments.delete", { attachmentId: upload?.attachmentId ?? "nope" });
      await t.call("attachments.delete", { attachmentId: "nope" }, { label: "missing" });
    },
  },
];
