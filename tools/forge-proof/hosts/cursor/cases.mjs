// Writes cases.json: node cases.mjs > cases.json
const HEAD = "c".repeat(40);
const BASE = "b".repeat(40);
const TIP = "d".repeat(40);
const at = { repository: "acme/web" };
const REMOTE = "git init -q . && git remote add origin https://origin.cursor.com/acme/web.git";
const cases = [];
/** Requests TypeScript sends at once come in either order. */
const add = (name, op, args, replies = [], more = {}) => cases.push({ name, op, args, replies, unordered: true, ...more });
const api = (path, body, more = {}) => ({ when: { match: `https://api.cursor.com/v1/origin${path}`, ...(more.method ? { method: more.method } : {}) }, body, ...more });
const cli = (args, reply = {}) => ({ when: { match: `origin ${args}` }, stdout: "", ...reply });
const TOKEN = cli("auth token", { stdout: "ses_1\n" });
const STATUS = { authenticated: true, tokenValid: true, account: { email: " theo@acme.test " } };

const theo = { user: { id: "usr_1", email: "theo@acme.test", displayName: "Theo", handle: "theo" } };
const pull = (more = {}) => ({
  number: "42", state: "open", draft: false, merged: false, title: "Fix the thing", body: "Because.", head: { ref: "fix/thing", sha: HEAD }, base: { ref: "main", sha: BASE }, author: theo,
  createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-02T00:00:00.5Z", closedAt: "", mergedAt: null, additions: "12", deletions: 3, changedFiles: "2",
  labels: [{ name: "bug", color: "#ff0000", description: "Broken" }, { name: "docs", color: "" }, { name: "x", color: null, description: null }],
  webUrl: "https://cursor.com/codebase/acme/web/pull/42", stack: null, version: { headSha: HEAD, baseSha: BASE, potentialMergeCommit: { state: "prepared", baseSha: BASE } }, ...more,
});
const picture = (id) => ({ author: { user: { id, avatarUrl: ` https://img.test/${id} ` } } });
const PICTURES = cli("pr", { stdout: JSON.stringify([picture("usr_1")]) });
const get42 = { ...at, number: 42 };
const run = (name, status, conclusion, more = {}) => ({ name, status, conclusion, ...more });
const RUNS = { checkRuns: [run("test", "completed", "success", { detailsUrl: "https://ci.test/1", output: { title: "All good" } }), run("lint", "completed", "skipped", { output: null }), run("docs", "completed", "stale")], nextPageToken: "" };
const REPOSITORY = { name: "web", fullName: "acme/web", owner: { slug: "acme" }, defaultBranch: "trunk", cloneUrl: "https://origin.cursor.com/acme/web.git", allowMergeCommit: true, allowSquashMerge: false };
const ref = (sha) => api("/repos/acme/web/git/ref/heads%2Fmain", { object: { sha } });
const detail = ({ more, tip = BASE, runs = RUNS, extra = [] } = {}) => [
  ...extra, api(`/repos/acme/web/commits/${HEAD}/check-runs`, runs), ref(tip), api("/repos/acme/web/pulls/42", pull(more), { repeat: true }), api("/repos/acme/web", REPOSITORY), TOKEN, PICTURES,
];

add("describe pull requests", "describe", {});
add("describe sources", "sources.describe", {});
add("describe driver", "drivers.describe", {});

