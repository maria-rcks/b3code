// Writes cases.json beside this file: node gen-cases.mjs
// Three set-ups: `fj` (its key file and HTTPS), `gt` (fj has no login), and discovery with what each case says.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const cases = [];
const add = (name, op, args, replies, more = {}) => cases.push({ name, op, args, replies, ...more });
const REPO = "maria/project";
const HOST = "forge.test";
const API = `https://${HOST}/api/v1/`;
const at = { repository: REPO, host: HOST };

// fj's key file is in HOME, which every case shares, so each case writes its own.
const KEYS = "../../home/.local/share/forgejo-cli/keys.json";
const keys = (hosts, aliases) => ({
  [KEYS]: JSON.stringify({ hosts: Object.fromEntries(Object.entries(hosts).map(([h, token]) => [h, { type: "Application", token }])), ...(aliases ? { aliases } : {}) }),
});
const FJ_FILES = keys({ [HOST]: "fj-token" });
const NO_FJ = keys({});
const whoami = { when: { match: "whoami" }, stdout: `currently signed in to maria@${HOST}\n`, repeat: true };

const get = (match, body, more = {}) => ({ when: { match }, body, ...more });
const on = (method, match, body = "", more = {}) => ({ when: { method, match }, body, ...more });
const LAST = { headers: { link: `<${API}x?page=1>; rel="first"` } };
const user = (login, more = {}) => ({ login, full_name: "", avatar_url: `https://${HOST}/a/${login}`, ...more });
const me = get("/api/v1/user", user("maria", { full_name: "Maria" }), { repeat: true });

/** A case through fj: `replies` answers the HTTP calls. */
const fj = (name, op, args, replies, more = {}) =>
  add(`fj ${name}`, op, { ...at, ...args }, [whoami, ...replies], { files: { ...FJ_FILES, ...more.files }, unordered: more.unordered ?? false, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "files" && k !== "unordered")) });

const ACCOUNTS = [{ host: `https://${HOST}`, user: "maria", active: true }];
const accounts = (list = ACCOUNTS) => ({ when: { match: "auth status --json" }, stdout: JSON.stringify(list), repeat: true });
const gtReply = (match, body, { status = 200, code = status < 300 ? 0 : 1, headers = "", repeat = false } = {}) => ({
  when: { match }, stdout: typeof body === "string" ? body : JSON.stringify(body), stderr: `HTTP/1.1 ${status} X\n${headers}`, code, repeat,
});
const gt = (name, op, args, replies, more = {}) => add(`gt ${name}`, op, { ...at, ...args }, [accounts(more.accounts), ...replies], { files: { ...NO_FJ, ...more.files }, ...(more.git ? { git: true } : {}), ...(more.setup ? { setup: more.setup } : {}), ...(more.after ? { after: more.after } : {}), ...(more.bins ? { bins: more.bins } : {}) });

