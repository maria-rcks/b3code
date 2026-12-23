// The writes, in order: each really succeeds on the TypeScript server unless its label says "refused".
export type Step = [label: string, method: string, payload: (ref: any) => object];

const issue = (key: string, more: object = {}) => (r: any) => ({ projectId: r.projectId, tracker: "github", host: r.host, scope: r.scope, key, ...more });
const scope = (more: object = {}) => (r: any) => ({ projectId: r.projectId, tracker: "github", host: r.host, scope: r.scope, ...more });
const pull = (number: number, more: object = {}) => (r: any) => ({ projectId: r.projectId, host: r.host, repository: r.scope, number, ...more });
const run = (number: number, action: string, more: object = {}) => pull(number, { action, ...more });
const oid = (n: number) => String(n).repeat(40);

export const issueSteps: Step[] = [
  ["list", "issues.list", (r) => ({ state: "open", projectId: r.projectId })],
  ["list assigned with filters", "issues.list", (r) => ({ state: "all", projectId: r.projectId, involvement: "assigned", labels: ['needs "x"'], assignee: "ana", sort: "created", query: "lost  focus", limit: 5 })],
  ["detail", "issues.detail", issue("1")],
  ["detail of nothing, refused", "issues.detail", issue("404")],
  ["comments", "issues.comments", issue("1", { cursor: "c" })],
  ["templates", "issues.templates", scope()],
  ["candidates", "issues.candidates", scope({ query: "a" })],
  ["create", "issues.create", scope({ title: "New", body: "Words", labels: ["bug"], assignees: ["bo"] })],
  ["comment", "issues.comment", issue("1", { body: "hello" })],
  ["empty comment, refused", "issues.comment", issue("1", { body: "  " })],
  ["comment on nothing, refused", "issues.comment", issue("404", { body: "x" })],
  ["update words", "issues.update", issue("1", { title: "Renamed", body: "Edited" })],
  ["update labels", "issues.update", issue("1", { labels: ["docs"], assignees: ["ana", "bo"] })],
  ["update labels without access, refused", "issues.update", issue("1", { labels: ["denied"] })],
  ["update nothing, refused", "issues.update", issue("1")],
  ["react", "issues.react", issue("1", { content: "heart", reacted: true })],
  ["react to a comment", "issues.react", issue("1", { subjectId: "IC_1", content: "thumbs-up", reacted: true })],
  ["react to a foreign comment, refused", "issues.react", issue("1", { subjectId: "IC_pr", content: "heart", reacted: true })],
  ["take a reaction back", "issues.react", issue("1", { content: "heart", reacted: false })],
  ["detail after writes", "issues.detail", issue("1")],
  ["move to a status", "issues.setState", issue("1", { state: "Shipped" })],
  ["close as completed", "issues.setState", issue("2", { state: "Completed" })],
  ["close as a duplicate", "issues.setState", issue("2", { state: "Twin" })],
  ["change why it closed", "issues.setState", issue("2", { state: "Not planned" })],
  ["reopen", "issues.setState", issue("2", { state: "Open" })],
  ["write outside the project, refused", "issues.comment", (r) => ({ ...issue("1", { body: "x" })(r), scope: "other/place" })],
  ["read outside the project", "issues.detail", (r) => ({ ...issue("2")(r), scope: "other/place" })],
  ["detail at the end", "issues.detail", issue("2", { refresh: true })],
];

const heads = (...numbers: number[]) => numbers.map((number) => ({ number, headSha: oid(number) }));