// Sign-in. The TypeScript also opens a connection ahead of the first request, with a GET of the API's
// root; Blood opens one per request, so there is nothing to warm.
const WARM = { ignore: "https://api.cursor.com/\"", note: "the GET of the API's root only warms a connection Blood does not keep", setup: REMOTE };
const viewer = (reply, more = {}) => [cli("auth status", reply), { ...TOKEN, repeat: true }, { ...PICTURES, repeat: true }];
add("viewer", "getViewer", {}, viewer({ stdout: STATUS }), WARM);
add("viewer outside an Origin checkout", "getViewer", {}, viewer({ stdout: STATUS }), { ...WARM, setup: "git init -q ." });
add("viewer signed out", "getViewer", {}, viewer({ stdout: { authenticated: false } }), WARM);
add("viewer with a stale token", "getViewer", {}, viewer({ stdout: { ...STATUS, tokenValid: false }, code: 1 }), WARM);
add("viewer without an email", "getViewer", {}, viewer({ stdout: { authenticated: true, account: null } }), WARM);
add("viewer unreadable", "getViewer", {}, viewer({ stdout: "ok" }), WARM);
add("viewer failing", "getViewer", {}, viewer({ stderr: "\nError: Too many requests\n", code: 1 }), WARM);
add("viewer without the CLI", "getViewer", {}, [], { ...WARM, env: { PATH: "/usr/bin:/bin" } });
add("viewer, then a list sharing its pictures", "seq", { steps: [{ op: "getViewer", args: {} }, { op: "listChangeRequests", args: { ...at, state: "open", involvement: "all", viewer: "x", limit: 30 } }] }, [...viewer({ stdout: STATUS }), api("/repos/acme/web/pulls?", { pullRequests: [pull()] })], WARM);

// The CLI's session and the API client.
const summary = (name, replies, more) => add(name, "getChangeRequestSummary", get42, replies, more);
summary("summary", [TOKEN, api("/repos/acme/web/pulls/42", pull())]);
summary("token is read once more after a refusal", [TOKEN, cli("auth token", { stdout: "ses_2" }), api("/repos", {}, { status: 401 }), api("/repos", pull())]);
summary("token refused twice", [{ ...TOKEN, repeat: true }, api("/repos", {}, { status: 401, repeat: true })]);
summary("no token", [cli("auth token", { stdout: " \n" })]);
for (const [name, reply] of [
  ["signed out", { stderr: "Error: Not logged in. Run origin auth login", code: 1 }], ["rate limited", { stderr: "HTTP 429", code: 1 }], ["rate-limit words", { stderr: "Rate-limited", code: 1 }],
  ["not found", { stderr: "resource not_found", code: 1 }], ["failing", { stderr: "boom 4290", stdout: { message: "x" }, code: 2 }],
]) summary(`token command ${name}`, [cli("auth token", reply)]);
summary("without the CLI", [], { env: { PATH: "/usr/bin:/bin" } });
for (const [name, body, status, headers] of [
  ["forbidden", { message: "No access" }, 403], ["not found", { error: { message: "No such pull request" } }, 404], ["error text", { error: "Broken" }, 500], ["both texts", { message: "One", error: "Two" }, 500],
  ["no text", "<html>", 502], ["odd error", { error: 5 }, 500], ["rate limited", {}, 429, { "retry-after": "60" }], ["rate limited until a reset", {}, 429, { "x-ratelimit-reset": "4102444800" }],
  ["rate limited until a past reset", {}, 429, { "x-ratelimit-reset": "5" }],
]) summary(`answer ${name}`, [TOKEN, api("/repos", body, { status, headers })]);
summary("answer of another shape", [TOKEN, api("/repos", { ...pull(), head: null })]);
summary("answer that is empty", [TOKEN, api("/repos", "")]);
summary("answer cut off", [TOKEN, api("/repos", "", { drop: true })]);
summary("answer too large", [TOKEN, api("/repos", "0123456789", { times: 800_001 })]);
summary("redirect is not followed", [TOKEN, api("/repos", { message: "Moved" }, { status: 302, headers: { location: "https://evil.test/" } })]);
for (const [name, more] of [
  ["merged by time", { mergedAt: "2026-07-03T00:00:00Z", state: "closed" }], ["closed", { state: "closed", closedAt: "2026-07-03T00:00:00Z" }], ["merged by flag", { merged: true, state: null }],
  ["by an app", { author: { app: { id: "app_1", displayName: " Bugbot " } } }], ["by a service account", { author: { user: null, serviceAccount: { id: "svc_1", displayName: "" } } }],
  ["by nobody named", { author: { user: { id: "usr_9" } } }], ["by an email", { author: { user: { email: "a@b.c", displayName: null } } }], ["without times", { createdAt: null, updatedAt: undefined, additions: null, changedFiles: undefined }],
]) summary(`summary ${name}`, [TOKEN, api("/repos", pull(more))]);