// Fixtures: the shapes of the package's own tests.
const repository = (more = {}) => ({ full_name: REPO, permissions: { push: true, admin: false }, archived: false, ...more });
const label = (id, name, more = {}) => ({ id, name, color: "ff0000", description: "", ...more });
const pull = (number = 42, more = {}) => ({
  number, title: `Pull ${number}`, body: "Body", html_url: `https://${HOST}/${REPO}/pulls/${number}`, user: user("maria"), state: "open", draft: false, merged: false, mergeable: true,
  is_locked: false, head: { ref: "feature", label: "feature", sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", repo: repository() }, base: { ref: "release/1.0", label: "release/1.0", sha: "bbbb", repo: repository() },
  merge_base: "bbbb", created_at: "2026-10-12T02:00:00+02:00", updated_at: "2026-10-13T00:00:00Z", closed_at: null, merged_at: null, merge_commit_sha: null, merged_by: null, additions: 5, deletions: 2,
  changed_files: 1, comments: 0, labels: [label(1, "bug"), label(9, "team", { description: "Org" })], requested_reviewers: [user("ana"), user("")], ...more,
});
const P = "repos/maria/project/pulls/42";
const I = "repos/maria/project/issues/42";
const fjPull = (more, reply) => ({ when: { method: "GET", match: `${API}${P}` }, body: pull(42, more), ...reply });

// Descriptions
for (const op of ["describe", "sources.describe", "drivers.describe", "issues.describe"]) add(op, op, {}, [], { files: NO_FJ });

// Which server and account
fj("viewer", "getViewer", {}, [me]);
fj("viewer invalid answer", "getViewer", {}, [get("/user", { name: 1 })]);
fj("viewer not json", "getViewer", {}, [get("/user", "<html>")]);
for (const [status, body] of [[401, ""], [403, { message: "no" }], [404, "gone"], [429, "slow"], [500, "boom"], [500, ""], [302, ""]]) fj(`status ${status}${body ? " text" : ""}`, "getChangeRequestSummary", { number: 42 }, [{ when: { match: P }, status, body }]);
fj("follows a renamed repository", "comment", { number: 42, body: "hi" }, [
  { when: { method: "POST", match: `${I}/comments` }, status: 307, headers: { location: "/api/v1/repos/maria/renamed/issues/42/comments" } },
  { when: { method: "POST", match: "renamed" }, status: 201, body: {} },
]);
fj("keeps the token from another origin", "getChangeRequestSummary", { number: 42 }, [{ when: { match: P }, status: 302, headers: { location: "https://evil.test/api/v1/user" } }]);
fj("keeps the token below the API", "getChangeRequestSummary", { number: 42 }, [{ when: { match: P }, status: 302, headers: { location: "/login" } }]);
fj("gives up after five redirects", "getChangeRequestSummary", { number: 42 }, [{ when: { match: "maria" }, status: 301, headers: { location: `/api/v1/${P}` }, repeat: true }]);
fj("dropped connection", "getChangeRequestSummary", { number: 42 }, [{ when: { match: P }, drop: true }]);
fj("whoami fails", "getViewer", {}, [], { replaces: true });
cases.at(-1).replies = [{ when: { match: "whoami" }, stderr: "error: token expired", code: 1 }];
fj("whoami unauthorized", "getViewer", {}, []);
cases.at(-1).replies = [{ when: { match: "whoami" }, stderr: "401 Unauthorized", code: 1 }];
add("fj path traversal", "getChangeRequestSummary", { ...at, repository: "../..", number: 42 }, [whoami], { files: FJ_FILES });
fj("renews its token", "getViewer", {}, [me]);
cases.at(-1).replies[0] = { ...whoami, files: { ".local/share/forgejo-cli/keys.json": keys({ [HOST]: "renewed" })[KEYS] } };
fj("mounted path is routed away", "getChangeRequestSummary", { repository: "maria/project", number: 42 }, [fjPull()]);
add("fj broken keys and fj installed", "getViewer", at, [{ when: { match: "fj version" }, stdout: "fj 0.6" }], { files: { [KEYS]: "{" } });
add("fj broken keys and no fj", "getViewer", at, [accounts(), gtReply("gt api", user("maria"))], { files: { [KEYS]: '{"hosts":{"forge.test":{"type":"Other","token":"x"}}}' }, bins: ["gt"] });
add("fj login but no fj falls back to gt", "getViewer", at, [accounts(), gtReply("gt api", user("maria"))], { files: FJ_FILES, bins: ["gt"] });
add("no CLI at all", "getViewer", at, [], { files: NO_FJ, bins: ["tea"] });
gt("viewer", "getViewer", {}, [gtReply("/api/v1/user", user("maria"))]);
gt("no login for the host", "getViewer", { host: "other.test" }, []);
gt("signed out", "getViewer", {}, [], { accounts: [] });
gt("no usable credential", "getViewer", {}, [{ when: { match: "gt api" }, stderr: "no token", code: 4 }]);
gt("no status", "getViewer", {}, [{ when: { match: "gt api" }, stderr: "dial tcp", code: 1 }]);
gt("cut after answering", "getViewer", {}, [gtReply("gt api", "{", { status: 200, code: 1 })]);
for (const [status, body] of [[400, "bad"], [401, ""], [403, ""], [404, ""], [429, ""], [502, ""]]) gt(`status ${status}`, "getChangeRequestSummary", { number: 42 }, [gtReply("gt api", body, { status })]);
gt("environment token names no user", "getViewer", {}, [gtReply("gt api", user("maria"))], { accounts: [{ host: `https://${HOST}`, user: "", active: true }] });
gt("two accounts use the active one", "getViewer", {}, [gtReply("gt api", user("bot"))], { accounts: [{ host: `https://${HOST}`, user: "maria", active: false }, { host: `https://${HOST}`, user: "bot", active: true }] });
add("gt is another program", "getViewer", at, [{ when: { match: "auth status" }, stderr: "unknown", code: 1 }, { when: { match: "gt version" }, stderr: "unknown", code: 1 }], { files: NO_FJ });
add("gt is broken", "getViewer", at, [{ when: { match: "auth status" }, stderr: "bad yaml", code: 1 }, { when: { match: "gt version" }, stdout: "gt 2.0" }], { files: NO_FJ });
gt("mounted server", "getChangeRequestSummary", { repository: "git/maria/project", number: 42 }, [gtReply("gt api", pull())], { accounts: [{ host: `https://${HOST}/git`, user: "maria", active: true }], setup: `git init -q && git remote add origin https://${HOST}/git/maria/project.git` });
gt("host from the checkout's remotes", "getViewer", { repository: "" }, [gtReply("gt api", user("maria"))], { setup: `git init -q && git remote add origin https://${HOST}/maria/project.git && git remote add up https://${HOST}/up/project.git` });

// Pull request reads
const VARIANTS = {
  open: {},
  "merged by a deleted account": { state: "closed", merged: true, merged_at: "2026-10-14T00:00:00Z", closed_at: "2026-10-14T00:00:00Z", merge_commit_sha: "cccc", merged_by: user("ana"), user: null },
  "closed fork": { state: "closed", closed_at: "2026-10-14T00:00:00Z", head: { ref: "refs/pull/42/head", label: "gone", sha: "", repo: null }, mergeable: false },
  "deleted branch": { head: { ref: "refs/pull/42/head", label: "gone", sha: "dddd", repo: repository({ full_name: "ana/project" }) } },
  agit: { flow: 1, head: { ref: "refs/pull/42/head", label: "maria/topic", sha: "dddd", repo: repository() } },
  "old server": { title: "WIP: x", draft: undefined, mergeable: undefined, additions: null, deletions: undefined, changed_files: undefined, labels: null, requested_reviewers: null, merge_base: undefined, is_locked: undefined, body: null },
};
for (const [name, more] of Object.entries(VARIANTS)) {
  fj(`summary ${name}`, "getChangeRequestSummary", { number: 42 }, [fjPull(more)]);
  fj(`preview ${name}`, "getChangeRequestPreview", { number: 42 }, [fjPull(more)]);
}
for (const [name, more] of Object.entries({ "no title": { title: undefined }, "null merged": { merged: null }, "head without repo": { head: { ref: "a", sha: "b" } }, "text id label": { labels: [{ id: "1", name: "x" }] }, "null draft": { draft: null } }))
  fj(`summary refused ${name}`, "getChangeRequestSummary", { number: 42 }, [fjPull(more)]);

const status = (context, state, more = {}) => ({ id: 1, context, status: state, description: "", target_url: "/maria/project/actions/runs/1", updated_at: "2026-10-12T00:00:00Z", ...more });
const STATUSES = [
  status("ci/build", "success", { id: 5 }), status("ci/build", "pending", { id: 4 }), status("ci/test", "failure"), status("ci/lint", "warning", { target_url: null }), status("", "skipped", { description: "why" }),
  status("ci/old", "error", { target_url: "https://ci.test/1" }), status("ci/new", "odd", { target_url: "http://[" }), status("ci/build", "failure", { id: 3, updated_at: "2026-10-11T00:00:00Z" }),
];
const statuses = (rows = STATUSES) => get("/statuses/", rows, LAST);
const branch = (body = {}, more = {}) => get("/branches/release/1.0", body, more);
const timeline = (types) => get("/timeline", types.map((type) => ({ type })), LAST);
const POLICY = { enable_status_check: true, status_check_contexts: ["ci/*", "deploy", "deploy"] };
const opts = { unordered: true };
fj("checks", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses(), branch()], opts);
fj("checks required", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses(), branch(POLICY)], opts);
fj("checks unsupported pattern", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses(), branch({ ...POLICY, status_check_contexts: ["ci/[ab]", "ci/*"] })], opts);
fj("checks policy off", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses(), branch({ ...POLICY, enable_status_check: false })], opts);
fj("checks branch forbidden", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses([]), branch("", { status: 403 })], opts);
fj("checks branch missing", "getChangeRequestChecks", { number: 42 }, [fjPull(), statuses(), branch("", { status: 404 })], opts);
fj("checks pages without link", "getChangeRequestChecks", { number: 42 }, [fjPull(), get("&page=1", [status("a", "success")]), get("&page=2", [status("b", "success")]), get("&page=3", []), branch()], opts);
const ordered3 = (pullMore, repoMore, rest) => [me, fjPull(pullMore), ...rest, { when: { match: `${API}repos/maria/project` }, body: repository(repoMore) }];
fj("detail", "getChangeRequest", { number: 42 }, ordered3({}, {}, [statuses(), branch(POLICY), timeline(["comment", "pull_scheduled_merge"])]), opts);
fj("detail cancelled auto-merge", "getChangeRequest", { number: 42 }, ordered3({ merge_base: "older" }, { allow_fast_forward_only_merge: true, allow_merge_commits: false, allow_squash_merge: false, allow_rebase: false, allow_rebase_update: true }, [statuses([]), branch(), timeline(["pull_scheduled_merge", "pull_cancel_scheduled_merge"])]), opts);
fj("detail no timeline", "getChangeRequest", { number: 42 }, ordered3({ merge_base: undefined }, {}, [statuses([]), branch(), get("/timeline", "", { status: 404 })]), opts);
fj("detail merged", "getChangeRequest", { number: 42 }, ordered3(VARIANTS["merged by a deleted account"], {}, [statuses([]), branch()]), opts);
const PERMISSIONS = {
  writer: [{ user: user("ana") }, {}], author: [{}, { permissions: { push: false, admin: false } }], stranger: [{ user: user("ana") }, { permissions: undefined }],
  "locked stranger": [{ user: user("ana"), is_locked: true }, { permissions: { push: false, admin: false } }], archived: [{}, { archived: true }], "rebase update": [{}, { allow_rebase_update: true }],
};
for (const [name, [p, r]] of Object.entries(PERMISSIONS)) fj(`permissions ${name}`, "getViewerPermissions", { number: 42 }, ordered3(p, r, []), opts);