export const pullSteps: Step[] = [
  ["detail", "pullRequests.detail", pull(1)],
  ["comment", "pullRequests.comment", pull(1, { body: "hello" })],
  ["edit a comment", "pullRequests.updateComment", pull(1, { commentId: "IC_pr", kind: "issue-comment", body: "x" })],
  ["edit a review comment", "pullRequests.updateComment", pull(1, { commentId: "RC_pr", kind: "review-comment", body: "x" })],
  ["edit a foreign comment, refused", "pullRequests.updateComment", pull(1, { commentId: "T_other", kind: "issue-comment", body: "x" })],
  ["rename", "pullRequests.update", pull(1, { title: "New title", body: "New body" })],
  ["maintainer edits", "pullRequests.update", pull(1, { maintainerCanModify: false })],
  ["review", "pullRequests.submitReview", pull(1, { verdict: "comment", body: "fine", comments: [
    { path: "a.ts", position: { kind: "added", newLine: 9 }, startPosition: { kind: "added", newLine: 5 }, body: "range" },
    { path: "b.ts", position: { kind: "context", oldLine: 3, newLine: 4, side: "left" }, body: "line" },
  ] })],
  ["reply", "pullRequests.replyToThread", pull(1, { threadId: "T_1", body: "ok" })],
  ["reply elsewhere, refused", "pullRequests.replyToThread", pull(1, { threadId: "T_other", body: "ok" })],
  ["resolve", "pullRequests.setThreadResolution", pull(1, { threadId: "T_1", resolved: true })],
  ["unresolve", "pullRequests.setThreadResolution", pull(1, { threadId: "T_1", resolved: false })],
  ["react", "pullRequests.setReaction", pull(1, { content: "heart", reacted: true })],
  ["react to a remark", "pullRequests.setReaction", pull(1, { subjectId: "IC_pr", content: "eyes", reacted: false })],
  ["request reviewers", "pullRequests.requestReviewers", pull(1, { reviewers: [{ id: "ana", kind: "user" }, { id: "core", kind: "team" }], requested: true })],
  ["withdraw a reviewer", "pullRequests.requestReviewers", pull(1, { reviewers: [{ id: "ana", kind: "user" }], requested: false })],
  ["reviewer candidates", "pullRequests.reviewerCandidates", pull(1)],
  ["reviewer candidates by name", "pullRequests.reviewerCandidates", pull(1, { query: "an" })],
  ["add labels", "pullRequests.setLabels", pull(1, { labels: ["docs", "needs / help"], applied: true })],
  ["remove labels", "pullRequests.setLabels", pull(1, { labels: ["docs", "needs / help"], applied: false })],
  ["label candidates", "pullRequests.labelCandidates", pull(1)],
  ["label options", "pullRequests.filterOptions", (r) => ({ kind: "labels", projectId: r.projectId })],
  ["author options", "pullRequests.filterOptions", (r) => ({ kind: "authors", projectId: r.projectId, query: "a" })],
  ["view files", "pullRequests.setFilesViewed", pull(1, { files: [{ path: "a.ts", viewed: true }, { path: "b.ts", viewed: false }, { path: "a.ts", viewed: true }] })],
  ["draft", "pullRequests.runAction", run(1, "draft")],
  ["ready", "pullRequests.runAction", run(1, "ready")],
  ["close", "pullRequests.runAction", run(1, "close")],
  ["reopen", "pullRequests.runAction", run(1, "reopen")],
  ["update the branch", "pullRequests.runAction", run(1, "update-branch", { updateMethod: "rebase" })],
  ["update a current branch", "pullRequests.runAction", run(1, "update-branch")],
  ["auto-merge while blocked", "pullRequests.runAction", run(4, "enable-auto-merge", { mergeMethod: "squash" })],
  ["stop auto-merge", "pullRequests.runAction", run(4, "disable-auto-merge")],
  ["merge through the queue", "pullRequests.runAction", run(3, "merge", { mergeMethod: "merge" })],
  ["merge", "pullRequests.runAction", run(1, "merge", { mergeMethod: "squash", expectedHeadSha: oid(1) })],
  ["revert", "pullRequests.runAction", run(2, "revert")],
  ["delete the branch", "pullRequests.runAction", run(2, "delete-branch")],
  ["delete an open branch, refused", "pullRequests.runAction", run(4, "delete-branch")],
  ["approve workflows", "pullRequests.runAction", run(7, "approve-workflows")],
  ["a stale stack, refused", "pullRequests.runAction", run(6, "merge", { stackNumber: 3, expectedStackHeads: heads(6) })],
  ["arm a stack", "pullRequests.runAction", run(6, "enable-auto-merge", { stackNumber: 3, expectedStackHeads: heads(5, 6), mergeMethod: "squash" })],
  ["disarm a stack", "pullRequests.runAction", run(6, "disable-auto-merge", { stackNumber: 3 })],
  ["merge a stack", "pullRequests.runAction", run(6, "merge", { stackNumber: 3, expectedStackHeads: heads(5, 6), mergeMethod: "squash" })],
];

export const sourceSteps: Step[] = [
  ["look up", "sourceControl.lookupRepository", (r) => ({ provider: "github", repository: r.host === "github.com" ? "acme/web" : "bench.test/bench/project" })],
  ["look up nothing, refused", "sourceControl.lookupRepository", () => ({ provider: "github", repository: "acme/missing" })],
  ["not starred", "sourceControl.starred", (r) => ({ provider: "github", host: r.host, repository: r.scope })],
  ["star", "sourceControl.star", (r) => ({ provider: "github", host: r.host, repository: r.scope })],
  ["starred", "sourceControl.starred", (r) => ({ provider: "github", host: r.host, repository: r.scope })],
  ["app access", "sourceControl.appAccess", (r) => ({ provider: "github", host: r.host, repository: r.scope })],
  ["discovery", "server.discoverSourceControl", () => ({})],
  ["sign in", "sourceControl.signInStart", (r) => ({ provider: "github", host: r.host })],
  ["sign-in finishes", "sourceControl.signInWait", (r) => ({ provider: "github", host: r.host })],
  ["cancel nothing", "sourceControl.signInCancel", (r) => ({ provider: "github", host: r.host })],
];
