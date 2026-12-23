// Writes cases.json: node cases.mjs > cases.json
const HOST = "source.tanstack.com";
const HEAD = "c".repeat(40);
const BASE = "b".repeat(40);
const env = { SRC_TOKEN: "tsp_env" };
const at = { host: HOST, repository: "acme/web" };
const REMOTE = "git init -q . && git remote add origin https://source.tanstack.com/@acme/web.git";
const cases = [];
/** Requests TypeScript sends at once come in either order. */
const add = (name, op, args, replies = [], more = {}) => cases.push({ name, op, args, env, replies, unordered: true, ...more });
const on = (path, body, more = {}) => ({ when: { match: `/api/v1${path}`, ...(more.method ? { method: more.method } : {}) }, body, ...more });

const pull = (more = {}) => ({
  number: 42, title: "Fix the thing", state: "open", draft: false, author: "bob", labels: ["bug", "p1"], head: "refs/heads/fix/thing", createdAt: 1_795_239_489_187,
  body: "Because.", base: "main", headRepo: "acme/web", headSha: HEAD, baseSha: BASE, mergeCommitSha: null, mergedAt: null, mergedBy: null, mergeable: true, changedFiles: 3,
  changedLines: null, reviewRequests: ["carol"], autoMerge: null, locked: false, htmlUrl: `https://${HOST}/@acme/web/pull/42`, ...more,
});
const PRIVATE = { visibility: "private", head: "acme:fix/thing", headRepo: "acme/web.private", body: null, mergeable: null, changedFiles: null };
const row = (number, state, createdAt, more = {}) => ({ number, title: `Pull ${number}`, state, draft: false, author: "alice", head: `b${number}`, createdAt, ...more });
const FILES = {
  baseSha: BASE, headSha: HEAD, mergeBaseSha: BASE, available: true, truncated: false,
  files: [
    { path: "a.ts", status: "modified", binary: false, additions: 3, deletions: 1 },
    { path: "b.ts", oldPath: "old.ts", status: "renamed", additions: 4, deletions: 0 },
    { path: "c.png", oldPath: null, status: "added", binary: true },
  ],
};
const RUN = "b524c952-431d-885f-255c-bf2fbf8addb2";
const CI = `https://${HOST}/@acme/web/ci/${RUN}`;
const RUNS = { items: [{ id: RUN, workflow: "pr", headSha: HEAD, createdAt: 5, htmlUrl: CI }, { id: "older", workflow: "pr", headSha: BASE, createdAt: 1, htmlUrl: `${CI}0` }], next: null };
const JOBS = { id: RUN, jobs: [{ key: "test (shard: 1)", name: "test (shard: 1)", jobId: "new" }, { key: "test (shard: 1)", name: "test (shard: 1)", jobId: "old" }, { key: "wait", name: "wait", jobId: null }] };
const CHECK_RUNS = [
  { jobId: "old", name: "test (shard: 1)", view: "full", status: "completed", conclusion: "failure", startedAt: 1, completedAt: 2, summary: null },
  { jobId: "unread", name: "lint", status: "completed", conclusion: "failure", startedAt: 0 },
  { jobId: "new", name: "test (shard: 1)", status: "completed", conclusion: "success", startedAt: 5, summary: "### Passed\nmore" },
  { jobId: "", name: "CodeRabbit", status: "in_progress", conclusion: null, url: "https://coderabbit.ai", source: "github" },
  { name: "gone", view: "superseded", status: "completed", conclusion: "failure" },
  { name: "deploy", status: "waiting", conclusion: null, summary: "" },
  { name: "neutral", status: "completed", conclusion: "stale", completedAt: 9, summary: "#nospace" },
];
const checks = (n = 42, merge = {}) => [
  on(`/repos/acme/web/pulls/${n}/checks`, { headSha: HEAD, checks: [{ name: "pr/test (shard: 1)", state: "passing", reason: null }], upToDate: true, mayMerge: true, ...merge }),
  on(`/repos/acme/web/check-runs?`, CHECK_RUNS),
  on(`/repos/acme/web/ci/runs/${RUN}`, JOBS),
  on(`/repos/acme/web/ci/runs?`, RUNS),
];
const STACK = { members: [
  { number: 41, title: "Bottom", headRef: "refs/heads/one", baseRef: "main", draft: false },
  { number: 42, title: "Fix the thing", headRef: "fix/thing", baseRef: "one", draft: true },
] };
const USER = on("/user", { username: "Bob" });
const detail = (more, parts = [on("/repos/acme/web/pulls/42/files", FILES), on("/repos/acme/web/pulls/42/stack", STACK), USER, ...checks()]) => [...parts, on("/repos/acme/web/pulls/42", pull(more))];
const LABELS = [{ name: "bug", color: "ff0000", description: "Broken" }, { name: "docs", color: null }];
const problem = (status, body, headers) => ({ status, body, headers });

add("describe pull requests", "describe", {});
add("describe sources", "sources.describe", {});
add("describe tracker", "issues.describe", {});
add("describe driver", "drivers.describe", {});
add("serves its own host", "servesHost", { host: " Source.TanStack.com " });
add("serves no other host", "servesHost", { host: "source.tanstack.com.evil.test" });

add("viewer", "getViewer", at, [USER]);
add("viewer is kept", "seq", { steps: [{ op: "getViewer", args: at }, { op: "getViewer", args: at }] }, [USER]);
add("viewer without a host", "getViewer", {}, [USER]);
add("viewer unreadable", "getViewer", at, [on("/user", { name: "x" })]);
add("viewer refused", "getViewer", at, [on("/user", { error: "Token expired" }, { status: 401 })]);

