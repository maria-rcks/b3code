// Pull requests, issues, source control and cloning, against the fake GitHub.
import type { Group } from "./index.ts";

export const forgeGroups: Group[] = [
  {
    name: "pullRequests",
    async run(t) {
      const { id: projectId, dir } = await t.forgeProject();
      await t.call("vcs.refreshStatus", { cwd: dir }, { as: "vcs.refreshStatus", label: "with PR", shape: true });
      const listed = await t.call("pullRequests.list", { state: "open", projectId }, { ignore: ["updatedAt", "createdAt", "fetchedAt", "staleAt"], sort: true });
      const row = listed?.entries?.find((e: any) => e.number === 1);
      const ref = { projectId, host: row?.host ?? t.forge.host, repository: row?.repository ?? "bench/project", number: 1 };
      // The fake's clock and CI move by the minute, so detail reads compare by shape.
      const shaped = { shape: true };
      for (const method of ["summary", "routing", "stack", "linkedThreads", "detail", "preview", "checks", "activity", "reviewGuide", "filesViewed", "changeBreakdown", "reviewerCandidates", "labelCandidates"])
        await t.call(`pullRequests.${method}`, ref, shaped);
      await t.call("pullRequests.listStats", { refs: [ref] }, shaped);
      await t.call("pullRequests.filterOptions", { kind: "labels", projectId }, shaped);
      await t.call("pullRequests.routingIdentity", { host: ref.host }, shaped);
      await t.call("pullRequests.detail", { ...ref, number: 99 }, { label: "missing" });
      await t.call("pullRequests.threadComments", { ...ref, threadId: "nope", cursor: "c" }, shaped);
      await t.call("pullRequests.diffFileContents", { ...ref, changeType: "change", oldPath: "FEATURE.md", newPath: "FEATURE.md" }, shaped);
      await t.call("pullRequests.setFilesViewed", { ...ref, files: [{ path: "src/module0.ts", viewed: true }] }, shaped);
      await t.call("pullRequests.comment", { ...ref, body: "hello" }, shaped);
      await t.call("pullRequests.updateComment", { ...ref, commentId: "nope", kind: "issue-comment", body: "x" }, shaped);
      await t.call("pullRequests.update", { ...ref, title: "New title" }, shaped);
      await t.call("pullRequests.submitReview", { ...ref, verdict: "comment", body: "looks fine", comments: [] }, shaped);
      await t.call("pullRequests.replyToThread", { ...ref, threadId: "nope", body: "x" }, shaped);
      await t.call("pullRequests.setThreadResolution", { ...ref, threadId: "nope", resolved: true }, shaped);
      await t.call("pullRequests.setReaction", { ...ref, content: "heart", reacted: true }, shaped);
      await t.call("pullRequests.requestReviewers", { ...ref, reviewers: [{ id: "U_bench", kind: "user" }], requested: true }, shaped);
      await t.call("pullRequests.setLabels", { ...ref, labels: ["bug"], applied: true }, shaped);
      await t.call("pullRequests.runAction", { ...ref, action: "draft" }, shaped);
      await t.call("pullRequests.generateReviewGuide", ref, shaped);
      await t.call("pullRequests.reportState", { reference: ref, state: "open" });
      await t.stream("pullRequests.subscribeRefreshes", {}, {});
      await t.stream("pullRequests.subscribeLinkedThreadRefreshes", {}, {});
      await t.call("pullRequests.invalidate", { reference: ref });
      await t.http("HTTP POST /api/pull-requests/diff", "POST", "/api/pull-requests/diff", { token: t.token, json: ref, shape: true });
    },
  },
  {
    name: "issues",
    async run(t) {
      const { id: projectId } = await t.forgeProject();
      const at = { projectId, tracker: "github", host: t.forge.host, scope: "bench/project" };
      const shaped = { shape: true };
      await t.call("issueTrackers.list", {}, shaped);
      await t.call("issueTrackers.connect", { tracker: "nope", token: null }, shaped);
      await t.call("issueTrackers.bindProject", { projectId, binding: null }, shaped);
      await t.call("issues.list", { state: "open", projectId }, shaped);
      await t.call("issues.detail", { ...at, key: "1" }, shaped);
      await t.call("issues.comments", { ...at, key: "1", cursor: "c" }, shaped);
      await t.call("issues.templates", at, shaped);
      await t.call("issues.candidates", at, shaped);
      await t.call("issues.create", { ...at, title: "t", body: "b", labels: [], assignees: [] }, shaped);
      await t.call("issues.comment", { ...at, key: "1", body: "b" }, shaped);
      await t.call("issues.update", { ...at, key: "1", title: "t" }, shaped);
      await t.call("issues.setState", { ...at, key: "1", state: "closed" }, shaped);
      await t.call("issues.setState", { ...at, key: "1", state: "Completed" }, { label: "to a status", ...shaped });
      await t.call("issues.react", { ...at, key: "1", content: "heart", reacted: true }, shaped);
      await t.call("issues.linkedThreads", { tracker: "github", host: t.forge.host, scope: "bench/project", key: "1" }, shaped);
    },
  },
  {
    name: "sourceControl",
    async run(t) {
      const at = { provider: "github", host: t.forge.host };
      const repo = { ...at, repository: "bench/project" };
      const shaped = { shape: true };
      await t.call("sourceControl.lookupRepository", { provider: "github", repository: "bench/project" }, shaped);
      await t.call("sourceControl.lookupRepository", { provider: "github", repository: "bench.test/bench/project" }, { label: "on the host", ...shaped });
      await t.call("sourceControl.signInStart", { provider: "nope", host: "x" });
      await t.call("sourceControl.signInWait", at);
      await t.call("sourceControl.signInCancel", at);
      await t.call("sourceControl.appAccess", repo, shaped);
      await t.call("sourceControl.starred", repo, shaped);
      await t.call("sourceControl.star", repo, shaped);
      await t.call("sourceControl.publishRepository", { cwd: t.path("nope"), provider: "github", repository: "bench/x", visibility: "private" });
      t.git(t.root, "init", "-q", "-b", "main", t.path("unpublished"));
      await t.call("sourceControl.publishRepository", { cwd: t.path("unpublished"), provider: "github", repository: "bench.test/bench/new", visibility: "private" }, { label: "no commits yet", ...shaped });
      await t.call("sourceControl.cloneRepository", { remoteUrl: t.path("vcs-none.git"), destinationPath: t.path("clone-missing") }, { label: "missing source" });
      t.git(t.root, "clone", "-q", "--bare", t.project, t.path("source.git"));
      await t.call("sourceControl.cloneRepository", { remoteUrl: t.path("source.git"), destinationPath: t.path("cloned") });
      await t.stream("subscribeProjectClones", {}, {});
      await t.call("projectClone.start", { projectId: "clone-project", title: "c", createdAt: "2026-01-01T00:00:00.000Z", remoteUrl: t.path("source.git"), destinationPath: t.path("cloned2") });
      // A clone of a local folder ends within milliseconds or not yet, on either server; let it end.
      await new Promise((done) => setTimeout(done, 2_000));
      await t.stream("subscribeProjectClones", {}, { label: "after start", shape: true });
      await t.call("projectClone.cancel", { projectId: "clone-project" });
      await t.call("projectClone.retry", { projectId: "nope" });
    },
  },
];