const list = { state: "open", involvement: "all", viewer: "maria", limit: 2 };
const rows = (...numbers) => numbers.map((n) => pull(n, { state: "open" }));
fj("list", "listChangeRequests", list, [get("&page=1", rows(1, 2, 3), LAST)]);
fj("list next page", "listChangeRequests", { ...list, limit: 3, cursor: { updatedBefore: "x", delivered: 4 } }, [get("&page=1", rows(1, 2, 3)), get("&page=2", rows(4, 5, 6)), get("&page=3", [null, pull(7)]), get("&page=4", [])]);
fj("list empty", "listChangeRequests", list, [get("&page=1", null)]);
fj("list merged", "listChangeRequests", { ...list, state: "merged", limit: 5 }, [get("state=closed", [pull(1, { state: "closed" }), pull(2, { state: "closed", merged: true })], LAST)]);
fj("list closed", "listChangeRequests", { ...list, state: "closed", limit: 5 }, [get("state=closed", [pull(1, { state: "closed" }), pull(2, { state: "closed", merged: true })], LAST)]);
fj("list all", "listChangeRequests", { ...list, state: "all", limit: 5 }, [get("state=all", [pull(1, { state: "closed" }), pull(2)], LAST)]);
fj("list refused row", "listChangeRequests", list, [get("&page=1", [{ number: 1 }])]);
const labels = (repo, org) => [get("repos/maria/project/labels", repo, LAST), get("orgs/maria/labels", org, LAST)];
fj("list by label and author", "listChangeRequests", { ...list, filters: { labels: [["a", "b"], [" Bug "]], author: "@me" } }, [...labels([label(1, "bug")], [label(9, "team")]), get("/pulls?", [], LAST)], opts);
fj("list by ambiguous label", "listChangeRequests", { ...list, filters: { labels: [["bug"]] } }, [...labels([label(1, "bug")], [label(9, "Bug")]), get("/pulls?", [], LAST)], opts);
fj("list with unreadable labels", "listChangeRequests", { ...list, filters: { labels: [["bug"]] } }, [get("/labels", "", { status: 500, repeat: true }), get("/pulls?", [], LAST)], { results: true });
fj("list by nobody", "listChangeRequests", { ...list, filters: { author: "no body~'" } }, [get("/pulls?", "user does not exist", { status: 400 })]);
fj("list bad request", "listChangeRequests", list, [get("/pulls?", "bad", { status: 400 })]);

const comment = (id, more = {}) => ({ id, body: `c${id}`, user: user("ana"), created_at: `2026-10-12T00:0${id % 10}:00Z`, updated_at: `2026-10-12T00:0${id % 10}:00Z`, html_url: `https://${HOST}/c/${id}`, ...more });
const review = (id, state, more = {}) => ({ id, body: "r", user: user("ana"), state, submitted_at: "2026-10-12T00:05:30Z", html_url: `https://${HOST}/x#issuecomment-${id}00`, comments_count: 0, ...more });
const inline = (id, more = {}) => ({ ...comment(id), path: "a.ts", position: 3, original_position: 2, commit_id: "a", original_commit_id: "b", resolver: null, ...more });
const commit = (sha, more = {}) => ({ sha, author: user("maria"), commit: { message: "Head\n\nbody", committer: { date: "2026-10-12T00:00:00+01:00" } }, parents: [{ sha: "p1" }], stats: { additions: 1, deletions: 2 }, ...more });
const thumbs = [{ content: "+1", user: user("maria") }, { content: "+1", user: user("ana") }, { content: "eyes", user: null }, { content: "odd", user: user("ana") }];
fj("activity", "getChangeRequestActivity", { number: 42 }, [
  me, get(`${I}/comments`, [comment(8, { updated_at: "2026-10-13T00:00:00Z" }), comment(1, { user: null, html_url: "" })]), get(`${P}/reviews/7/comments`, [inline(3), inline(4, { position: 0, original_position: 5, resolver: user("maria") }), inline(5, { position: 0, original_position: 0 })]),
  get(`${P}/reviews?`, [review(7, "REQUEST_CHANGES", { comments_count: 3 }), review(8, "PENDING", { comments_count: 1 }), review(9, "REQUEST_REVIEW"), review(6, "COMMENT", { html_url: "" }), review(5, "APPROVED", { dismissed: true })], LAST),
  get(`${P}/commits?`, [commit("s1"), commit("s2", { author: null, stats: null })], LAST), get(`${I}/reactions`, thumbs, LAST), get("/issues/comments/3/reactions", thumbs), get("/issues/comments/", null, { repeat: true }),
], opts);
fj("activity empty", "getChangeRequestActivity", { number: 42 }, [me, get(`${I}/comments`, null), get("/reviews", [], LAST), get("/commits?", null, LAST), get(`${I}/reactions`, null, LAST)], opts);

// Files
const DIFF = "diff --git a/a.ts b/a.ts\nindex 111..222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\nindex 333..000\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
fj("diff", "getDiff", { number: 42 }, [get(`${P}.diff`, DIFF)]);
fj("diff of a commit", "getDiff", { number: 42, commit: "abc" }, [get("git/commits/abc.diff", DIFF)]);
fj("diff missing", "getDiff", { number: 42 }, [get(`${P}.diff`, "", { status: 404 })]);
const KIB = "x".repeat(1024);
fj("diff past the limit", "getDiff", { number: 42 }, [get(`${P}.diff`, KIB, { times: 8193 })]);
fj("diff at the limit", "getFileRevisions", { number: 42, paths: ["a"] }, [get(`${P}.diff`, KIB, { times: 8192 })]);
gt("diff past the limit", "getDiff", { number: 42 }, [{ ...gtReply("gt api", ""), pad: [KIB, 16385] }]);
fj("file revisions", "getFileRevisions", { number: 42, paths: ["a.ts", "other.ts"] }, [get(`${P}.diff`, DIFF)]);
const file = (text) => ({ content: Buffer.from(text).toString("base64").replace(/(.{8})/g, "$1\n"), encoding: "base64" });
const change = { number: 42, changeType: "change", oldPath: "src/old é.ts", newPath: "src/new.ts" };
fj("file contents", "getDiffFileContents", change, [fjPull(), get("ref=bbbb", file("old text é")), get("ref=aaaa", file("new text"))], opts);
fj("file contents of a fork", "getDiffFileContents", { ...change, changeType: "new" }, [fjPull({ head: { ref: "f", sha: "dddd", repo: repository({ full_name: "ana/project" }) } }), get("ana/project/contents", file("new text"))], opts);
fj("file contents deleted", "getDiffFileContents", { ...change, changeType: "deleted" }, [fjPull({ merge_base: "" }), get("ref=bbbb", file("old"))], opts);
fj("file contents of a commit", "getDiffFileContents", { ...change, commit: "abc" }, [fjPull(), get("git/commits/abc?", commit("abc")), get("ref=p1", file("old")), get("ref=abc", file("new"))], opts);
fj("file contents of a root commit", "getDiffFileContents", { ...change, commit: "abc" }, [fjPull(), get("git/commits/abc?", commit("abc", { parents: [] })), get("ref=abc", file("new"))], opts);
fj("file contents not base64", "getDiffFileContents", { ...change, changeType: "deleted" }, [fjPull(), get("ref=bbbb", { content: "x", encoding: "none" })], opts);