// Credentials.
const cli = (args, reply) => ({ when: { match: `src ${args}` }, ...reply });
const none = { env: {} };
add("token from src", "getViewer", at, [cli("auth token", { stdout: "tsp_cli\n" }), USER], none);
add("token of the picked account, then the active login", "getViewer", at, [cli(`auth token --hostname ${HOST} --user gone`, { stderr: "no oauth token found", code: 1 }), cli("auth token", { stdout: "tsp_active\n" }), USER],
  { env: {}, settings: { sourceControlHosts: { "tanstack-source": { hosts: { [HOST]: { account: "gone" } } } } } });
add("picked account signed out everywhere", "getViewer", at, [cli("auth token", { code: 1, repeat: true })],
  { env: {}, settings: { sourceControlHosts: { "tanstack-source": { hosts: { "Source.TanStack.com": { account: "gone" } } } } } });
add("src signed out, asked once", "seq", { steps: [{ op: "getViewer", args: at }, { op: "getViewer", args: at }] }, [cli("auth token", { code: 1, repeat: true })], none);
add("src prints nothing", "getViewer", at, [cli("auth token", { stdout: " \n" })], none);
add("src missing", "getViewer", at, [], { env: { PATH: "/usr/bin:/bin" } });
add("saved token wins", "getViewer", at, [USER], { settings: { sourceControlHosts: { "tanstack-source": { tokens: { [HOST]: " tsp_saved " } } } } });
add("host turned off", "getViewer", at, [], { settings: { sourceControlHosts: { "tanstack-source": { hosts: { [HOST]: { enabled: false } }, tokens: { [HOST]: "x" } } } } });
add("SRC_TOKEN for another host", "getViewer", at, [cli("auth token", { stdout: "tsp_cli" }), USER], { env: { SRC_TOKEN: "tsp_env", SRC_HOST: "localhost:5173" } });
add("refused token is read again", "seq", { steps: [{ op: "getViewer", args: at }, { op: "getViewer", args: at }] },
  [cli("auth token", { stdout: "tsp_old" }), cli("auth token", { stdout: "tsp_new" }), on("/user", { message: "expired" }, { status: 401 }), USER], none);
add("refused token is kept for a picked account's fallback", "getViewer", at, [cli("auth token", { stdout: "tsp_old" }), on("/user", "", { status: 401 })], none);

// The API client.
const get42 = { ...at, number: 42 };
for (const [name, reply] of [
  ["forbidden", problem(403, { error: "No   access\nto this." })],
  ["not found", problem(404, { message: "Not Found" })],
  ["rate limited", problem(429, { error: "Slow down" }, { "retry-after": "60" })],
  ["rate limited without a time", problem(429, "")],
  ["rate limited with a date", problem(429, "", { "retry-after": "Sun, 06 Nov 2044 08:49:37 GMT" })],
  ["server error with a long text", problem(500, { error: "x".repeat(299) + "é".repeat(9) })],
  ["server error with html", problem(502, "<html>")],
  ["blank problem", problem(500, { error: " ", message: "unused" })],
  ["problem of another shape", problem(500, { error: { message: "nested" } })],
]) add(name, "getChangeRequestSummary", get42, [on("/repos/acme/web/pulls/42", reply.body, { status: reply.status, headers: reply.headers })]);
add("dropped connection", "getChangeRequestStack", get42, [on("/repos", "", { drop: true })]);
add("not json", "getChangeRequestStack", get42, [on("/repos", "nope")]);
add("redirect within the API", "getChangeRequestStack", get42, [on("/repos/acme/web/pulls/42/stack", "", { status: 301, headers: { location: "/api/v1/repos/acme/moved/pulls/42/stack" } }), on("/repos/acme/moved", STACK)]);
add("redirect to another host is refused", "getChangeRequestStack", get42, [on("/repos", "", { status: 302, headers: { location: "https://evil.test/api/v1/x" } })]);
add("redirect out of the API is refused", "getChangeRequestStack", get42, [on("/repos", "", { status: 302, headers: { location: "/login" } })]);
add("redirect loop ends", "getChangeRequestStack", get42, [on("/repos", { error: "moved" }, { status: 307, headers: { location: "/api/v1/repos/acme/web/pulls/42/stack" }, repeat: true })]);
add("redirected write keeps its body", "comment", { ...get42, body: "hi" }, [on("/repos/acme/web/issues", "", { status: 308, headers: { location: `https://${HOST}/api/v1/repos/acme/moved/issues/42/comments` } }), on("/repos/acme/moved", {})]);
add("redirected write of another kind is refused", "comment", { ...get42, body: "hi" }, [on("/repos", { error: "Moved" }, { status: 302, headers: { location: "/api/v1/repos/acme/moved" } })]);
add("foreign host", "getChangeRequestStack", { ...get42, host: "github.com" });
add("repository of another shape", "getChangeRequestStack", { ...get42, repository: "acme/web/extra" });