// Lists.
const list = (more = {}) => ({ ...at, state: "open", involvement: "all", viewer: "theo@acme.test", limit: 30, ...more });
const NEXT = "eyJvZmZzZXQiOjMwfQ==é😀";
add("list", "listChangeRequests", list(), [TOKEN, PICTURES, api("/repos/acme/web/pulls?", { pullRequests: [pull(), pull({ number: 43, draft: true, author: null })] })]);
add("list authored", "listChangeRequests", list({ involvement: "authored", state: "all", limit: 500 }), [TOKEN, PICTURES, api("/repos/acme/web/pulls?", { pullRequests: null, nextPageToken: null })]);
add("list reads the pictures it lacks", "listChangeRequests", list({ limit: 0 }), [TOKEN, cli("pr list", { stdout: JSON.stringify([picture("usr_2")]) }), cli("pr list", { stdout: "oops" }), api("/repos/acme/web/pulls?", { pullRequests: [pull()] })]);
add("list without pictures", "listChangeRequests", list(), [TOKEN, cli("pr list", { code: 1, repeat: true }), api("/repos/acme/web/pulls?", { pullRequests: [pull()] })]);
add("list pages by a named position", "seq", { steps: [
  { op: "listChangeRequests", args: list({ state: "merged" }) },
  { op: "listChangeRequests", args: list({ state: "merged", cursor: { updatedBefore: "", delivered: 1, resumeAfter: "KEY" } }) },
] }, [TOKEN, PICTURES, api("/repos/acme/web/pulls?state=merged&pageSize=30&sortBy=updated&pageToken", { pullRequests: [pull({ number: 41, author: { user: { id: "usr_3", handle: "new" } } })] }), api("/repos/acme/web/pulls?", { pullRequests: [pull()], nextPageToken: NEXT })]);
add("list from an expired position", "listChangeRequests", list({ cursor: { updatedBefore: "", delivered: 1, resumeAfter: "abc-12" } }));
add("list failing", "listChangeRequests", list(), [TOKEN, { ...PICTURES, repeat: true }, api("/repos", { message: "Nope" }, { status: 500 })], { results: true });

// One pull request.
add("detail", "getChangeRequest", get42, detail());
add("detail of a conflict Origin prepared", "getChangeRequest", get42, detail({ more: { version: { headSha: HEAD, baseSha: BASE, potentialMergeCommit: { state: "merge_conflict" } } } }));
add("detail whose version is still being built", "getChangeRequest", get42, detail({ more: { version: { headSha: BASE, baseSha: BASE } } }));
const verdict = (body, more) => api("/repos/acme/web/pulls/42/mergeability", body, more);
for (const [name, body, more] of [
  ["mergeable", { verdict: "mergeable", headSha: HEAD }], ["conflicting", { verdict: "blocked", blockers: [{ kind: "review" }, { kind: "merge_conflict" }] }], ["blocked", { verdict: "blocked", blockers: null }],
  ["for another head", { verdict: "mergeable", headSha: BASE }], ["failing", {}, { status: 500 }],
]) add(`detail on a moved base, ${name}`, "getChangeRequest", get42, detail({ tip: TIP, extra: [verdict(body, more)] }));
add("detail whose base tip is unknown", "getChangeRequest", get42, detail({ tip: null }));
add("detail closed", "getChangeRequest", get42, detail({ more: { state: "closed", body: null } }));
add("detail without a head", "getChangeRequest", get42, detail({ more: { head: { ref: "gone" }, version: null } }));
add("detail with failing checks", "getChangeRequest", get42, detail({ runs: { checkRuns: [run("a", "completed", "cancelled"), run("b", "in_progress"), run("c", "failing"), run("d", "completed", "action_required"), run("e", "completed", "odd"), run("f", null, null)] } }));
add("detail with pending checks", "getChangeRequest", get42, detail({ runs: { checkRuns: [run("a", "completed", "neutral"), run("b", "queued")] } }));
add("detail with unread checks and settings", "getChangeRequest", get42, [api(`/repos/acme/web/commits/${HEAD}`, {}, { status: 500 }), ref(BASE), api("/repos/acme/web/pulls/42", pull()), api("/repos/acme/web", {}, { status: 404 }), TOKEN, PICTURES]);
add("detail with checks past the last page", "getChangeRequest", get42, detail({ extra: [api(`/repos/acme/web/commits/${HEAD}/check-runs?pageSize=100&pageToken=p`, { ...RUNS, nextPageToken: "p" })], runs: { ...RUNS, nextPageToken: "p" } }));
add("detail twice reads what moved", "seq", { steps: [{ op: "getChangeRequest", args: get42 }, { op: "getChangeRequestChecks", args: get42 }] }, detail({ more: { author: null } }));
add("detail missing", "getChangeRequest", get42, [TOKEN, { ...PICTURES, repeat: true }, api("/repos/acme/web/pulls/42", {}, { status: 404 }), api("/repos/acme/web", REPOSITORY)], { results: true });
add("detail started from a list", "seq", { steps: [{ op: "listChangeRequests", args: list() }, { op: "getChangeRequest", args: get42 }] }, [api("/repos/acme/web/pulls?", { pullRequests: [pull()] }), ...detail()]);
add("detail started from a list that is out of date", "seq", { steps: [{ op: "listChangeRequests", args: list() }, { op: "getChangeRequest", args: get42 }] },
  [api("/repos/acme/web/pulls?", { pullRequests: [pull({ head: { ref: "fix/thing", sha: TIP } })] }), api(`/repos/acme/web/commits/${TIP}/check-runs`, {}, { status: 404 }), ...detail()]);