// Pull request writes
const act = (name, args, replies, more) => fj(`action ${name}`, "runAction", { number: 42, ...args }, replies, more);
const repoReply = (more) => ({ when: { method: "GET", match: `${API}repos/maria/project` }, body: repository(more) });
act("merge", { action: "merge" }, [repoReply(), on("POST", "/merge")]);
for (const mergeMethod of ["squash", "rebase", "fast-forward", "merge"]) act(`merge ${mergeMethod}`, { action: "merge", mergeMethod, expectedHeadSha: "abc" }, [repoReply({ default_delete_branch_after_merge: true }), on("POST", "/merge")]);
act("merge refused", { action: "merge" }, [repoReply(), on("POST", "/merge", "not allowed", { status: 405 })]);
act("merge whose branch stays", { action: "merge" }, [repoReply({ default_delete_branch_after_merge: true }), on("POST", "/merge", "no", { status: 403 }), fjPull({ merged: true })]);
act("merge refused with deletion", { action: "merge" }, [repoReply({ default_delete_branch_after_merge: true }), on("POST", "/merge", "no", { status: 409 }), fjPull()]);
act("enable auto-merge", { action: "enable-auto-merge", mergeMethod: "squash" }, [repoReply(), on("POST", "/merge")]);
act("disable auto-merge", { action: "disable-auto-merge" }, [on("DELETE", "/merge", "", { status: 204 })]);
act("close", { action: "close" }, [on("PATCH", P, pull(42, { state: "closed", closed_at: "2026-10-14T00:00:00Z", mergeable: false }))]);
act("reopen", { action: "reopen" }, [on("PATCH", P, pull())]);
act("close with no body", { action: "close" }, [on("PATCH", P, "")]);
act("update", { action: "update-branch" }, [on("POST", "/update?style=merge")]);
act("update by rebase", { action: "update-branch", updateMethod: "rebase" }, [on("POST", "/update?style=rebase")]);
for (const action of ["ready", "draft", "revert"]) act(action, { action }, []);
fj("edit", "updateChangeRequest", { number: 42, title: "T \"q\" é", body: "" }, [on("PATCH", P, pull())]);
fj("edit title", "updateChangeRequest", { number: 42, title: "T" }, [on("PATCH", P, pull())]);
fj("comment", "comment", { number: 42, body: "line\n\ttab \u0001 é </x>" }, [on("POST", `${I}/comments`, {}, { status: 201 })]);
fj("edit comment", "updateComment", { number: 42, commentId: "7", commentKind: "issue-comment", body: "b" }, [on("PATCH", "issues/comments/7", {})]);
fj("review", "submitReview", { number: 42, verdict: "request-changes", body: "b", expectedHeadSha: "eee", comments: [
  { path: "n.ts", oldPath: "o.ts", body: "1", position: { kind: "added", newLine: 3 } }, { path: "n.ts", oldPath: "o.ts", body: "2", position: { kind: "deleted", oldLine: 4 } },
  { path: "n.ts", body: "3", position: { kind: "context", oldLine: 5, newLine: 6, side: "left" } }, { path: "n.ts", body: "4", position: { kind: "context", oldLine: 5, newLine: 6, side: "right" } },
] }, [fjPull(), on("POST", "/reviews", {})]);
for (const verdict of ["approve", "comment"]) fj(`review ${verdict}`, "submitReview", { number: 42, verdict, body: "", comments: [] }, [fjPull(), on("POST", "/reviews", {})]);
fj("reviewers", "listReviewerCandidates", { number: 42 }, [fjPull(), get("/assignees", [user("maria"), user("ana", { full_name: "Ana" }), user("bo"), user("")])], opts);
for (const requested of [true, false]) fj(`reviewer request ${requested}`, "setReviewerRequest", { number: 42, reviewers: [{ id: "ana", kind: "user" }], requested }, [on(requested ? "POST" : "DELETE", "/requested_reviewers", "", { status: 204 })]);
fj("label candidates", "listLabelCandidates", { number: 42 }, [fjPull(), ...labels([label(1, "bug"), label(2, "docs", { color: null })], [label(9, "team"), label(8, "bug")])], opts);
fj("repository labels", "listRepositoryLabels", {}, labels([label(1, "bug")], [label(9, "team")]), opts);
for (const code of [404, 403, 500]) fj(`repository labels org ${code}`, "listRepositoryLabels", {}, [get("repos/maria/project/labels", [label(1, "bug")], LAST), get("orgs/", "", { status: code })], code === 500 ? { results: true } : opts);
fj("authors", "searchRepositoryAuthors", {}, [get("/assignees", [user("ana")])]);
fj("authors by name", "searchRepositoryAuthors", { query: " a b&c~ " }, [get("users/search", { data: [user("ana"), user("")], ok: true })]);
fj("authors more", "searchRepositoryAuthors", { query: "a" }, [get("users/search", { data: [user("ana")] }, { headers: { link: '<x>; rel="next"' } })]);
fj("authors none", "searchRepositoryAuthors", { query: "a" }, [get("users/search", { data: null })]);
fj("add labels", "setLabels", { number: 42, labels: ["docs", "team"], applied: true }, [...labels([label(2, "docs")], [label(9, "team")]), on("POST", `${I}/labels`, [])], opts);
fj("add unknown label", "setLabels", { number: 42, labels: ["docs", "none"], applied: true }, labels([label(2, "docs")], []), opts);
fj("remove labels", "setLabels", { number: 42, labels: ["bug", "team"], applied: false }, [fjPull({}, { repeat: true }), ...labels([label(1, "bug")], [label(9, "team")]), on("DELETE", `${I}/labels/1`, "", { status: 204 }), on("PUT", `${I}/labels`, [])], opts);
fj("remove repository label", "setLabels", { number: 42, labels: ["bug"], applied: false }, [fjPull(), ...labels([label(1, "bug")], []), on("DELETE", `${I}/labels/1`, "", { status: 204 })], opts);
const react = (name, args, replies) => fj(`react ${name}`, "setReaction", { number: 42, content: "thumbs-up", reacted: true, ...args }, replies);
react("to the pull request", {}, [on("POST", `${I}/reactions`, {})]);
react("off a comment", { subjectId: "7", reacted: false, content: "rocket" }, [on("DELETE", "issues/comments/7/reactions", "", { status: 200 })]);
react("to a review", { subjectId: "review:7" }, [get(`${P}/reviews/7`, review(7, "COMMENT")), on("POST", "issues/comments/700/reactions", {})]);
react("to a review without a comment", { subjectId: "review:7" }, [get(`${P}/reviews/7`, review(7, "COMMENT", { html_url: "" }))]);
react("to a bad review", { subjectId: "review:x" }, []);
react("to a bad comment", { subjectId: "07" }, []);
fj("reply", "replyToThread", { number: 42, threadId: "1", body: "b" }, []);
fj("resolve", "setThreadResolution", { number: 42, threadId: "1", resolved: true }, []);
gt("comment", "comment", { number: 42, body: "hi é" }, [gtReply("--method POST", {}, { status: 201 })]);
gt("list with link", "listChangeRequests", { ...list, limit: 3 }, [gtReply("page=1", rows(1, 2), { headers: 'Link: <x>; rel="next"\n' }), gtReply("page=2", rows(3, 4), { headers: 'link: <x>; rel="prev"\n' })]);


// Issues
const issueArgs = (more = {}) => ({ host: HOST, scope: REPO, key: "7", ...more });
const N = "repos/maria/project/issues/7";
const issue = (number = 7, more = {}) => ({
  number, title: `Issue ${number}`, body: "Body", html_url: `https://${HOST}/${REPO}/issues/${number}`, user: user("maria"), state: "open", created_at: "2026-10-12T00:00:00Z", updated_at: "2026-10-13T02:00:00+02:00",
  closed_at: null, assignees: [user("ana")], labels: [label(1, "bug")], comments: 2, is_locked: false, pull_request: null, ...more,
});
const fi = (name, op, args, replies, more = {}) =>
  add(`fj issues ${name}`, `issues.${op}`, issueArgs(args), [whoami, ...replies], { files: FJ_FILES, ...more });
const query = { involvement: "all", viewer: "maria", state: "open", limit: 30, sort: "updated" };
const TOTAL = (n) => ({ headers: { "x-total-count": String(n) } });
fi("viewer", "getViewer", {}, [me]);
fi("list", "listIssues", query, [get("/issues?", [issue(1), issue(2, { pull_request: { merged: false } }), issue(3, { user: null, body: undefined, assignees: null, labels: null, comments: undefined, closed_at: "2026-10-14T00:00:00Z", state: "closed" })], TOTAL(3))]);
fi("list more by total", "listIssues", { ...query, cursor: "2:2" }, [get("page=2", [issue(1), issue(2)], TOTAL(9))]);
fi("list more by link", "listIssues", { ...query, cursor: "3" }, [get("page=3", [issue(1)], { headers: { link: '<x>; rel="next"' } })]);
fi("list full page", "listIssues", query, [get("page=1", Array.from({ length: 50 }, (_, i) => issue(i + 1)))]);
fi("list filters", "listIssues", { ...query, state: "all", sort: "created", involvement: "authored", query: " crash & burn ", labels: ["bug", "a b"], assignee: "ana" }, [get("/issues?", [issue(1), issue(2, { labels: [label(1, "bug"), label(2, "a b")] })], TOTAL(2))]);
fi("list assigned", "listIssues", { ...query, involvement: "assigned", state: "closed" }, [get("/issues?", [issue(1)], TOTAL(1))]);
fi("list assigned to me and another", "listIssues", { ...query, involvement: "assigned", assignee: "ana" }, [get("/issues?", [issue(1), issue(2, { assignees: [user("ana"), user("Maria")] })], TOTAL(2))]);
fi("list mentioned", "listIssues", { ...query, involvement: "mentioned" }, [get("/issues?", [], TOTAL(0))]);
for (const cursor of ["0", "x", "1:"]) fi(`list bad cursor ${cursor}`, "listIssues", { ...query, cursor }, []);
const repoGet = (more) => ({ when: { method: "GET", match: `${API}${"repos/maria/project"}` }, body: repository(more) });
const noIssues = get("/issues?", "", { status: 404 });
fi("list with an external tracker", "listIssues", query, [noIssues, repoGet({ external_tracker: { url: "x" } })]);
fi("list with issues off", "listIssues", query, [noIssues, repoGet({ has_issues: false })]);
fi("list of nothing", "listIssues", query, [noIssues, repoGet()]);
fi("list of no repository", "listIssues", query, [noIssues, get("maria/project", "", { status: 404 })]);
fi("list refused row", "listIssues", query, [get("/issues?", [{ number: 1 }])]);
fi("list rate limited", "listIssues", query, [get("/issues?", "", { status: 429 })]);