// Lists.
const list = (more = {}) => ({ ...at, state: "open", involvement: "all", viewer: "bob", limit: 30, ...more });
const row42 = row(42, "open", 1_795_239_489_187);
add("list open", "listChangeRequests", list(), [on("/repos/acme/web/pulls?", { items: [row42, row(40, "open", 100, { draft: true })], next: null }), on("/repos/acme/web/pulls/42", pull({ autoMerge: { method: "squash" } })), on("/repos/acme/web/pulls/40", pull({ number: 40, author: "dependabot[bot]", visibility: "public", labels: undefined, mergeable: false }))]);
add("list with every filter", "listChangeRequests", list({ involvement: "reviewing", query: " a b&c ", filters: { author: "@me", labels: [["bug one"], ["x", "y"]], draft: "only" } }), [on("/repos/acme/web/pulls?", { items: [], next: null })]);
add("list authored ignores the author filter", "listChangeRequests", list({ involvement: "authored", filters: { author: "carol", labels: [["x", "y"]], draft: "hide" } }), [on("/repos/acme/web/pulls?", { items: [], next: null })]);
add("list merged reads on past other closed ones", "listChangeRequests", list({ state: "merged", limit: 1 }), [
  on("/repos/acme/web/pulls?state=closed&cursor=c2", { items: [row(38, "merged", 80)], next: "c3" }), on("/repos/acme/web/pulls?state=closed", { items: [row(39, "closed", 90)], next: "c2" }), on("/repos/acme/web/pulls/38", pull({ number: 38, state: "merged", mergedAt: 1_795_239_500_000 })),
]);
add("list all merges states and resumes", "seq", { steps: [
  { op: "listChangeRequests", args: list({ state: "all", limit: 2 }) },
  { op: "listChangeRequests", args: list({ state: "all", limit: 2, cursor: { updatedBefore: "2026-01-01T00:00:00.000Z", delivered: 2, resumeAfter: "30.3~open:pbzI~closed:-" } }) },
] }, [
  on("/repos/acme/web/pulls?state=open&cursor=o2", { items: [row(1, "open", 10)], next: null }), on("/repos/acme/web/pulls?state=open", { items: [row(3, "open", 30)], next: "o2" }),
  on("/repos/acme/web/pulls?state=closed", { items: [row(4, "closed", 40)], next: null }),
  on("/repos/acme/web/pulls/1", pull({ number: 1 })), on("/repos/acme/web/pulls/3", pull({ number: 3 })), on("/repos/acme/web/pulls/4", pull({ number: 4, state: "closed" })),
]);
add("list with a cursor it cannot read starts over", "listChangeRequests", list({ cursor: { updatedBefore: "", delivered: 0, resumeAfter: "junk" } }), [on("/repos/acme/web/pulls?", { items: [], next: null })]);
add("list empty pages stop after five", "listChangeRequests", list({ state: "merged", limit: 1 }), [on("/repos/acme/web/pulls?", { items: [row(39, "closed", 90)], next: "again" }, { repeat: true })]);
add("list row of another shape", "listChangeRequests", list(), [on("/repos/acme/web/pulls?", { items: [{ number: "42" }], next: null })]);

// One pull request.
add("detail", "getChangeRequest", get42, detail());
add("detail of a private one named by its companion", "getChangeRequest", { ...get42, repository: "acme/web.private" }, detail(PRIVATE));
add("detail named by the web's spelling", "getChangeRequest", { ...get42, repository: "%40acme/web" }, detail());
add("detail with only the needed parts", "getChangeRequest", get42, [on("/repos/acme/web/pulls/42/files", "", { status: 500 }), on("/repos/acme/web/pulls/42/stack", "", { status: 500 }), on("/user", "", { status: 500 }), on("/repos/acme/web/ci/runs", "", { status: 500 }), ...checks(42, { mayMerge: false, upToDate: false, refusal: "behind" }).slice(0, 2), on("/repos/acme/web/pulls/42", pull({ draft: true, locked: true, autoMerge: {} }))]);
add("detail without a head", "getChangeRequest", get42, [on("/repos/acme/web/pulls/42/files", FILES), on("/repos/acme/web/pulls/42/stack", { members: [] }), USER, on("/repos/acme/web/pulls/42", pull({ headSha: null, state: "closed", mergedBy: null }))]);
add("detail merged", "getChangeRequest", get42, detail({ state: "merged", mergedAt: 1_795_239_500_000, mergedBy: "carol", mergeCommitSha: BASE, head: "refs/pull/7/head" }));
add("detail whose checks fail", "getChangeRequest", get42, [on("/repos/acme/web/pulls/42/checks", "", { status: 500 }), on("/repos/acme/web/pulls/42/files", FILES), on("/repos/acme/web/pulls/42/stack", STACK), USER, on("/repos/acme/web/ci", { items: [], next: null }), ...checks().slice(1), on("/repos/acme/web/pulls/42", pull())]);
add("detail of another shape", "getChangeRequest", get42, [on("/repos/acme/web/pulls/42", { ...pull(), base: undefined })]);
add("summary", "getChangeRequestSummary", get42, [...checks(), on("/repos/acme/web/pulls/42", pull({ autoMerge: { method: "rebase" } }))]);
add("summary without checks", "getChangeRequestSummary", get42, [on("/repos/acme/web/pulls/42/checks", "", { status: 500 }), on("/repos/acme/web/ci", "", { status: 404 }), on("/repos/acme/web/check-runs", []), on("/repos/acme/web/pulls/42", pull({ changedFiles: null }))]);
add("checks", "getChangeRequestChecks", get42, [...checks(), on("/repos/acme/web/pulls/42", pull())]);
add("checks over pages of runs", "getChangeRequestChecks", get42, [
  on("/repos/acme/web/pulls/42/checks", { checks: [], mayMerge: true }), on("/repos/acme/web/check-runs", CHECK_RUNS), on(`/repos/acme/web/ci/runs/${RUN}`, JOBS),
  on("/repos/acme/web/ci/runs?pull=42&limit=30&cursor=n2", { items: [RUNS.items[1]], next: "n3" }), on("/repos/acme/web/ci/runs?", { items: [RUNS.items[0]], next: "n2" }), on("/repos/acme/web/pulls/42", pull()),
]);
add("stack", "getChangeRequestStack", get42, [on("/repos/acme/web/pulls/42/stack", STACK)]);
add("no stack", "getChangeRequestStack", get42, [on("/repos/acme/web/pulls/42/stack", { members: STACK.members.slice(0, 1) })]);
add("permissions of the author", "getViewerPermissions", get42, [USER, on("/repos/acme/web/pulls/42", pull({ autoMerge: {} }))]);
add("permissions of a reader on a draft", "getViewerPermissions", get42, [on("/user", { username: "alice" }), on("/repos/acme/web/pulls/42", pull({ draft: true }))]);
add("permissions on a closed one", "getViewerPermissions", get42, [USER, on("/repos/acme/web/pulls/42", pull({ state: "closed" }))]);