add("checks", "getChangeRequestChecks", get42, [TOKEN, api(`/repos/acme/web/commits/${HEAD}/check-runs`, RUNS), api("/repos/acme/web/pulls/42", pull())]);
add("checks failing", "getChangeRequestChecks", get42, [TOKEN, api(`/repos/acme/web/commits/${HEAD}/check-runs`, { checkRuns: [{ status: "x" }] }), api("/repos/acme/web/pulls/42", pull())]);
add("permissions", "getViewerPermissions", get42);

const say = (id, createdAt, more = {}) => ({ id, body: `body ${id}`, author: theo, createdAt, updatedAt: createdAt, ...more });
const thread = (id, more = {}) => ({ id, path: "a.ts", side: "right", startLine: "3", endLine: "5", version: { headSha: HEAD }, resolvedAt: null, ...more });
const COMMENTS = { comments: [
  say("c1", "2026-07-02T00:00:00Z"), say("c2", "2026-07-01T00:00:00Z", { updatedAt: "2026-07-03T00:00:00Z", body: null, author: { app: { id: "app_1", displayName: "Bot" } } }),
  say("c3", "2026-07-01T01:00:00Z", { thread: thread("t1") }), say("c4", "2026-07-01T02:00:00Z", { thread: thread("t2", { side: "left", endLine: null, startLine: 0, resolvedAt: "2026-07-02T00:00:00Z", version: { headSha: BASE } }) }),
  say("c5", "2026-07-01T03:00:00Z", { thread: thread("t1") }), say("c6", "2026-07-01T04:00:00Z", { thread: { id: "t3", path: "" } }),
], nextPageToken: null };
const REVIEWS = { reviews: [
  { id: "r1", author: theo, verdict: "approve", body: "LGTM", submittedAt: "2026-07-01T12:00:00Z" }, { id: "r2", author: null, verdict: "request_changes", submittedAt: "2026-07-01T00:00:00Z", dismissal: null },
  { id: "r3", verdict: "approve", submittedAt: "2026-07-05T00:00:00Z", dismissal: { dismissedAt: "2026-07-06T00:00:00Z" } }, { id: "r4", verdict: "comment", submittedAt: "2026-07-04T00:00:00Z", dismissal: {} },
] };
const COMMITS = { commits: [
  { sha: HEAD, commit: { message: "fix: it\n\nbody", author: { date: "2026-07-01T00:00:00Z" }, committer: { date: "2026-07-01T01:00:00Z" } }, stats: { additions: "1", deletions: null } },
  { sha: BASE, commit: { message: "one", author: { date: "2026-07-01T00:00:00Z" }, committer: {} } }, { sha: TIP, commit: { message: "", author: null } },
] };
const activity = (comments = [COMMENTS], reviews = [REVIEWS], commits = [COMMITS], more = []) => [TOKEN, PICTURES, ...more,
  api("/repos/acme/web/pulls/42/comments", ...comments), api("/repos/acme/web/pulls/42/reviews", ...reviews), api("/repos/acme/web/pulls/42/commits", ...commits), api("/repos/acme/web/pulls/42", pull())];