const entry = (id, type, more = {}) => ({ id, type, body: "", user: user("ana"), created_at: "2026-10-12T00:00:00Z", html_url: "", ...more });
const cites = (number, more = {}) => ({ number, html_url: "x", pull_request: { merged: false }, repository: { full_name: REPO }, ...more });
const TIMELINE = [
  entry(1, "comment"), entry(2, "close"), entry(3, "reopen", { user: null }), entry(4, "assignees", { assignee: user("bo") }), entry(5, "assignees", { assignee: user("bo"), removed_assignee: true }),
  entry(6, "change_title", { new_title: "New" }), entry(7, "label", { body: "1", label: label(1, "bug") }), entry(8, "label", { label: label(1, "bug") }), entry(9, "issue_ref", { ref_issue: cites(3, { pull_request: null }) }),
  entry(10, "commit_ref"), entry(11, "pull_ref", { ref_issue: cites(42) }), entry(12, "pull_ref", { ref_issue: cites(42) }), entry(13, "pull_ref", { ref_issue: cites(5, { repository: { full_name: "ana/other" } }) }), entry(14, "pull_ref", { ref_issue: cites(6) }),
];
const linked = [get("maria/project/pulls/42", pull(42)), get("ana/other/pulls/5", pull(5, { state: "closed", merged: true, draft: undefined })), get("pulls/6", "", { status: 404 })];
const conversation = (comments) => [get(`${N}/comments`, comments), get("/issues/comments/3/reactions", thumbs), get("/issues/comments/", [], { repeat: true })];
const detailReplies = (issueMore, repoMore, events, comments) => [
  me, get(`${N}/reactions`, thumbs), ...conversation(comments), get("/timeline?limit=50&page=1", events), get("/timeline?limit=50&page=2", []), ...linked,
  { when: { method: "GET", match: `${API}${N}` }, body: issue(7, issueMore) }, repoGet(repoMore),
];
fi("detail", "getIssue", {}, detailReplies({}, {}, TIMELINE, [comment(2), comment(3), comment(4, { user: null })]), opts);
fi("detail of a locked issue", "getIssue", {}, detailReplies({ is_locked: true, user: user("ana"), body: null }, { permissions: { push: false, admin: false } }, [], []), opts);
fi("detail of my issue", "getIssue", {}, detailReplies({}, { permissions: { push: false, admin: false } }, [], []), opts);
fi("detail in an archive", "getIssue", {}, detailReplies({}, { archived: true }, [], []), opts);
const many = Array.from({ length: 60 }, (_, i) => comment(i + 1, { created_at: `2026-10-12T00:${String(i).padStart(2, "0")}:00Z` }));
fi("detail with older comments", "getIssue", {}, detailReplies({}, {}, [], many), opts);
fi("detail of a pull request", "getIssue", {}, [me, { when: { method: "GET", match: `${API}${N}` }, body: issue(7, { pull_request: { merged: false } }) }, repoGet(), get("/timeline", [], { repeat: true }), get("/reactions", [])], { results: true });
fi("detail of no number", "getIssue", { key: "abc" }, []);
fi("detail missing", "getIssue", {}, [me, get(N, "", { status: 404, repeat: true }), repoGet()], { results: true });
const at11 = `${Date.parse("2026-10-12T00:10:00Z")}.11`;
fi("older comments", "getComments", { cursor: at11 }, [me, ...conversation(many)], opts);
fi("older comments past a deleted one", "getComments", { cursor: at11 }, [me, ...conversation(many.filter((c) => c.id !== 11))], opts);
fi("older comments bad cursor", "getComments", { cursor: "9" }, []);
fi("older comments of no issue", "getComments", { key: "x", cursor: at11 }, []);
const pages = (repo, org = []) => [get("repos/maria/project/labels", repo, TOTAL(repo.length)), get("orgs/maria/labels", org, TOTAL(org.length))];
const make = { title: "T", body: "b", labels: [], assignees: ["ana"] };
fi("create", "create", make, [on("POST", "/issues", issue(9), { status: 201 })]);
fi("create with labels", "create", { ...make, labels: ["team", "bug"] }, [...pages([label(1, "bug"), label(2, "docs")], [label(9, "team"), label(8, "bug")]), on("POST", "/issues", issue(9), { status: 201 })]);
fi("create with labels on two pages", "create", { ...make, labels: ["docs"] }, [get("labels?limit=50&page=1", [label(1, "bug")], TOTAL(2)), get("labels?limit=50&page=2", [label(2, "docs")], TOTAL(2)), on("POST", "/issues", issue(9))]);
fi("create with an unknown label", "create", { ...make, labels: ["none"] }, pages([label(1, "bug")]));
fi("create with labels and no organization", "create", { ...make, labels: ["none"] }, [get("repos/maria/project/labels", [], TOTAL(0)), get("orgs/", "", { status: 403 })]);
fi("create refused", "create", make, [on("POST", "/issues", "locked", { status: 423 })]);
fi("create odd answer", "create", make, [on("POST", "/issues", {})]);
fi("comment", "comment", { body: "b" }, [on("POST", `${N}/comments`, {})]);
fi("comment on no issue", "comment", { key: "0", body: "b" }, []);
fi("update everything", "update", { title: "T", body: "b", labels: ["bug"], assignees: [] }, [...pages([label(1, "bug")]), on("PATCH", N, {}), on("PUT", `${N}/labels`, [])]);
fi("update labels away", "update", { labels: [] }, [on("PUT", `${N}/labels`, [])]);
fi("update title", "update", { title: "T" }, [on("PATCH", N, {})]);
fi("update unknown label", "update", { title: "T", labels: ["x"] }, pages([]));
for (const state of ["Open", "Closed", "Done"]) fi(`state ${state}`, "setState", { state }, [on("PATCH", N, {})]);
fi("react", "setReaction", { content: "heart", reacted: true }, [on("POST", `${N}/reactions`, {})]);
fi("react off a comment", "setReaction", { subjectId: "12", content: "hooray", reacted: false }, [on("DELETE", "comments/12/reactions", {})]);
fi("react to a bad comment", "setReaction", { subjectId: "x", content: "hooray", reacted: true }, []);
const TEMPLATES = [{ file_name: "bug.md", name: "Bug", about: "a", title: "t", content: "c", labels: ["bug"], assignees: null }, { file_name: "form.yaml", name: "Form" }, { file_name: " plain.MD ", name: " " }];
fi("templates", "listTemplates", {}, [get("/issue_templates", TEMPLATES), get("/issue_config", { blank_issues_enabled: false })], opts);
fi("templates without a config", "listTemplates", {}, [get("/issue_templates", null), get("/issue_config", "", { status: 404 })], opts);
fi("templates with an odd config", "listTemplates", {}, [get("/issue_templates", []), get("/issue_config", "x")], opts);
fi("candidates", "listCandidates", {}, [...pages([label(1, "bug"), label(2, "docs", { color: undefined, description: undefined })], [label(9, "team"), label(8, "bug")]), get("/assignees", [user("ana"), user("")])], opts);
fi("candidates cut", "listCandidates", {}, [get("repos/maria/project/labels", [label(1, "bug")], TOTAL(70)), get("orgs/", "", { status: 404 }), get("/assignees", null)], opts);
const gi = (name, op, args, replies, more = {}) => add(`gt issues ${name}`, `issues.${op}`, issueArgs(args), [accounts(), ...replies], { files: NO_FJ, ...more });
gi("list", "listIssues", query, [gtReply("/issues?", [issue(1)], { headers: "X-Total-Count: 5\n" })]);
gi("state", "setState", { state: "Closed" }, [gtReply("--method PATCH", {}, { status: 201 })]);
gi("forbidden", "comment", { body: "b" }, [gtReply("gt api", "", { status: 403 })]);