const TIMELINE = { timeline: [
  { id: 1, comment: "hi", author: "alice", at: 1_000, moderation: "visible", updatedAt: 1_000 },
  { event: "head_updated", actor: "bob", at: 1_500 },
  { id: 2, comment: null, author: "spam", at: 2_000, moderation: "quarantined" },
  { id: 3, comment: "LGTM", author: "bob", at: 3_000, review: "approved", updatedAt: 4_000 },
  { id: 4, comment: "nit", author: null, at: 3_000, path: "a.ts", reviewId: 3, replyTo: null },
  { id: 5, comment: null, author: "ci[bot]", at: 3_500, review: "odd" },
], next: "more" };
const THREADS = [
  { id: 4, htmlUrl: null, path: "a.ts", side: "old", line: 2, outdated: false, resolved: true, comments: [{ id: 4, comment: "nit", author: "bob", at: 3_000 }, { id: 6, comment: null, author: null, at: 3_100, updatedAt: 3_200 }] },
  { id: 7, path: "", side: "new", line: 1, outdated: false, resolved: false, comments: [{ id: 7, comment: "x", author: "bob", at: 1 }] },
  { id: 8, path: "b.ts", side: "new", line: 0, outdated: true, resolved: false, comments: [{ id: 8, comment: "y", author: "bob", at: 1 }] },
];
const COMMITS = { baseSha: null, headSha: null, mergeBaseSha: null, available: true, commitsTruncated: false, commits: [{ sha: "abc", title: "fix", author: { name: "Bob", timestamp: 3 } }] };
add("activity", "getChangeRequestActivity", get42, [on("/repos/acme/web/issues/42", TIMELINE), on("/repos/acme/web/pulls/42/comments", THREADS), on("/repos/acme/web/pulls/42/commits", COMMITS)]);
add("activity without readable commits", "getChangeRequestActivity", { ...get42, repository: "acme/web.private" }, [on("/repos/acme/web/issues/42", { timeline: [], next: null }), on("/repos/acme/web/pulls/42/comments", []), on("/repos/acme/web/pulls/42/commits", { ...COMMITS, commitsTruncated: undefined })]);
add("activity whose timeline fails", "getChangeRequestActivity", get42, [on("/repos/acme/web/issues/42", { timeline: [{ at: 1 }], next: null }), on("/repos/acme/web/pulls/42/comments", []), on("/repos/acme/web/pulls/42/commits", COMMITS)]);

const PATCH = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/old.ts b/b.ts\nsimilarity index 100%";
const diff = (more = {}) => on("/repos/acme/web/pulls/42/diff", { baseSha: BASE, headSha: HEAD, mergeBaseSha: BASE, available: true, truncated: false, patch: PATCH, ...more });
const files = (more = {}) => on("/repos/acme/web/pulls/42/files", { ...FILES, ...more });
add("diff with an omitted file", "getDiff", get42, [diff(), files()]);
add("diff without files", "getDiff", get42, [diff({ truncated: true }), files({ files: null, truncated: null })]);
add("diff of one file", "getDiff", { ...get42, path: "b.ts" }, [diff(), files()]);
add("diff of a cut file", "getDiff", { ...get42, path: "c.png" }, [diff({ truncated: true }), files()]);
add("diff unavailable", "getDiff", get42, [diff({ available: false, patch: null, unavailable: { reason: "x" } }), files()]);
add("diff of a commit", "getDiff", { ...get42, commit: "abc" });
add("file paths", "getDiffFilePaths", get42, [files()]);
add("file paths of a commit", "getDiffFilePaths", { ...get42, commit: "abc" });
add("file stats", "getFileStats", get42, [files({ truncated: true })]);
const text = (repo, path, content, more = {}) => on(`/repos/acme/${repo}/contents/${path}`, { binary: false, truncated: false, content, ...more });
const sides = { ...get42, oldPath: "dir a/old.ts", newPath: "dir a/new#.ts", changeType: "rename-changed" };
add("file contents", "getDiffFileContents", sides, [files(), text("web", "dir%20a/old.ts", "old\n"), text("web.private", "dir%20a/new%23.ts", "new\n"), on("/repos/acme/web/pulls/42", pull(PRIVATE))]);
add("contents of a new file", "getDiffFileContents", { ...sides, changeType: "new" }, [files(), text("web", "", "new\n"), on("/repos/acme/web/pulls/42", pull({ headRepo: null }))]);
add("contents of a deleted binary", "getDiffFileContents", { ...sides, changeType: "deleted" }, [files(), text("web", "", null, { binary: true }), on("/repos/acme/web/pulls/42", pull())]);
add("contents without commits", "getDiffFileContents", sides, [files({ mergeBaseSha: null }), on("/repos/acme/web/pulls/42", pull())]);
add("contents at a commit", "getDiffFileContents", { ...sides, commit: "abc" });