add("activity", "getChangeRequestActivity", get42, activity());
add("activity in part", "getChangeRequestActivity", get42, activity([{ comments: [{ id: 5 }] }], [{}, { status: 500 }], [{}]));
add("activity of a missing pull request", "getChangeRequestActivity", get42, activity([{}, { status: 404 }]), { results: true });
add("activity over pages", "getChangeRequestActivity", get42, activity([{ comments: [say("c1", "2026-07-02T00:00:00Z")], nextPageToken: "p 2" }], undefined, undefined, [api("/repos/acme/web/pulls/42/comments?pageSize=100&pageToken=p+2", { comments: [say("c9", "2026-07-01T00:00:00Z")] })]));

const FILES = { files: [
  { filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" }, { filename: "new.ts", status: "added", patch: "@@ -0,0 +1 @@\n+x\n" }, { filename: "gone.ts", status: "removed", patch: "@@ -1 +0,0 @@\n-x" },
  { filename: "to \"q\".ts", previousFilename: "from\t.ts", status: "renamed", patch: "", changes: 0 }, { filename: "c.ts", previousFilename: "a.ts", status: "copied", changes: "4", patch: "" },
  { filename: "same.ts", previousFilename: "same.ts", status: "modified", patch: "@@ -1 +1 @@\n-é\n+è" },
] };
const files = (body = FILES, more) => api("/repos/acme/web/pulls/42/files", body, more);
const again = api("/repos/acme/web/pulls/42", pull(), { repeat: true });
add("diff", "getDiff", get42, [TOKEN, files(), again]);
add("diff with a file too large", "getDiff", get42, [TOKEN, files({ files: [{ filename: "big.ts", status: "modified", changes: 9000 }] }), again]);
add("diff is kept for its version", "seq", { steps: [{ op: "getDiff", args: get42 }, { op: "getDiff", args: get42 }] }, [TOKEN, files(), again]);
add("diff read during a push is not kept", "seq", { steps: [{ op: "getDiff", args: get42 }, { op: "getDiff", args: get42 }] }, [TOKEN, files(), files({ files: [] }), api("/repos/acme/web/pulls/42", pull()), api("/repos/acme/web/pulls/42", pull({ version: { headSha: TIP, baseSha: BASE } }), { repeat: true })]);
add("diff without a version", "getDiff", get42, [TOKEN, files(), api("/repos/acme/web/pulls/42", pull({ version: null, base: { ref: "main" } }))]);
add("diff of a commit is kept", "seq", { steps: [{ op: "getDiff", args: { ...get42, commit: "a/b" } }, { op: "getDiff", args: { ...get42, commit: "a/b" } }] }, [TOKEN, api("/repos/acme/web/commits/a%2Fb/files", FILES)]);
add("diff failing", "getDiff", get42, [TOKEN, files({}, { status: 404 }), again]);

// Actions and other writes.
const OK = [TOKEN, { body: {}, repeat: true }];
const act = (name, more, replies = []) => add(`action ${name}`, "runAction", { ...get42, ...more }, [TOKEN, ...replies, api("/repos/acme/web/pulls/42", pull(), { method: "GET" }), { body: {}, repeat: true }]);
act("merge", { action: "merge" });
act("squash", { action: "merge", mergeMethod: "squash" });
act("merge of a stacked one", { action: "merge" }, [api("/repos/acme/web/pulls/42", pull({ stack: { parentPullRequest: { number: "41" } } })), api("/repos/acme/web/pulls/41", pull({ number: 41 }))]);
act("merge above a merged one", { action: "merge" }, [api("/repos/acme/web/pulls/42", pull({ stack: { parentPullRequest: { number: "41" } } }), { method: "GET" }), api("/repos/acme/web/pulls/41", pull({ number: 41, merged: true }))]);
act("merge refused", { action: "merge" }, [api("/repos/acme/web/pulls/42/merge", { message: "Required checks" }, { status: 409 })]);
for (const action of ["ready", "draft", "close", "reopen", "update-branch"]) act(action, { action });
add("a write drops what was read", "seq", { steps: [{ op: "getChangeRequestSummary", args: get42 }, { op: "runAction", args: { ...get42, action: "draft" } }, { op: "getChangeRequestSummary", args: get42 }, { op: "getChangeRequestSummary", args: get42 }] },
  [TOKEN, api("/repos/acme/web/pulls/42", {}, { method: "PATCH" }), api("/repos", pull()), api("/repos", pull({ draft: true }))]);
add("update title and body", "updateChangeRequest", { ...get42, title: "New", body: "é\n\u2028" }, OK);
add("update the body", "updateChangeRequest", { ...get42, body: "" }, OK);
add("comment", "comment", { ...get42, body: "Hello" }, OK);
add("comment answered with text", "comment", { ...get42, body: "Hello" }, [TOKEN, { body: "ok" }]);
add("comment answered with nothing", "comment", { ...get42, body: "Hello" }, [TOKEN, { body: "" }]);
add("edit comment", "updateComment", { ...get42, commentId: "a/1", commentKind: "issue-comment", body: "Hello" }, OK);
const drafts = [
  { path: "a.ts", position: { kind: "added", newLine: 4 }, body: "added" }, { path: "a.ts", position: { kind: "deleted", oldLine: 3 }, body: "deleted" },
  { path: "b.ts", position: { kind: "context", oldLine: 3, newLine: 5, side: "left" }, body: "left" }, { path: "b.ts", position: { kind: "context", oldLine: 3, newLine: 5, side: "right" }, body: "right" },
];
add("review with comments", "submitReview", { ...get42, verdict: "request-changes", body: "See below", comments: drafts }, OK);
for (const verdict of ["approve", "comment"]) add(`review ${verdict}`, "submitReview", { ...get42, verdict, body: "", comments: [] }, OK);
add("review refused", "submitReview", { ...get42, verdict: "approve", body: "", comments: [] }, [TOKEN, { status: 403, body: { message: "You wrote it." } }]);
add("reviewer candidates", "listReviewerCandidates", get42);
add("request reviewers", "setReviewerRequest", { ...get42, reviewers: [], requested: true });
add("reply", "replyToThread", { ...get42, threadId: "t1", body: "Done" }, OK);
add("reaction", "setReaction", { ...get42, content: "eyes", reacted: true });
add("resolve a thread", "setThreadResolution", { ...get42, threadId: "t/1", resolved: true }, OK);

// Repositories.
const real = { setup: REMOTE };
const context = { provider: { kind: "cursor-origin", name: "Cursor Origin", baseUrl: "https://cursor.com/codebase" }, remoteName: "up", remoteUrl: "git@origin.cursor.com:other/lib.git" };
for (const repository of ["acme/web", "  acme/web.git  ", "https://origin.cursor.com/acme/web/", "git@origin.cursor.com:acme/web.git", "ssh://git@origin.cursor.com/acme/web.git", "https://cursor.com/codebase/acme/web", "https://www.cursor.com/codebase/acme/web/", "https://cursor.com/codebase/acme/web/tree/main", "https://cursor.com/codebase/acme/web/blob/main/README.md"])
  add(`clone urls of ${repository}`, "sources.getRepositoryCloneUrls", { repository }, [TOKEN, api("/repos/acme/web", { name: "web" })]);
for (const repository of ["acme", "acme/web/x", "https://github.com/acme/web", "https://cursor.com/codebase/acme/web/pull/7", "acme/..", "a b/c", ""]) add(`clone urls of ${JSON.stringify(repository)}`, "sources.getRepositoryCloneUrls", { repository });
add("clone urls as Origin gives them", "sources.getRepositoryCloneUrls", { repository: "acme/web" }, [TOKEN, api("/repos/acme/web", REPOSITORY)]);
add("clone urls by owner", "sources.getRepositoryCloneUrls", { repository: "acme/web" }, [TOKEN, api("/repos/acme/web", { name: "Web", owner: { slug: "Acme" } })]);
for (const status of [404, 403, 500]) add(`clone urls answered ${status}`, "sources.getRepositoryCloneUrls", { repository: "acme/web" }, [TOKEN, api("/repos", { message: "x" }, { status })]);
const make = (more = {}) => ({ repository: "acme/web", visibility: "private", ...more });
const hidden = (body, more = {}) => api("/repos/acme/web", body, { method: "PATCH", ...more });
add("create repository", "sources.createRepository", make(), [TOKEN, api("/repos/acme", REPOSITORY, { method: "POST" }), hidden(REPOSITORY)]);
add("create repository in the user's namespace", "sources.createRepository", make({ repository: "web" }), [TOKEN, api("/namespaces", { namespaces: [{ namespace: { slug: "team", type: "team" } }, { namespace: { slug: "theo", type: "user" } }] }), api("/repos/theo", { name: "web" }, { repeat: true })]);
add("create repository without a namespace", "sources.createRepository", make({ repository: "web" }), [TOKEN, api("/namespaces", {})]);
add("create repository, private on the third try", "sources.createRepository", make(), [TOKEN, api("/repos/acme", REPOSITORY, { method: "POST" }), hidden({}, { status: 500 }), hidden({}, { status: 404 }), hidden(REPOSITORY)]);
add("create repository that stays internal", "sources.createRepository", make(), [TOKEN, api("/repos/acme", REPOSITORY, { method: "POST" }), hidden({}, { status: 500, repeat: true })]);
add("create repository, then rate limited", "sources.createRepository", make(), [TOKEN, api("/repos/acme", REPOSITORY, { method: "POST" }), hidden({}, { status: 429 })]);
add("create repository refused", "sources.createRepository", make(), [TOKEN, api("/repos/acme", { message: "Taken" }, { status: 409 })]);
add("create public repository", "sources.createRepository", make({ visibility: "public" }));
for (const repository of ["a/b/c", "/web", " "]) add(`create repository ${JSON.stringify(repository)}`, "sources.createRepository", make({ repository }));
add("default branch", "sources.getDefaultBranch", {}, [TOKEN, api("/repos/acme/web", REPOSITORY)], real);
add("default branch of a remote", "sources.getDefaultBranch", { context }, [TOKEN, api("/repos/other/lib", { name: "lib" })]);
add("default branch elsewhere", "sources.getDefaultBranch", {}, [], { setup: "git init -q . && git remote add origin https://github.com/acme/web.git" });
add("default branch without a remote", "sources.getDefaultBranch", {}, [], { setup: "git init -q ." });
for (const reference of ["42", " #42 ", "https://cursor.com/codebase/Acme/Web/pull/42"]) add(`source reference ${reference}`, "sources.getChangeRequest", { reference }, [TOKEN, api("/repos/acme/web/pulls/42", pull())], real);
for (const reference of ["0", "123/fix", "https://github.com/acme/web/pull/7", "feature"]) add(`source reference ${reference}`, "sources.getChangeRequest", { reference }, [], real);
for (const [name, more] of [["draft", { draft: true, head: { ref: "x" }, updatedAt: null }], ["merged", { merged: true, mergedAt: "2026-07-03T00:00:00Z", closedAt: "2026-07-03T00:00:00Z" }], ["with an odd time", { updatedAt: "soon" }]])
  add(`source pull request ${name}`, "sources.getChangeRequest", { reference: "42" }, [TOKEN, api("/repos", pull(more))], real);
add("source pull request missing", "sources.getChangeRequest", { reference: "42" }, [TOKEN, api("/repos", {}, { status: 404 })], real);
add("pull requests of a branch", "sources.listChangeRequests", { headSelector: "theo:fix/thing", state: "open" }, [TOKEN, api("/repos/acme/web/pulls?", { pullRequests: [pull(), pull({ number: 43 })] })], real);
add("pull requests of a named branch", "sources.listChangeRequests", { headSelector: "x", source: { refName: "fix/thing" }, state: "all", limit: 500, context }, [TOKEN, api("/repos/other/lib/pulls?", {})]);
add("pull requests failing", "sources.listChangeRequests", { headSelector: "fix", state: "open" }, [TOKEN, api("/repos", {}, { status: 429 })], real);
const create = { baseRefName: "main", headSelector: "fix/thing", title: "Fix", bodyFile: "$CWD/body.md" };
const withBody = { ...real, files: { "body.md": "Body\n" } };
add("create", "sources.createChangeRequest", create, OK, withBody);
add("create a draft in another repository", "sources.createChangeRequest", { ...create, draft: true, target: { refName: "trunk", repository: "other/lib" } }, OK, { files: { "body.md": "" } });
add("create without a body file", "sources.createChangeRequest", { ...create, bodyFile: "$CWD/none.md" }, [], real);
add("create refused", "sources.createChangeRequest", create, [TOKEN, { status: 422, body: { message: "No commits" } }], withBody);
const checkout = (name, args, replies = [cli("pr checkout", {})], more = real) => add(`checkout ${name}`, "sources.checkoutChangeRequest", args, replies, more);
checkout("by number", { reference: "#42" });
checkout("a branch by force", { reference: " fix/thing ", force: true });
checkout("through a remote", { reference: "https://cursor.com/codebase/Other/Lib/pull/9", context });
checkout("of another repository", { reference: "https://cursor.com/codebase/other/lib/pull/9" }, []);
checkout("of a flag", { reference: "--force" }, []);
checkout("refused", { reference: "42" }, [cli("pr checkout", { stderr: "\n  Error:  working tree is dirty\nhint", code: 1 })]);
checkout("refused with an answer", { reference: "42" }, [cli("pr checkout", { stdout: { error: { message: "Branch exists" } }, stderr: "failed", code: 1 })]);
checkout("refused silently", { reference: "42" }, [cli("pr checkout", { code: 1 })]);
const identity = (more = {}) => ({ canonicalKey: "origin.cursor.com/acme/web", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://origin.cursor.com/Acme/Web.git" }, provider: "cursor-origin", ...more });
add("identity", "sources.refineRepositoryIdentity", { identity: identity() });
add("identity of another host", "sources.refineRepositoryIdentity", { identity: identity({ provider: "github" }) });

// Discovery.
const version = cli("--version", { stdout: "\u001b[1morigin 1.2.3\u001b[0m\n" });
const status = (stdout, more = {}) => cli("auth status", { stdout, ...more });
add("probe", "drivers.probe", {}, [version, status(STATUS), TOKEN, api("/namespaces", { namespaces: [{ namespace: { slug: "theo", type: "user" } }] })]);
add("probe without a namespace", "drivers.probe", {}, [version, status(STATUS), TOKEN, api("/namespaces", {}, { status: 500 })]);
add("probe signed out", "drivers.probe", {}, [version, status({ authenticated: false }, { code: 1 })]);
add("probe with an odd status", "drivers.probe", {}, [cli("--version", { stderr: "1.0" }), status("?")]);
add("probe of a broken CLI", "drivers.probe", {}, [cli("--version", { stderr: "boom", code: 3 }), status(STATUS)]);
add("probe without the CLI", "drivers.probe", {}, [], { env: { PATH: "/usr/bin:/bin" } });

// The position a list hands back, as both sides must name it.
let h = 5381;
for (let i = NEXT.length; i; ) h = (h * 33) ^ NEXT.charCodeAt(--i);
const key = `${(((h & 0xbfffffff) | ((h >>> 1) & 0x40000000)) >>> 0).toString(36)}-${NEXT.length}`;
console.log(JSON.stringify(cases, null, 1).replace('"KEY"', JSON.stringify(key)));