// Source control
const context = (remoteUrl, more = {}) => ({ context: { provider: { kind: "forgejo", name: "Forgejo", baseUrl: `https://${HOST}`, ...more.provider }, remoteName: "origin", remoteUrl, ...(more.requestedHost ? { requestedHost: more.requestedHost } : {}) } });
const HTTPS = context(`https://${HOST}/maria/project.git`);
const SSH = context(`git@${HOST}:maria/project.git`);
const fs_ = (name, op, args, replies, more = {}) => add(`fj sources ${name}`, `sources.${op}`, args, [whoami, ...replies], { files: { ...FJ_FILES, ...more.files }, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "files")) });
const owned = (full_name = REPO) => ({ full_name, owner: { login: full_name.split("/")[0] } });
const side = (ref, repo = owned(), more = {}) => ({ ref, label: ref, sha: "a1b2c3d4e5", repo, ...more });
const source = (number, more = {}) => ({ number, title: `P${number}`, html_url: `https://${HOST}/${REPO}/pulls/${number}`, state: "open", merged: false, draft: false, base: side("main"), head: side("feature"), closed_at: null, merged_at: null, updated_at: `2026-10-${10 + (number % 20)}T00:00:00Z`, ...more });
const single = { headSelector: "feature", state: "open" };
fs_("list", "listChangeRequests", { ...HTTPS, ...single }, [get("page=1", [source(1), source(2, { state: "closed" })]), get("page=2", [])]);
fs_("list one", "listChangeRequests", { ...HTTPS, ...single, limit: 1 }, [get("page=1", [source(1), source(3)])]);
fs_("list merged by owner", "listChangeRequests", { ...HTTPS, headSelector: "ana:feature", state: "merged" }, [get("state=closed", [source(1, { state: "closed", merged: true, merged_at: "x" }), source(2, { state: "closed", merged: true, head: side("feature", owned("ana/project")) })]), get("page=2", [])]);
fs_("list by source repository", "listChangeRequests", { ...HTTPS, headSelector: "x", source: { refName: "feature", repository: "ana/project" }, state: "all" }, [get("state=all", [source(1), source(2, { head: side("feature", owned("ana/project")) })]), get("page=2", [])]);
fs_("list deleted branch", "listChangeRequests", { ...HTTPS, ...single, state: "all" }, [get("page=1", [source(1, { head: side("refs/pull/1/head", owned(), { label: "feature" }) }), source(2, { head: side("refs/pull/2/head", null, { label: "feature" }) }), source(4, { flow: 1, head: side("refs/pull/4/head", owned(), { label: "feature" }) })]), get("page=2", [])]);
fs_("list refused", "listChangeRequests", { ...HTTPS, ...single }, [get("page=1", [{}])]);
fs_("list null", "listChangeRequests", { ...HTTPS, ...single }, [get("page=1", null)]);
fs_("list bad date", "listChangeRequests", { ...HTTPS, ...single }, [get("page=1", [source(1, { updated_at: "soon" })])]);
fs_("list failure", "listChangeRequests", { ...HTTPS, ...single }, [get("page=1", "boom", { status: 500 })]);
// A server that ignores `head=`: the whole list is read once, then only its front.
const other = (n, more) => source(n, { head: side("other"), ...more });
const listStep = (args) => ({ op: "sources.listChangeRequests", args: { ...HTTPS, ...single, ...args } });
fs_("list where head is ignored", "listChangeRequests", { ...HTTPS, ...single }, [get("head=feature", [other(9), source(1)]), get("state=all&sort=recentupdate&limit=50&page=1", [other(9), source(1)]), get("state=all&sort=recentupdate&limit=50&page=2", [source(3), source(4, { updated_at: null }), source(5, { state: "closed" })]), get("page=3", []), get("/pulls/3", source(3)), get("/pulls/1", "", { status: 404 }), get("/pulls/4", source(4, { state: "closed" }))]);
fs_("list where head is ignored, all", "listChangeRequests", { ...HTTPS, ...single, state: "all", limit: 1 }, [get("head=feature", [other(9), source(1)]), get("page=2", []), get("/pulls/1", source(1))]);
cases.push({ name: "fj sources list twice where head is ignored", op: "seq", args: { steps: [listStep({}), listStep({}), listStep({ headSelector: "newer" })] }, files: FJ_FILES, replies: [
  whoami, get("head=feature", [other(9), source(1)]), get("limit=50&page=1", [other(9), source(1)]), get("limit=50&page=2", [source(3)]), get("limit=50&page=3", []), get("/pulls/3", source(3), { repeat: true }), get("/pulls/1", "", { status: 404 }),
  get("limit=50&page=1", [source(12, { head: side("newer") }), other(9), source(1)]), get("limit=50&page=1", [source(12, { head: side("newer") }), other(9), source(3)]), get("/pulls/12", source(12, { head: side("newer") })),
] });
for (const [name, reference] of Object.entries({ number: "42", hash: "#42", url: `https://${HOST}/maria/project/pulls/42/files`, "other url": `https://${HOST}/ana/other/pulls/42`, word: "feature" })) fs_(`get by ${name}`, "getChangeRequest", { ...HTTPS, reference }, [get("/pulls/42", source(42))]);
fs_("get old shape", "getChangeRequest", { ...HTTPS, reference: "42" }, [get("/pulls/42", { ...source(42), draft: undefined, title: "[wip] x", closed_at: undefined, merged_at: undefined, updated_at: undefined, head: side("f", null, { sha: " " }) })]);
fs_("get missing", "getChangeRequest", { ...HTTPS, reference: "42" }, [get("/pulls/42", "", { status: 404 })]);
fs_("get over ssh", "getChangeRequest", { ...SSH, reference: "42" }, [get("/pulls/42", source(42))]);
fs_("get from the checkout", "getChangeRequest", { reference: "42" }, [get("/pulls/42", source(42))], { setup: `git init -q && git remote add origin https://${HOST}/maria/project.git` });
fs_("get outside a repository", "getChangeRequest", { reference: "42" }, [get("/pulls/42", source(42)), get("/user", user("maria"))]);
fs_("get by alias", "getChangeRequest", { ...context("work:maria/project"), reference: "42" }, [get("/pulls/42", source(42))], { files: keys({ [HOST]: "fj-token", "other.test": "t" }, { work: HOST }) });
fs_("two servers behind one name", "getChangeRequest", { ...SSH, reference: "42" }, [{ when: { match: "fj version" }, stdout: "fj 0.6" }], { files: keys({ [HOST]: "a", [`${HOST}:3000`]: "b" }) });
fs_("the requested one of two servers", "getChangeRequest", { ...context(`git@${HOST}:maria/project.git`, { requestedHost: `${HOST}:3000` }), reference: "42" }, [get("/pulls/42", source(42))], { files: keys({ [HOST]: "a", [`${HOST}:3000`]: "b" }) });
const creation = { baseRefName: "main", headSelector: "feature", title: "T", bodyFile: "$CWD/body.md" };
const BODY = { files: { "body.md": "Line 1\n\nLine é\n" } };
fs_("create", "createChangeRequest", { ...HTTPS, ...creation }, [on("POST", "/pulls", {}, { status: 201 })], BODY);
fs_("create from a fork", "createChangeRequest", { ...HTTPS, ...creation, headSelector: "ana:feature" }, [on("POST", "/pulls", {})], BODY);
fs_("create into another repository", "createChangeRequest", { ...HTTPS, ...creation, source: { refName: "topic", repository: "ana/project" }, target: { refName: "dev", repository: "up/project" } }, [on("POST", "/pulls", {})], BODY);
fs_("create without a body file", "createChangeRequest", { ...HTTPS, ...creation }, []);
fs_("create refused", "createChangeRequest", { ...HTTPS, ...creation }, [on("POST", "/pulls", { message: "exists" }, { status: 409 })], BODY);
const REPOSITORY = { full_name: REPO, clone_url: `https://${HOST}/${REPO}.git`, ssh_url: `git@${HOST}:${REPO}.git`, default_branch: "main" };
fs_("clone urls", "getRepositoryCloneUrls", { repository: REPO }, [get("repos/maria/project", REPOSITORY)]);
fs_("clone urls by url", "getRepositoryCloneUrls", { repository: `https://${HOST}/maria/project` }, [get("repos/maria/project", REPOSITORY)]);
fs_("clone urls on a host", "getRepositoryCloneUrls", { repository: REPO, host: HOST }, [get("repos/maria/project", REPOSITORY)]);
fs_("clone urls missing", "getRepositoryCloneUrls", { repository: REPO }, [get("repos/", "", { status: 404 })]);
fs_("clone urls refused", "getRepositoryCloneUrls", { repository: "a b" }, [get("/user", user("maria"))]);
fs_("clone urls odd answer", "getRepositoryCloneUrls", { repository: REPO }, [get("repos/", { full_name: 1 })]);
for (const [name, owner] of [["my", "Maria/new"], ["an organization's", "acme/new"], ["an unowned", "new"]]) fs_(`create ${name} repository`, "createRepository", { repository: owner, visibility: name === "my" ? "private" : "public" }, [on("GET", "/user", user("maria"), { repeat: true }), on("POST", "/repos", REPOSITORY, { status: 201 })]);
fs_("create repository refused", "createRepository", { repository: "maria/new", visibility: "public" }, [on("GET", "/user", user("maria")), on("POST", "/repos", "exists", { status: 409 })]);
fs_("default branch", "getDefaultBranch", HTTPS, [get("repos/", REPOSITORY)]);
fs_("no default branch", "getDefaultBranch", HTTPS, [get("repos/", { ...REPOSITORY, default_branch: undefined })]);
fs_("names", "repositoryNameFromRemoteUrl", { urls: [`https://${HOST}/git/maria/project.git`, `git@${HOST}:maria/project.git`, `ssh://git@${HOST}/maria/project`, "https://x.test/project", "/srv/git", "", ` HTTPS://${HOST}/maria/project/ `] }, []);
const identity = (remoteUrl, more = {}) => ({ identity: { canonicalKey: `${HOST}/maria/project`, locator: { source: "git-remote", remoteName: "origin", remoteUrl }, rootPath: "$CWD", ...more } });
fs_("identity", "refineRepositoryIdentity", identity(`git@${HOST}:maria/project.git`), []);
fs_("identity of another host", "refineRepositoryIdentity", identity("git@github.test:maria/project.git", { provider: "github" }), []);
fs_("identity unclaimed", "refineRepositoryIdentity", identity("git@none.test:maria/project.git", { provider: "unknown" }), [accounts([])]);
fs_("identity without a root", "refineRepositoryIdentity", identity(`git@${HOST}:maria/project.git`, { rootPath: undefined }), []);
add("gt sources identity below a mount", "sources.refineRepositoryIdentity", identity(`https://${HOST}/git/maria/project.git`), [accounts([{ host: `https://${HOST}/git/`, user: "maria", active: true }])], { files: NO_FJ });
fs_("web host", "resolveRemoteWebHost", context("work:maria/project"), [], { files: keys({ [`${HOST}:3000`]: "t" }, { work: `${HOST}:3000` }) });
fs_("web host of https", "resolveRemoteWebHost", HTTPS, []);
fs_("web host unclaimed", "resolveRemoteWebHost", context("git@none.test:maria/project"), [accounts([])]);