// Checks' logs.
const ciCheck = (job, name = "pr/test") => ({ name, url: `${CI}?job=${encodeURIComponent(job)}` });
const logs = (job, query) => `/repos/acme/web/ci/runs/${RUN}/jobs/${encodeURIComponent(job)}/logs?${query}`;
add("check logs", "getCheckLogs", { ...at, tailLines: 2, checks: [ciCheck("test (1)"), { name: "CodeRabbit", url: "https://coderabbit.ai" }, { name: "none", url: null }, ciCheck("short"), ciCheck("broken")] }, [
  on(logs("test (1)", "from=1&to=1"), "one\n", { headers: { "x-log-steps": '[{"lines":3},{"lines":2}]' } }), on(logs("test (1)", "from=4&to=5"), "\u001b[31mfour\u001b[0m\nfive\n"),
  on(logs("short", "from=1&to=1"), "only\n"), on(logs("broken", ""), { error: "gone" }, { status: 410 }),
]);
add("check logs signed out", "getCheckLogs", { ...at, tailLines: 2, checks: [ciCheck("a")] }, [on("/repos", {}, { status: 401 })]);
add("rerun checks", "rerunChecks", { ...at, checks: [ciCheck("a", "a"), ciCheck("b", "b"), { name: "x", url: "https://coderabbit.ai" }, { name: "c", url: `https://${HOST}/@acme/web/ci/aaaaaaaa-1/?job=c` }] }, [on(`/repos/acme/web/ci/runs/${RUN}/rerun`, {}), on("/repos/acme/web/ci/runs/aaaaaaaa-1/rerun", { error: "Too old." }, { status: 409 })]);
add("rerun rate limited", "rerunChecks", { ...at, checks: [ciCheck("a")] }, [on("/repos", {}, { status: 429 })]);

// Actions and other writes.
const act = (name, more, replies = []) => add(`action ${name}`, "runAction", { ...get42, ...more }, [...replies, on("/repos/acme/web/pulls/42", pull(), { method: "GET" }), { status: 200, body: {} }]);
act("merge", { action: "merge" });
act("squash at a head", { action: "merge", mergeMethod: "squash", expectedHeadSha: BASE });
act("merge of a merged one", { action: "merge" }, [on("/repos", pull({ state: "merged" }))]);
act("merge without a head", { action: "merge" }, [on("/repos", pull({ headSha: null }))]);
act("merge refused", { action: "merge" }, [on("/repos/acme/web/pulls/42/merge", { error: "Head moved." }, { status: 409 })]);
for (const action of ["ready", "draft", "close", "reopen", "enable-auto-merge", "disable-auto-merge", "revert", "delete-branch"]) act(action, { action });
act("auto merge by squash", { action: "enable-auto-merge", mergeMethod: "squash" });
act("update branch", { action: "update-branch" });
act("rebase branch at a head", { action: "update-branch", updateMethod: "rebase", expectedHeadSha: BASE });
act("update branch without a head", { action: "update-branch", expectedHeadSha: BASE }, [on("/repos", pull({ headSha: null }))]);
act("on a bad repository", { action: "close", repository: "acme" });
const OK = [{ body: {}, repeat: true }];
add("update title and body", "updateChangeRequest", { ...get42, title: "New \"t\"", body: "é\n\u2028" }, OK);
add("update only the body", "updateChangeRequest", { ...get42, body: "" }, OK);
add("comment", "comment", { ...get42, body: "Hello" }, OK);
add("edit comment", "updateComment", { ...get42, commentId: "17", commentKind: "issue-comment", body: "Hello" }, OK);
add("edit comment with a bad id", "updateComment", { ...get42, commentId: "17/x", commentKind: "issue-comment", body: "Hello" });
const drafts = [
  { path: "a.ts", position: { kind: "added", newLine: 4 }, startPosition: { kind: "added", newLine: 2 }, body: "range" },
  { path: "a.ts", position: { kind: "deleted", oldLine: 3 }, startPosition: { kind: "added", newLine: 2 }, body: "deleted" },
  { path: "b.ts", position: { kind: "context", oldLine: 3, newLine: 5, side: "left" }, body: "left" },
  { path: "b.ts", position: { kind: "context", oldLine: 3, newLine: 5, side: "right" }, body: "right" },
];
const writes = [on("/repos/acme/web/pulls/42", pull(), { method: "GET" }), ...OK];
add("review with comments", "submitReview", { ...get42, verdict: "request-changes", body: "See below", comments: drafts }, writes);
add("approve", "submitReview", { ...get42, verdict: "approve", body: "", comments: [] }, writes);
add("review comment only", "submitReview", { ...get42, verdict: "comment", body: "Note", comments: [] }, [on("/repos", pull({ headSha: null })), ...OK]);
add("review comments without a head", "submitReview", { ...get42, verdict: "comment", body: "", comments: drafts }, [on("/repos", pull({ headSha: null }))]);
add("reviewer candidates", "listReviewerCandidates", get42);
add("request reviewers", "setReviewerRequest", { ...get42, reviewers: [{ id: "carol", kind: "user" }, { id: "dan", kind: "user" }], requested: true }, OK);
add("remove a reviewer", "setReviewerRequest", { ...get42, reviewers: [{ id: "carol", kind: "user" }], requested: false }, OK);
add("label candidates", "listLabelCandidates", get42, [on("/repos/acme/web/labels", LABELS), on("/repos/acme/web/pulls/42", pull())]);
add("repository labels", "listRepositoryLabels", at, [on("/repos/acme/web/labels", LABELS)]);
add("repository labels of another shape", "listRepositoryLabels", at, [on("/repos/acme/web/labels", [{ name: "x" }])]);
add("add labels", "setLabels", { ...get42, labels: ["bug", "p 1"], applied: true }, OK);
add("remove labels", "setLabels", { ...get42, labels: ["bug", "p/1"], applied: false }, OK);
add("reply", "replyToThread", { ...get42, threadId: "4", body: "Done" }, OK);
add("reply to a bad thread", "replyToThread", { ...get42, threadId: "x", body: "Done" });
add("reaction", "setReaction", { ...get42, content: "eyes", reacted: true });
add("resolve a thread", "setThreadResolution", { ...get42, threadId: "4", resolved: true }, OK);
add("resolve a bad thread", "setThreadResolution", { ...get42, threadId: "", resolved: false });

// Issues.
const scope = { host: HOST, scope: "TanStack/ai" };
const issue = (number, state, createdAt, more = {}) => ({ number, title: `Issue ${number}`, state, author: "alice", labels: ["bug"], assignees: ["bob"], comments: 1, createdAt, ...more });
const issues = (more = {}) => ({ ...scope, involvement: "all", state: "open", limit: 2, sort: "created", ...more });
const base = "/repos/TanStack/ai/issues";
add("issue viewer", "issues.getViewer", scope, [USER]);
add("issue viewer forbidden", "issues.getViewer", scope, [on("/user", {}, { status: 403 })]);
add("issues of both states", "issues.listIssues", issues({ state: "all" }), [on(`${base}?state=open`, { items: [issue(3, "open", 30)], next: "o2" }), on(`${base}?state=closed`, { items: [issue(4, "closed", 40, { title: "  ", comments: undefined, assignees: [{ username: "Bob", note: null }, " "], author: null })], next: null })]);
add("issues resumed", "issues.listIssues", issues({ state: "all", cursor: "30.3~open:pbzI~closed:-" }), [on(`${base}?state=open&cursor=o2`, { items: [issue(3, "open", 30), issue(1, "open", 10), issue(2, "open", 10), issue(0, "open", 5)], next: null })]);
add("issues with filters", "issues.listIssues", issues({ involvement: "assigned", viewer: "Bob", assignee: "carol", labels: ["bug", "p 1"], query: " slow " }), [on(base, { items: [issue(5, "open", 5), issue(6, "open", 6, { labels: ["bug", "p 1"], assignees: ["carol", "BOB"] }), issue(7, "open", 7, { labels: ["bug", "p 1"], assignees: ["carol"] }), issue(8, "open", 8, { labels: ["p 1"], moderation: "held" })], next: null })]);
for (const involvement of ["assigned", "authored", "mentioned"]) add(`issues ${involvement}`, "issues.listIssues", issues({ involvement, viewer: "Bob" }), [on(base, { items: [], next: null })]);
add("issues of a bad scope", "issues.listIssues", issues({ scope: "TanStack" }));
const conversation = {
  ...issue(2219, "open", 1_000), comments: 12, kind: "issue", body: "Spec changed.", assignees: [{ username: "bob", note: null }],
  timeline: [
    { event: "labeled", actor: "alice", at: 2_000 }, { event: "linked_from", actor: "bob", at: 3_000 }, { event: "odd", at: 3_500 },
    { id: 7, comment: "On it.", author: "bob", at: 4_000, moderation: "visible" }, { id: 8, comment: null, author: "spam", at: 5_000, moderation: "quarantined" }, { at: 4_500 },
  ],
  next: "t2", fixedBy: [{ number: 2221, title: "fix(ai-mcp): follow the spec", state: "open" }, { number: 9, title: " ", state: "merged" }, { number: 10, title: "x", state: "closed" }],
};
const one = { ...scope, key: "2219" };
add("issue", "issues.getIssue", one, [USER, on(`${base}/2219`, conversation)]);
add("issue without a viewer", "issues.getIssue", one, [on("/user", {}, { status: 500 }), on(`${base}/2219`, { ...conversation, comments: undefined, body: null, state: "closed", next: null, fixedBy: undefined })]);
add("locked issue", "issues.getIssue", one, [USER, on(`${base}/2219`, { ...conversation, locked: true })]);
add("issue that is a pull request", "issues.getIssue", one, [USER, on(`${base}/2219`, { ...conversation, kind: "pull" })]);
add("issue missing", "issues.getIssue", one, [USER, on(`${base}/2219`, { error: "No such issue" }, { status: 404 })]);
add("older comments", "issues.getComments", { ...one, cursor: "t 2" }, [on(`${base}/2219?cursor=t+2`, conversation)]);
for (const key of ["7/labels", "0", "x"]) add(`comments of key ${key}`, "issues.getComments", { ...scope, key, cursor: "t2" });
add("create an issue", "issues.create", { ...scope, title: "New", body: "Body", labels: ["bug"], assignees: ["bob"] }, [on(`${base}/12/labels`, {}), on(`${base}/12/assignees`, {}), on(base, { number: 12 })]);
add("create a bare issue", "issues.create", { ...scope, title: "New", body: " ", labels: [], assignees: [] }, [on(base, { number: 12 })]);
add("create refused", "issues.create", { ...scope, title: "New", body: "", labels: [], assignees: [] }, [on(base, { error: "Issues are off" }, { status: 403 })]);
add("comment on an issue", "issues.comment", { ...one, body: "Hello" }, OK);
add("update an issue", "issues.update", { ...one, title: "New title", labels: [], assignees: [] }, OK);
add("update an issue's body", "issues.update", { ...one, body: "B" }, OK);
add("close an issue", "issues.setState", { ...one, state: "Closed" }, OK);
add("reopen an issue", "issues.setState", { ...one, state: "Open" }, OK);
add("unknown issue state", "issues.setState", { ...one, state: "Done" });
add("issue candidates", "issues.listCandidates", scope, [USER, on("/repos/TanStack/ai/labels", LABELS)]);
add("issue candidates signed out of the viewer", "issues.listCandidates", scope, [on("/user", {}, { status: 500 }), on("/repos/TanStack/ai/labels", [])]);