// Checkouts, against the fake git and a real one
const gitReply = (match, more = {}) => ({ when: { match }, stdout: "", code: 0, ...more });
const head = (more = {}) => get("/pulls/42", source(42, more), { repeat: true });
const repositoryReply = { when: { method: "GET", match: `${API}repos/maria/project` }, body: REPOSITORY };
for (const [name, ctx] of [["https", HTTPS], ["ssh", SSH]]) fs_(`checkout ${name}`, "checkoutChangeRequest", { ...ctx, reference: "42", force: false }, [head(), repositoryReply, gitReply("git fetch"), gitReply("show-ref", { code: 1 }), gitReply("git checkout")], { git: true });
fs_("checkout known branch forced", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: true }, [head(), repositoryReply, gitReply("git fetch"), gitReply("show-ref"), gitReply("git checkout"), gitReply("git reset")], { git: true });
fs_("checkout forced to no commit", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: true }, [head({ head: side("feature", owned(), { sha: "--hard" }) }), repositoryReply, gitReply("git fetch"), gitReply("show-ref"), gitReply("git checkout")], { git: true });
fs_("checkout fetch fails", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: false }, [head(), repositoryReply, gitReply("git fetch", { code: 128, stderr: "fatal: could not read" })], { git: true });
const gts = (name, op, args, replies, more = {}) => add(`gt sources ${name}`, `sources.${op}`, args, [accounts(more.accounts), ...replies], { files: { ...NO_FJ, ...more.files }, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== "files" && k !== "accounts")) });
gts("checkout", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: true }, [gtReply("gt api", source(42)), gitReply("gt pr checkout"), gitReply("git reset")], { git: true });
gts("checkout fails", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: false }, [gtReply("gt api", source(42)), gitReply("gt pr checkout", { code: 1, stderr: "conflict" })], { git: true });
gts("checkout signed out", "checkoutChangeRequest", { ...HTTPS, reference: "42", force: false }, [gtReply("gt api", source(42)), gitReply("gt pr checkout", { code: 1, stderr: "Not logged in" })], { git: true });
// Real repositories: the server's is beside the checkout and has the pull request's ref.
const DATES = "export GIT_AUTHOR_DATE=2026-10-12T00:00:00Z GIT_COMMITTER_DATE=2026-10-12T00:00:00Z GIT_AUTHOR_NAME=t GIT_COMMITTER_NAME=t GIT_AUTHOR_EMAIL=t@t.test GIT_COMMITTER_EMAIL=t@t.test";
const SERVER = `${DATES}; git init -q -b main ../server; cd ../server; echo base > a; git add a; git commit -qm base; echo pull > a; git commit -qam pull; git update-ref refs/pull/42/head HEAD; git reset -q --hard HEAD~1; cd ../repo; git clone -q ../server .`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "forgejo-cases-"));
fs.mkdirSync(path.join(scratch, "repo"));
execFileSync("/bin/sh", ["-ec", SERVER], { cwd: path.join(scratch, "repo") });
const PULLED = execFileSync("git", ["rev-parse", "refs/pull/42/head"], { cwd: path.join(scratch, "server"), encoding: "utf8" }).trim();
fs.rmSync(scratch, { recursive: true });
const LOCAL = { when: { method: "GET", match: `${API}repos/maria/project` }, body: { ...REPOSITORY, clone_url: "../server" } };
const SHOW = "git rev-parse --abbrev-ref HEAD; git rev-parse HEAD; cat a; git status --porcelain";
const real = (name, force, sha, setup) => fs_(`checkout ${name}`, "checkoutChangeRequest", { ...HTTPS, reference: "42", force }, [head({ head: side("feature", owned(), { sha }) }), LOCAL], { setup: `${SERVER}; ${setup}`, after: SHOW });
real("into a real repository", false, PULLED, ":");
real("onto a stale real branch", false, PULLED, "git branch pulls/42");
real("onto a stale real branch, forced", true, PULLED, "git branch pulls/42; echo note > untracked");
real("over a dirty file", true, PULLED, "git branch pulls/42; echo mine > a");
gts("over an ssh alias", "getChangeRequest", { ...context("work:maria/project"), reference: "42" }, [{ when: { match: "ssh_host --host https://two.test" }, stdout: "work\n", repeat: true }, { when: { match: "ssh_host" }, stderr: "unset", code: 1, repeat: true }, gtReply("gt api", source(42))], { unordered: true, accounts: [...ACCOUNTS, { host: "https://two.test", user: "maria", active: true }] });
const TWO = [...ACCOUNTS, { host: "https://two.test", user: "bot", active: true }];
const publish = { repository: "new", visibility: "private" };
gts("publish on gt's default server", "createRepository", publish, [{ when: { match: "default_host" }, stdout: "https://two.test/\n" , repeat: true }, gtReply("/api/v1/user --", {}), gtReply("--method GET", user("bot")), gtReply("--method POST", REPOSITORY)], { accounts: TWO });
gts("publish with no default server", "createRepository", publish, [{ when: { match: "default_host" }, stdout: "https://three.test\n", repeat: true }], { accounts: TWO });
gts("publish on the only server", "createRepository", publish, [gtReply("--method GET", user("maria")), gtReply("--method POST", REPOSITORY)]);
gts("list", "listChangeRequests", { ...HTTPS, ...single }, [gtReply("page=1", [source(1)]), gtReply("page=2", [])]);