// Repositories.
const repository = (more = {}) => ({ owner: "acme", name: "web", defaultBranch: "trunk", cloneUrl: `https://${HOST}/@acme/web.git`, ...more });
const real = { setup: REMOTE };
for (const name of ["acme/web", "@acme/web.git", `https://${HOST}/@acme/web.git`]) add(`clone urls of ${name}`, "sources.getRepositoryCloneUrls", { repository: name }, [on("/repos/acme/web", repository())]);
add("clone urls of a bad name", "sources.getRepositoryCloneUrls", { repository: "https://github.com/acme/web" });
add("clone urls missing", "sources.getRepositoryCloneUrls", { repository: "acme/web" }, [on("/repos", { error: "Not found" }, { status: 404 })]);
add("create repository", "sources.createRepository", { repository: "acme/web", visibility: "private" }, [on("/repos", repository())]);
add("create public repository", "sources.createRepository", { repository: "acme/web", visibility: "public" }, [on("/repos", repository({ name: "Web" }))]);
add("default branch", "sources.getDefaultBranch", {}, [on("/repos/acme/web", repository())], real);
add("no default branch", "sources.getDefaultBranch", { context: { provider: { kind: "tanstack-source", name: "TanStack Source", baseUrl: `https://${HOST}` }, remoteName: "up", remoteUrl: `https://${HOST}/other/lib` } }, [on("/repos/other/lib", repository({ defaultBranch: null }))]);
add("default branch without a remote", "sources.getDefaultBranch", {}, [], { setup: "git init -q ." });
add("default branch of another host", "sources.getDefaultBranch", {}, [], { setup: "git init -q . && git remote add up https://github.com/acme/web.git" });
add("names from remotes", "sources.repositoryNameFromRemoteUrl", { urls: [`https://${HOST}/@tanstack/ai.git`, `https://${HOST}/tanstack/ai/`, "git@source.tanstack.com:tanstack/ai.git", "https://github.com/a/b", `https://${HOST}/a/..`, "nope"] });
add("private companion", "sources.privateChangeRequestRemote", {}, [on("/repos/acme/web/private-remote", repository({ name: "web.private", defaultBranch: null, cloneUrl: `https://${HOST}/@acme/web.private.git` }))], { setup: REMOTE.replace("web.git", "web.private.git") });
add("source pull request by number", "sources.getChangeRequest", { reference: " #42 " }, [on("/repos/acme/web/pulls/42", pull({ mergedAt: 1_795_239_500_000, state: "merged" }))], real);
add("source pull request by link", "sources.getChangeRequest", { reference: `https://${HOST}/@Acme/Web.private/pull/42/files` }, [on("/repos/", pull({ draft: true, headRepo: "bob/web", headSha: null }))]);
add("source pull request from GitHub sync", "sources.getChangeRequest", { reference: "42" }, [on("/repos", pull({ head: "refs/pull/42/head", headRepo: null }))], real);
for (const reference of ["0", "fix/thing", "https://github.com/acme/web/pull/42"]) add(`source reference ${reference}`, "sources.getChangeRequest", { reference }, [], real);
const branchPage = on("/repos/acme/web/pulls?", { items: [row(42, "open", 5, { head: "fix/thing" }), row(43, "open", 4, { head: "bob:fix/thing" }), row(44, "open", 3, { head: "other" })], next: null });
const byBranch = [branchPage, on("/repos/acme/web/pulls/42", pull()), on("/repos/acme/web/pulls/43", pull({ number: 43, headRepo: "Bob/web" }))];
add("pull requests of a branch", "sources.listChangeRequests", { headSelector: "fix/thing", state: "open" }, byBranch, real);
add("pull requests of an owner's branch", "sources.listChangeRequests", { headSelector: "bob:fix/thing", state: "all", limit: 1 }, byBranch, real);
add("pull requests of a repository's branch", "sources.listChangeRequests", { headSelector: "x", source: { refName: "fix/thing", repository: "ACME/web" }, state: "closed" }, byBranch, real);
add("open pull requests, one row unread", "sources.listChangeRequests", { headSelector: "fix/thing", state: "open" }, [branchPage, on("/repos/acme/web/pulls/42", pull()), on("/repos", {}, { status: 500 })], real);
const create = { baseRefName: "main", headSelector: "fix/thing", title: "Fix", bodyFile: "$CWD/body.md" };
const withBody = { ...real, files: { "body.md": "Body\n" } };
add("create", "sources.createChangeRequest", create, OK, withBody);
add("create a private draft for a target", "sources.createChangeRequest", { ...create, draft: true, private: true, target: { refName: "trunk", repository: "acme/web.private" } }, OK, { files: { "body.md": " \n" } });
add("create from a fork", "sources.createChangeRequest", { ...create, headSelector: "bob:fix/thing" }, [], withBody);
add("create from another repository", "sources.createChangeRequest", { ...create, source: { refName: "x", repository: "acme/other" } }, [], withBody);
add("create without a body file", "sources.createChangeRequest", { ...create, bodyFile: "$CWD/none.md" }, [], real);
add("create refused", "sources.createChangeRequest", create, [on("/repos", { error: "No commits between main and fix/thing" }, { status: 422 })], withBody);

// Checkouts, against a local stand-in for the remotes.
const id = "export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a@a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a@a GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z'";
const origin = `${id}
git init -q -b main ../web.git; cd ../web.git; git commit -q --allow-empty -m base
git checkout -q -b fix/thing; git commit -q --allow-empty -m fix; git update-ref refs/pull/42/head HEAD
git checkout -q main; git clone -q . ../private.git
cd ../repo; git init -q -b main .; git config user.name a; git config user.email a@a
git config url."$PWD/../web.git".insteadOf https://${HOST}/@acme/web.git
git config url."$PWD/../private.git".insteadOf https://${HOST}/@acme/web.private.git
(cd ../private.git && git checkout -q -b fix/thing origin/fix/thing && git checkout -q main)
git remote add origin https://${HOST}/@acme/web.git; git pull -q origin main`;
const after = "git log --all --format='%s %D' | sort; git branch --show-current; git config --get-regexp '^(branch|remote)' | sort";
const checkout = (name, args, more, setup = "", remote = {}) => add(`checkout ${name}`, "sources.checkoutChangeRequest", { reference: "42", ...args }, [on("/repos/acme/web/pulls/42", pull(more))], { setup: `${origin}\n${setup}`, after, ...remote });
const FORK = { headRepo: "bob/web" };
checkout("a branch of the repository", {});
checkout("a branch that exists", {}, {}, "git branch fix/thing main");
checkout("a branch by force", { force: true }, {}, "git branch fix/thing main");
checkout("a fork's head", {}, FORK);
checkout("a fork's head again, moved on", {}, FORK, "git branch pr-42 main; git config branch.pr-42.t3TanstackSourcePull acme/web#42");
checkout("a fork's head over someone's branch", {}, FORK, "git branch pr-42 main");
checkout("a fork's head over local commits", {}, FORK, `git checkout -q -b pr-42; git commit -q --allow-empty -m mine; git checkout -q main; git config branch.pr-42.t3TanstackSourcePull acme/web#42`);
checkout("a fork's head by force", { force: true }, FORK, `git checkout -q -b pr-42; git commit -q --allow-empty -m mine; git checkout -q main`);
checkout("a private one", {}, PRIVATE);
checkout("a private one by force", { force: true }, PRIVATE, "git branch fix/thing main");
checkout("through a companion's remote", { context: { provider: { kind: "tanstack-source", name: "TanStack Source", baseUrl: `https://${HOST}` }, remoteName: "acme", remoteUrl: `https://${HOST}/@acme/web.private.git` } }, {}, `git remote add acme https://${HOST}/@acme/web.private.git`);
checkout("a branch the remote lacks", {}, { head: "gone" });
checkout("over local changes", {}, {}, "(cd ../web.git && git checkout -q fix/thing && echo a > f && git add f && git commit -q -m file && git checkout -q main); echo b > f");

// Discovery and assets.
const STATUS = `source.tanstack.com
  ✓ Logged in to source.tanstack.com account alice (/home/alice/.config/src/hosts.json)
  - Active account: true
  - Git operations protocol: https
  - Token: tsp_****
  ✓ Logged in to source.tanstack.com account bob (/home/alice/.config/src/hosts.json)
  - Active account: false
  X Failed to log in to source.tanstack.com account carol (/home/alice/.config/src/hosts.json)
  - Active account: false
  - The token is invalid.
`;
const settings = (entry) => ({ settings: { sourceControlHosts: { "tanstack-source": entry } } });
const status = (stdout, more = {}) => cli("auth status", { stdout, ...more });
add("probe signed in", "drivers.probe", {}, [status(STATUS)], none);
add("probe with a picked account", "drivers.probe", {}, [status(STATUS)], { env: {}, ...settings({ hosts: { [HOST]: { account: "bob" } } }) });
add("probe signed out", "drivers.probe", {}, [status("", { stderr: "You are not logged into any hosts.", code: 1 })], none);
add("probe with a failed login", "drivers.probe", {}, [status("", { stderr: `source.tanstack.com\n  X Failed to log in to source.tanstack.com using token (SRC_TOKEN)\n  - The token in SRC_TOKEN is invalid.\n`, code: 1 })], none);
add("probe with SRC_TOKEN", "drivers.probe", {}, [status(`source.tanstack.com\n  ✓ Logged in to source.tanstack.com account alice (SRC_TOKEN)\n  - Active account: true\n`), USER]);
add("probe with a refused SRC_TOKEN", "drivers.probe", {}, [status(""), on("/user", {}, { status: 401 })]);
add("probe with an unchecked SRC_TOKEN", "drivers.probe", {}, [status(""), on("/user", {}, { status: 503 })]);
add("probe with an unreadable account", "drivers.probe", {}, [status(""), on("/user", [])]);
add("probe with a saved token", "drivers.probe", {}, [status(STATUS), USER], settings({ tokens: { [HOST]: "tsp_saved" } }));
add("probe with a refused saved token", "drivers.probe", {}, [status(""), on("/user", {}, { status: 401 })], settings({ tokens: { [HOST]: "tsp_saved" } }));
add("probe turned off", "drivers.probe", {}, [status(STATUS)], settings({ hosts: { [HOST]: { enabled: false } } }));
add("probe without src", "drivers.probe", {}, [], { env: { PATH: "/usr/bin:/bin" } });
add("probe without src but with SRC_TOKEN", "drivers.probe", {}, [USER], { env: { ...env, PATH: "/usr/bin:/bin" } });
const ASSET = `https://${HOST}/acme/app.private/assets/shots/home.png`;
const asset = (match, more) => ({ when: { match }, ...more });
add("asset", "drivers.fetchMedia", { url: ASSET, headers: { range: "bytes=0-0" } }, [asset("/assets/", { status: 206, body: "x" })]);
add("asset signed out", "drivers.fetchMedia", { url: ASSET }, [cli("auth token", { code: 1 }), asset("/assets/", { body: "x" })], none);
add("asset redirected to storage", "drivers.fetchMedia", { url: ASSET }, [asset("/assets/", { status: 302, headers: { location: "https://storage.example.test/object?sig=1" } }), asset("storage", { body: "png" })]);
add("asset redirected to http", "drivers.fetchMedia", { url: ASSET }, [asset("/assets/", { status: 302, headers: { location: "http://storage.example.test/object" } })]);
add("asset redirect loop", "drivers.fetchMedia", { url: ASSET }, [asset("/assets/", { status: 302, headers: { location: "/assets/again" }, repeat: true })]);
add("asset refused", "drivers.fetchMedia", { url: ASSET }, [asset("/assets/", { status: 401, body: "no" })]);
add("asset url with a login", "drivers.fetchMedia", { url: ASSET.replace("https://", "https://a:b@") });

console.log(JSON.stringify(cases, null, 1));