// Templates come from the committed tree of a real repository.
const COMMITTED = "git init -q -b main && git config user.email t@t.test && git config user.name t";
const template = (name, treeish, setup) => add(`template ${name}`, "sources.readChangeRequestTemplate", { treeish }, [], { files: NO_FJ, setup: `${COMMITTED} && ${setup}` });
template("of Gitea", "main", "mkdir .gitea docs && printf '\\n## Expected\\n' > .gitea/pull_request_template.md && printf docs > docs/PULL_REQUEST_TEMPLATE.md && git add -A && git commit -qm x && echo edited > .gitea/pull_request_template.md");
template("empty one is passed over", "main", "mkdir .forgejo .github && printf ' ' > .forgejo/PULL_REQUEST_TEMPLATE.md && printf github > .github/pull_request_template.md && git add -A && git commit -qm x");
template("symlink is not followed", "main", "echo secret > s && ln -s s PULL_REQUEST_TEMPLATE.md && git add -A && git commit -qm x");
template("long", "main", "head -c 9000 /dev/zero | tr '\\0' x > PULL_REQUEST_TEMPLATE.md && git add -A && git commit -qm x");
template("of no such tree", "nowhere", "git commit -qm x --allow-empty");

// Discovery
const probe = (name, replies, more = {}) => add(`probe ${name}`, "drivers.probe", {}, replies, { files: NO_FJ, unordered: true, ...more });
const version = (program, out) => ({ when: { match: `${program} version` }, stdout: out, repeat: true });
const verify = (list) => ({ when: { match: "--verify" }, stdout: JSON.stringify(list) });
const verified = (more = {}) => ({ host: `https://${HOST}`, user: "maria", active: true, verified: true, error: null, ...more });
const FJ_UP = version("fj", "\u001b[1mfj 0.6.0\u001b[0m\nmore\n");
const GT_UP = version("gt", "gt version 2.0\n");
const noAuthList = { when: { match: "auth list" }, stdout: "" };
probe("fj signed in", [FJ_UP, { ...whoami }, me], { files: FJ_FILES });
probe("fj signed in for the checkout", [FJ_UP, whoami, get("/user", user("ana"))], { files: keys({ "aaa.test": "a", [HOST]: "b" }), setup: `git init -q && git remote add origin git@${HOST}:maria/project.git` });
probe("fj account unreadable", [FJ_UP, whoami, get("/user", "", { status: 401 })], { files: FJ_FILES });
probe("fj offline", [FJ_UP, { when: { match: "whoami" }, stderr: "error sending request for url (x)", code: 1 }], { files: FJ_FILES });
probe("fj token refused", [FJ_UP, { when: { match: "whoami" }, stderr: "401", code: 1 }], { files: FJ_FILES });
probe("fj keys broken", [FJ_UP, noAuthList], { files: { [KEYS]: "nope" } });
probe("fj broken", [{ when: { match: "fj version" }, stderr: "x", code: 3, repeat: true }, whoami, noAuthList, { when: { match: "gt version" }, stderr: "x", code: 1 }], { ignore: '"list"', note: "TypeScript asks for the sign-in while the version probe runs, then drops the answer" });
probe("fj without a login, gt signed in", [FJ_UP, noAuthList, GT_UP, verify([verified()])]);
probe("only gt", [GT_UP, verify([verified({ verified: false, error: "token rejected" })])], { bins: ["gt"] });
probe("gt offline", [GT_UP, verify([verified({ verified: false, error: "cannot reach https://forge.test" })])], { bins: ["gt"] });
probe("gt signed out", [GT_UP, verify([])], { bins: ["gt"] });
probe("gt says something else", [GT_UP, { when: { match: "--verify" }, stdout: "", stderr: "Token: abc\n\nError: hosts.yml: broken\n", code: 1 }], { bins: ["gt"] });
probe("gt says nothing", [GT_UP, { when: { match: "--verify" }, stdout: "" }], { bins: ["gt"] });
probe("gt is another program", [{ when: { match: "gt version" }, stderr: "unknown", code: 1 }], { bins: ["gt"] });
probe("nothing installed", [], { bins: ["tea"] });
const several = [verified(), verified({ host: "https://two.test:3000", user: "bot", active: true, verified: false })];
probe("gt with several servers", [GT_UP, verify(several), { when: { match: "default_host" }, stdout: "https://two.test:3000\n" }], { bins: ["gt"] });
probe("gt with several servers and another default", [GT_UP, verify(several), { when: { match: "default_host" }, code: 1 }], { bins: ["gt"] });
const refine = (name, remoteUrl, replies, more = {}) => add(`refine ${name}`, "drivers.refineUnknownRemote", context(remoteUrl, { provider: { kind: "unknown" }, ...more }), replies, { files: more.files ?? NO_FJ, ...(more.bins ? { bins: more.bins } : {}) });
refine("by fj", `https://${HOST}/maria/project`, [], { files: FJ_FILES });
refine("by fj over plain http", `http://${HOST}/maria/project`, [], { files: FJ_FILES });
refine("by gt", `git@${HOST}:maria/project`, [accounts([{ host: `http://${HOST}:3000`, user: "maria", active: true }])]);
refine("by nobody", "https://none.test/maria/project", [accounts()]);
refine("of a path", "/srv/git/project", []);
refine("without any CLI", `https://${HOST}/maria/project`, [], { bins: ["tea"] });
refine("beside another gt", `https://${HOST}/maria/project`, [{ when: { match: "gt" }, stderr: "unknown", code: 1, repeat: true }]);
refine("beside a broken gt", `https://${HOST}/maria/project`, [{ when: { match: "auth status" }, stderr: "x", code: 1 }, GT_UP]);
refine("with broken fj keys", "https://none.test/x/y", [FJ_UP, accounts()], { files: { [KEYS]: "nope" } });

const { writeFileSync } = fs; writeFileSync(new URL("cases.json", import.meta.url), `[\n${cases.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
