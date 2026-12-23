// The GitHub cases, as JSON on stdout: canned GitHub answers and the reads that meet them.
const TOKEN = { GH_TOKEN: "test-token" };
const cases = [];
const add = (name, op, args, replies, more = {}) => cases.push({ name, op: `pull.${op}`, args, env: TOKEN, replies, ...more });
const sequence = (name, steps, replies, more = {}) => cases.push({ name, op: "sequence", args: { steps: steps.map(([op, args, extra]) => ({ op: `pull.${op}`, args, ...extra })) }, env: TOKEN, replies, ...more });
const gql = (operation, body, more = {}) => ({ when: { match: "/graphql", body: `"operationName":"${operation}"` }, body, ...more });
const data = (value, errors) => ({ data: value, ...(errors ? { errors } : {}) });
const rest = (match, body, more = {}) => ({ when: { match }, body, ...more });
const pr = (value, repository = {}) => data({ repository: { ...repository, pullRequest: value } });
const more = (cursor) => ({ hasNextPage: true, endCursor: cursor });
const last = { hasNextPage: false, endCursor: "ignored" };

const user = (login, extra = {}) => ({ __typename: "User", login, avatarUrl: `https://a.test/${login}`, name: null, ...extra });
const bot = (login) => ({ __typename: "Bot", login, avatarUrl: "" });
const SHA = "a".repeat(40);
const BASE = "b".repeat(40);

// Checks
const run = (name, fields = {}, workflow = {}) => ({
  __typename: "CheckRun", name, status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z",
  detailsUrl: `https://github.com/acme/web/actions/runs/10/job/1`,
  checkSuite: { workflowRun: workflow === null ? null : { event: "pull_request", runNumber: 5, workflow: { id: "W1", name: "CI" }, ...workflow } }, ...fields,
});
const status = (context, state, fields = {}) => ({ __typename: "StatusContext", context, state, targetUrl: null, createdAt: "2026-01-01T00:00:00Z", description: null, ...fields });
const rollup = (nodes, pageInfo = last) => ({ nodes: [{ commit: { statusCheckRollup: { contexts: { nodes, pageInfo } } } }] });

const settings = { mergeCommitAllowed: true, squashMergeAllowed: false, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "WRITE" };
const core = (fields = {}, repository = {}) => pr({
  number: 7, title: "Pull request 7", url: "https://github.com/acme/web/pull/7", body: "Body", state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED",
  reviewDecision: null, additions: 3, deletions: 1, changedFiles: 2, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", mergedAt: null, mergeCommit: null, mergedBy: null,
  closedAt: null, headRefName: "feature", baseRefName: "main", headRefOid: SHA, isCrossRepository: false, maintainerCanModify: false, headRepositoryOwner: { __typename: "User", login: "acme" },
  headRepository: { nameWithOwner: "acme/web", viewerPermission: "WRITE" }, headRef: { id: "REF" }, author: user("ada", { id: "U1", name: "Ada", avatarUrl: "" }), autoMergeRequest: null, mergeQueueRemovals: { nodes: [] },
  viewerCanUpdate: true, viewerDidAuthor: false, viewerCanUpdateBranch: true, baseRef: { compare: { behindBy: 2 } }, reviewRequests: { nodes: [] }, labels: { nodes: [] }, commits: rollup([run("build")]), ...fields,
}, { ...settings, ...repository });
const head = { number: 7, headRefOid: SHA, isCrossRepository: false, headRepositoryOwner: { __typename: "User", login: "Acme" } };
const heads = (nodes = [head], pageInfo = last) => gql("PullRequestHeads", data({ repository: { pullRequests: { pageInfo, nodes } } }));
const runs = (list) => ({ total_count: list.length, workflow_runs: list });
const noRuns = [heads(), rest("status=action_required", runs([])), rest("/actions/runs?head_sha", runs([]))];
const closed = { state: "MERGED", mergedAt: "2026-01-03T00:00:00Z", closedAt: "2026-01-03T00:00:00Z" };
const at = { number: 7 };

add("what the host can do", "host", {}, []);

// Identity
const me = rest("/user", { id: 42, login: " octo " });
add("viewer", "getViewer", {}, [me]);
add("viewer on an enterprise host", "getViewer", { host: "git.example.test" }, [me], { env: { GH_HOST: "git.example.test", GH_ENTERPRISE_TOKEN: "ent" } });
add("viewer on a data residency host", "getViewer", { host: "acme.ghe.com" }, [me]);
add("identity", "getRoutingIdentity", {}, [me]);
add("verified credential", "withVerifiedCredential", {}, [me]);
sequence("one identity read serves later calls", [["getViewer", {}], ["withVerifiedCredential", {}], ["getRoutingIdentity", {}]], [me]);
add("a token that may not read user asks GraphQL", "getRoutingIdentity", {}, [rest("/user", { message: "Resource not accessible by integration" }, { status: 403 }), gql("RoutingIdentityViewer", data({ viewer: { databaseId: 9, login: "app" } }))]);
add("GraphQL without an id is no identity", "getRoutingIdentity", {}, [rest("/user", {}, { status: 403 }), gql("RoutingIdentityViewer", data({ viewer: { databaseId: null, login: "app" } }))]);
add("a login of spaces is no identity", "getViewer", {}, [rest("/user", { id: 42, login: "  " })]);
add("a refused token", "getViewer", {}, [rest("/user", { message: "Bad credentials" }, { status: 401 })]);
add("a host without a credential", "getViewer", { host: "other.example.test" }, []);
add("a host turned off", "getViewer", {}, [], { settings: { sourceControlHosts: { github: { hosts: { "github.com": { enabled: false } } } } } });
add("a saved token outranks the environment", "getViewer", {}, [me], { settings: { sourceControlHosts: { github: { tokens: { "github.com": " saved-token " } } } } });
add("rate limited by the header", "getViewer", {}, [rest("/user", { message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800" } })]);
sequence("a limit pauses background reads and lets interactive ones through", [["getChangeRequestPreview", at], ["getChangeRequestPreview", at], ["getChangeRequestPreview", at, { interactive: true }], ["getChangeRequestPreview", at]], [
  gql("PullRequestPreview", { message: "x" }, { status: 429, headers: { "x-ratelimit-reset": "4102444800" } }),
  gql("PullRequestPreview", pr({ number: 7, title: "T", url: "u", state: "CLOSED", isDraft: true, createdAt: "c", author: bot("renovate[bot]") }), { repeat: true })]);

// Preview and summary
add("preview", "getChangeRequestPreview", at, [gql("PullRequestPreview", pr({ number: 7, title: "T", url: "u", state: "MERGED", isDraft: false, createdAt: "2026-01-01T00:00:00Z", author: null }))]);
add("preview of nothing", "getChangeRequestPreview", at, [gql("PullRequestPreview", pr(null))]);
add("preview GitHub cannot resolve", "getChangeRequestPreview", at, [gql("PullRequestPreview", data({ repository: { pullRequest: null } }, [{ type: "NOT_FOUND", path: ["repository", "pullRequest"], message: "Could not resolve to a PullRequest" }]))]);
add("preview forbidden", "getChangeRequestPreview", at, [gql("PullRequestPreview", data({ repository: null }, [{ type: "FORBIDDEN", path: ["repository"], message: "SAML" }]))]);
add("preview of another shape", "getChangeRequestPreview", at, [gql("PullRequestPreview", pr({ number: "7" }))]);
add("preview behind a broken gateway", "getChangeRequestPreview", at, [gql("PullRequestPreview", "<html>", { status: 502 })]);
add("preview without a connection", "getChangeRequestPreview", at, [gql("PullRequestPreview", undefined, { drop: true })]);
const summary = (fields = {}) => ({
  number: 7, title: "T", url: "u", state: "OPEN", isDraft: false, mergeable: "CONFLICTING", reviewDecision: "REVIEW_REQUIRED", additions: 1, deletions: 2, changedFiles: 3, updatedAt: "2026-01-02T00:00:00Z", mergedAt: null,
  closedAt: null, headRefName: "f", baseRefName: "main", author: user("ada", { avatarUrl: "" }), latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] }, stack: null, stackEntry: null, ...fields,
});
const sliced = (values) => data(Object.fromEntries(values.map((value, i) => [`_${i}_repository`, value === null ? null : { pullRequest: value }])));
add("summary", "getChangeRequestSummary", at, [gql("PullRequestSummary", sliced([summary({ stack: { number: 3, size: 2, baseRefName: "main" }, stackEntry: { position: 1 } })]))]);
add("summary: latest reviews speak when the decision does not", "getChangeRequestSummary", at, [gql("PullRequestSummary", sliced([summary({
  reviewDecision: null, author: bot("dependabot[bot]"), commits: { nodes: null },
  latestReviews: { nodes: [{ state: "CHANGES_REQUESTED", isMinimized: true, author: null }, { state: "APPROVED", isMinimized: false, author: null }, null] } })]))]);
add("summary on enterprise", "getChangeRequestSummary", { ...at, host: "git.example.test" }, [gql("PullRequestSummary", sliced([summary({ stack: undefined, stackEntry: undefined })]))], { env: { GH_HOST: "git.example.test", GH_ENTERPRISE_TOKEN: "ent" } });
add("summary of a missing one", "getChangeRequestSummary", at, [gql("PullRequestSummary", data({ _0_repository: { pullRequest: null } }, [{ type: "NOT_FOUND", path: ["_0_repository", "pullRequest"], message: "gone" }]))]);
add("summary refused", "getChangeRequestSummary", at, [gql("PullRequestSummary", data({ _0_repository: null }, [{ type: "FORBIDDEN", path: ["_0_repository"], message: "SAML" }]))]);
add("summary with an error that names nobody", "getChangeRequestSummary", at, [gql("PullRequestSummary", data({ _0_repository: { pullRequest: summary() } }, [{ message: "timeout" }]))]);
add("summary when the document is not found", "getChangeRequestSummary", at, [gql("PullRequestSummary", { message: "Not Found" }, { status: 404 })]);
add("summary of an unusable selector", "getChangeRequestSummary", { ...at, repository: "acme/web repo:evil/x" }, []);
const watched = (fields = {}) => ({
  state: "OPEN", mergeable: "MERGEABLE", headRefOid: SHA, comments: { totalCount: 2, nodes: [{ lastEditedAt: "2026-01-01T00:00:00Z" }, { lastEditedAt: null }, { lastEditedAt: "2026-02-01T00:00:00Z" }] },
  reviews: null, reviewThreads: { totalCount: 4 }, mergeQueueRemovals: { filteredCount: 1 },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: "SUCCESS", count: 3 }, { state: "FAILURE", count: 1 }, { state: "SKIPPED", count: 0 }], statusContextCountsByState: null } } } }] }, ...fields,
});
add("watch fingerprint", "getChangeRequestWatchFingerprint", at, [gql("PullRequestWatchFingerprint", sliced([watched()]))]);
add("watch fingerprint of a missing one", "getChangeRequestWatchFingerprint", at, [gql("PullRequestWatchFingerprint", data({ _0_repository: null }, [{ type: "NOT_FOUND", path: ["_0_repository"], message: "gone" }]))]);
add("watch fingerprint without a host answer", "getChangeRequestWatchFingerprint", at, [gql("PullRequestWatchFingerprint", { message: "Not Found" }, { status: 404 })]);
add("watch fingerprint of an unusable selector", "getChangeRequestWatchFingerprint", { ...at, repository: "web" }, []);

// Stats
const items = (count) => Array.from({ length: count }, (_, i) => ({ repository: "acme/web", number: i + 1 }));
const lines = (count, from = 0) => sliced(Array.from({ length: count }, (_, i) => ({ additions: from + i, deletions: i })));
add("stats, one repeated", "listChangeRequestStats", { changeRequests: [...items(3), items(1)[0]] }, [gql("PullRequestStats", lines(3))]);
add("stats, one missing", "listChangeRequestStats", { changeRequests: items(2) }, [gql("PullRequestStats", data({ _0_repository: { pullRequest: { additions: 1, deletions: 1 } }, _1_repository: { pullRequest: null } }, [{ type: "NOT_FOUND", path: ["_1_repository", "pullRequest"], message: "gone" }]))]);
add("stats in two documents", "listChangeRequestStats", { changeRequests: items(30) }, [
  { when: { match: "/graphql", body: "_24_number" }, body: lines(25) }, gql("PullRequestStats", lines(5, 100))], { unordered: true });
add("stats of an unusable selector", "listChangeRequestStats", { changeRequests: [{ repository: "a/b/c", number: 1 }] }, []);

// Listings
const row = (number, fields = {}) => ({
  number, title: `PR ${number}`, url: `https://github.com/acme/web/pull/${number}`, author: user("ada", { avatarUrl: "" }), headRefName: `b${number}`, baseRefName: "main", state: "OPEN", isDraft: false, mergeable: "UNKNOWN",
  reviewDecision: null, latestReviews: { nodes: [] }, additions: number, deletions: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: `2026-01-${String(28 - number).padStart(2, "0")}T00:00:00Z`, mergedAt: null,
  repository: { nameWithOwner: "acme/web" }, reviewRequests: { nodes: [] }, labels: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, ...fields,
});
const searched = (nodes, pageInfo = last, extra) => gql("PullRequestSearch", data({ search: { pageInfo, nodes } }), extra);
const listed = (nodes, pageInfo = last, extra) => gql("PullRequestList", data({ repository: { pullRequests: { pageInfo, nodes } } }), extra);
const members = (count) => gql("PullRequestStackMembership", sliced(Array.from({ length: count }, (_, i) => (i === 0 ? { stack: { number: 9, size: 3, baseRefName: "main" }, stackEntry: { position: 2 } } : { stack: null, stackEntry: null }))));
const listing = { state: "open", involvement: "all", viewer: "octo", limit: 2 };
const typed = [
  row(1, { reviewRequests: { nodes: [{ requestedReviewer: user("Octo") }, { requestedReviewer: { __typename: "Team", slug: "core" } }, { requestedReviewer: null }, null] } }),
  row(2, { author: null, reviewDecision: "APPROVED", labels: { nodes: [{ name: " bug ", color: "f00", description: "" }, { name: "", color: "0f0", description: null }] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } })];
add("list", "listChangeRequests", listing, [searched(typed), members(2)]);
add("list: a third row means there is more", "listChangeRequests", listing, [searched([...typed, row(3)]), members(2)]);
add("list: malformed rows are left out but counted", "listChangeRequests", { ...listing, limit: 3 }, [searched([row(1), { number: "x" }, null, row(4)]), members(2)]);
add("list: stack badges that fail are left out", "listChangeRequests", listing, [searched(typed), gql("PullRequestStackMembership", "oops", { status: 500 })]);
add("list on enterprise asks for no stacks", "listChangeRequests", { ...listing, host: "git.example.test" }, [searched(typed)], { env: { GH_HOST: "git.example.test", GH_ENTERPRISE_TOKEN: "ent" } });
add("list for review marks the viewer", "listChangeRequests", { ...listing, involvement: "reviewing" }, [searched([row(1), row(2, { reviewRequests: { nodes: [{ requestedReviewer: user("OCTO") }] } })]), members(2)]);
add("list with every narrowing", "listChangeRequests", { ...listing, state: "closed", involvement: "authored", query: ' say "hi" \\ ', filters: { draft: "only", review: "changes-requested", checks: "failing", labels: [["a", 'b"c'], [], ["d"]], excludedLabels: ["wip"], author: "@me" } }, [searched([])]);
add("list merged by an author", "listChangeRequests", { ...listing, state: "merged", filters: { draft: "hide", review: "none", checks: "passing", author: "Bob" } }, [searched([]), listed([
  row(1, { state: "MERGED", mergedAt: "2026-01-05T00:00:00Z", author: user("bob"), commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } }), row(2, { state: "MERGED", mergedAt: "x" })]), members(1)]);
add("list: an unindexed repository is read directly", "listChangeRequests", listing, [searched([]), listed([row(1), row(2, { state: "CLOSED" })]), members(1)]);
add("list: a failing search is read directly", "listChangeRequests", { ...listing, involvement: "reviewing" }, [gql("PullRequestSearch", "bad", { status: 502 }), listed([row(1, { reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team", slug: "core" } }] } }), row(2)]), members(1)]);
add("list: a refused search is not", "listChangeRequests", listing, [gql("PullRequestSearch", { message: "no" }, { status: 422 })]);
add("list: the direct read goes deeper until enough fit", "listChangeRequests", { ...listing, limit: 1, filters: { author: "eve" } }, [
  searched([]), listed([row(1), row(2)], more("c1")), listed([row(1), row(2), row(3), row(4, { author: user("eve") })], last), members(1)]);
add("list: the last slice carries on", "listChangeRequests", { ...listing, cursor: { updatedBefore: "2026-01-27T00:00:00Z", delivered: 1, seenAt: [1] } }, [searched([row(1), row(2), row(3), row(4)], last), members(2)]);
add("list: a repeated cursor stops the read", "listChangeRequests", { ...listing, limit: 20 }, [searched([row(1)], more("c1")), searched([row(2)], more("c1")), members(2)]);
add("list: a repository the token cannot see", "listChangeRequests", listing, [gql("PullRequestSearch", data({ search: null }, [{ type: "NOT_FOUND", path: ["search"], message: "no repository" }]))]);
add("list of an unusable selector", "listChangeRequests", { ...listing, repository: "acme/web is:open" }, []);

const across = { state: "open", involvement: "all", viewer: "octo", limit: 3, repositories: ["acme/web", "acme/api"] };
const api = { repository: { nameWithOwner: "Acme/Api" } };
add("across: every row under its repository", "listChangeRequestsAcross", across, [searched([row(1, { stack: { number: 1, size: 1, baseRefName: "main" }, stackEntry: { position: 1 } }), row(2, api)])]);
add("across: silence is checked", "listChangeRequestsAcross", across, [searched([row(1)]), searched([row(9, api)])]);
add("across: a repository search does not cover", "listChangeRequestsAcross", across, [searched([row(1)]), searched([])]);
sequence("across: coverage is asked once", [["listChangeRequestsAcross", across], ["listChangeRequestsAcross", across]], [searched([row(1)]), searched([row(9, api)]), searched([row(1)])]);
add("across: a cut slice vouches for nobody", "listChangeRequestsAcross", { ...across, limit: 1 }, [searched([row(1), row(2)])]);
add("across: a short page that has more ends the read", "listChangeRequestsAcross", { ...across, limit: 9 }, [searched([row(1), row(2, api)], more("c1"))]);
add("across: seen rows at the boundary", "listChangeRequestsAcross", { ...across, cursor: { updatedBefore: "2026-01-27T00:00:00Z", delivered: 1, seenAt: [{ repository: "ACME/web", number: 1 }] } }, [searched([row(1), row(1, { ...api }), row(3)])]);
add("across: a review request marks the viewer", "listChangeRequestsAcross", { ...across, involvement: "reviewing", repositories: ["acme/web"] }, [searched([row(1)])]);

// Detail
add("detail", "getChangeRequest", at, [gql("PullRequestCore", core()), ...noRuns], { unordered: true });
add("detail of a merged one", "getChangeRequest", at, [gql("PullRequestCore", core({ ...closed, mergeCommit: { oid: BASE }, mergedBy: user("bob"), headRef: null, headRepository: null, baseRef: null, reviewDecision: "APPROVED",
  labels: { nodes: [{ name: "bug", color: "f00", description: "Broken" }] } }))]);
add("detail with everything set", "getChangeRequest", at, [gql("PullRequestCore", core({
  isCrossRepository: true, maintainerCanModify: true, viewerDidAuthor: true, viewerCanUpdateBranch: false, isDraft: true, mergeStateStatus: "CLEAN", headRepositoryOwner: { __typename: "User", login: "fork" },
  headRepository: { nameWithOwner: "fork/web", viewerPermission: "ADMIN" }, autoMergeRequest: { mergeMethod: "SQUASH" }, baseRef: { compare: { behindBy: 0 } },
  mergeQueueRemovals: { nodes: [{ __typename: "RemovedFromMergeQueueEvent", id: "E1", createdAt: "2026-01-02T00:00:00Z", reason: "failed checks" }] },
  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "bob", name: "Bob" } }, { requestedReviewer: { __typename: "Bot", login: "copilot" } },
    { requestedReviewer: { __typename: "Team", slug: "core", combinedSlug: "acme/core", teamName: "Core", teamAvatarUrl: null } }, { requestedReviewer: null }] } }, { viewerPermission: "READ" })),
  heads([{ ...head, isCrossRepository: true, headRepositoryOwner: { __typename: "User", login: "fork" } }]),
  rest("status=action_required", runs([{ id: 77, name: "Deploy", html_url: "https://github.com/acme/web/actions/runs/77", status: "completed", pull_requests: [] }])),
  rest("/actions/runs?head_sha", runs([{ id: 78, name: " ", html_url: null, status: "queued" }, { id: 79, name: "Done", status: "completed" }]))], { unordered: true });
const checks = [
  run("build", { conclusion: "FAILURE", isRequired: true }), run("build", { completedAt: "2026-01-01T00:05:00Z" }), run("lint", {}, { workflow: { id: "W2", name: "Lint" } }), run("lint"),
  run("old", { conclusion: "CANCELLED" }, { runNumber: 4 }), run("kept", { conclusion: "CANCELLED", isRequired: true }, { runNumber: 4 }), run("push", { conclusion: "CANCELLED" }, { event: "push", runNumber: 1 }),
  run("app", { conclusion: "TIMED_OUT", detailsUrl: null }, null), run("going", { status: "IN_PROGRESS", conclusion: null, completedAt: null, detailsUrl: "https://github.com/acme/web/actions/runs/500/job/3" }), run("gate", { conclusion: "ACTION_REQUIRED" }),
  run("unset", { startedAt: "0001-01-01T00:00:00Z", completedAt: null, conclusion: "NEUTRAL" }), status("ci/old", "SUCCESS", { description: "Fine", targetUrl: "https://ci.test/1" }), status("ci/wait", "EXPECTED"), status("ci/bad", "ERROR", { isRequired: false }),
  { __typename: "Other" }, null];
add("detail with checks of every kind", "getChangeRequest", at, [gql("PullRequestCore", core({ commits: rollup(checks) })), heads(), rest("status=action_required", runs([])), rest("/actions/runs?head_sha", runs([{ id: 500, name: "CI", status: "in_progress" }, { id: 501, name: "New", status: "waiting", html_url: "https://github.com/acme/web/actions/runs/501" }]))], { unordered: true });
add("detail reads the rest of a long rollup", "getChangeRequest", at, [gql("PullRequestCore", core({ ...closed, commits: rollup([run("a")], more("c1")) })),
  gql("PullRequestCheckContexts", pr({ headRefOid: SHA, commits: rollup([run("b", { conclusion: "FAILURE" })], more("c2")) })), gql("PullRequestCheckContexts", pr({ headRefOid: SHA, commits: rollup([status("c", "PENDING")]) }))]);
add("detail: a push while reading checks", "getChangeRequest", at, [gql("PullRequestCore", core({ ...closed, commits: rollup([run("a")], more("c1")) })), gql("PullRequestCheckContexts", pr({ headRefOid: BASE, commits: rollup([]) }))]);
const noPull = { type: "NOT_FOUND", message: "Could not resolve head ref", path: ["repository", "pullRequest", "baseRef", "compare"] };
const noTeam = { type: "FORBIDDEN", message: "Resource not accessible", path: ["repository", "pullRequest", "reviewRequests", "nodes", 0, "requestedReviewer"] };
const flawed = (errors, fields) => ({ ...core({ ...closed, ...fields }), errors });
add("detail without the pull ref", "getChangeRequest", at, [gql("PullRequestCore", flawed([noPull], { state: "OPEN", mergedAt: null, baseRef: { compare: null } })), ...noRuns], { unordered: true });
add("detail with a hidden team is read again without reviewers", "getChangeRequest", at, [gql("PullRequestCore", flawed([noTeam, noPull])), gql("PullRequestCore", flawed([noPull]))]);
sequence("a hidden team is remembered", [["getChangeRequest", at], ["getChangeRequest", at]], [gql("PullRequestCore", flawed([noTeam])), gql("PullRequestCore", core(closed)), gql("PullRequestCore", core(closed))]);
add("detail with another error", "getChangeRequest", at, [gql("PullRequestCore", flawed([noPull, { type: "FORBIDDEN", message: "no", path: ["repository", "autoMergeAllowed"] }]))]);
add("detail: the head belongs to two", "getChangeRequest", at, [gql("PullRequestCore", core()), heads([head, { ...head, number: 8 }]), rest("status=action_required", runs([])), rest("/actions/runs?head_sha", runs([]))], { unordered: true });
add("detail: runs without their pull requests", "getChangeRequest", at, [gql("PullRequestCore", core()), heads(), rest("status=action_required", runs([{ id: 1, name: "CI", pull_requests: [] }])), rest("/actions/runs?head_sha", { message: "no" }, { status: 500 })], { unordered: true });
add("detail: approvals for this one only", "getChangeRequest", at, [gql("PullRequestCore", core()), heads(), rest("status=action_required", runs([{ id: 1, name: "Mine", pull_requests: [{ number: 7 }], html_url: "https://github.com/acme/web/actions/runs/1" }, { id: 2, pull_requests: [{ number: 8 }] }])), rest("/actions/runs?head_sha", runs([]))], { unordered: true });
add("detail: a rate limit while reading runs fails it", "getChangeRequest", at, [gql("PullRequestCore", core()), heads(), rest("status=action_required", runs([])), rest("/actions/runs?head_sha", {}, { status: 429, headers: { "x-ratelimit-reset": "4102444800" } })], { results: true });
add("detail as an app with no stated permission", "getChangeRequest", at, [gql("PullRequestCore", core({ ...closed, viewerCanUpdate: false }, { viewerPermission: null }))]);
add("detail of nothing", "getChangeRequest", at, [gql("PullRequestCore", pr(null, settings))]);

// Permissions
const access = (permission, fields = {}) => gql("ViewerPermissions", pr({ viewerCanUpdate: false, viewerDidAuthor: false, headRepository: { viewerPermission: "READ" }, ...fields }, { ...settings, viewerPermission: permission }));
for (const permission of ["ADMIN", "MAINTAIN", "TRIAGE", "READ", null]) add(`permissions of ${permission}`, "getViewerPermissions", { ...at, includeUpdateBranch: false }, [access(permission)]);
add("permissions of an author", "getViewerPermissions", { ...at, includeUpdateBranch: false }, [access("READ", { viewerDidAuthor: true, viewerCanUpdate: true, headRepository: null })]);
add("permissions with the branch", "getViewerPermissions", at, [gql("PullRequestCore", core())]);
add("permissions fall back to the light read", "getViewerPermissions", at, [gql("PullRequestCore", "bad", { status: 502 }), access("WRITE")]);

// Conditional checks
const hooks = (etag, body, extra = {}) => ({ body, headers: { etag }, ...extra });
const probe = [
  { when: { match: "/pulls/7" }, ...hooks('"h1"', { head: { sha: SHA, repo: { id: 1 } }, base: { repo: { id: 1 } } }) },
  { when: { match: "/check-runs" }, ...hooks('"r1"', { check_runs: [] }) }, { when: { match: "/status?per_page" }, ...hooks('"s1"', {}) },
  { when: { match: "event=pull_request&per_page" }, ...hooks('"w1"', runs([{ id: 5, name: "Gate", status: "completed", conclusion: "action_required", head_branch: "feature", pull_requests: [{ number: 7 }], html_url: "https://github.com/acme/web/actions/runs/5" }])) }];
const same = ["/pulls/7", "/check-runs", "/status?per_page", "event=pull_request&per_page"].map((match) => ({ when: { match }, status: 304 }));
const fresh = [gql("PullRequestCore", core()), heads(), rest("/actions/runs?head_sha", runs([]))];
add("checks without a verified credential", "getChangeRequestChecks", at, [gql("PullRequestCore", core()), ...noRuns], { unordered: true });
const verified = { verified: true };
sequence("checks are revalidated for nothing", [["getChangeRequestChecks", at, verified], ["getChangeRequestChecks", at, verified]], [me, ...probe, ...fresh, ...same], { unordered: true });
sequence("checks are read again after a new status", [["getChangeRequestChecks", at, verified], ["getChangeRequestChecks", at, verified]], [me, ...probe, ...fresh, same[0], same[1], { when: { match: "/status?per_page" }, ...hooks('"s2"', {}) }, same[3], ...fresh.map((r) => ({ ...r }))], { unordered: true });
sequence("a host without the endpoints reads in full", [["getChangeRequestChecks", at, verified], ["getChangeRequestChecks", at, verified]], [me, rest("/pulls/7", {}, { status: 404 }), ...[1, 2].flatMap(() => [gql("PullRequestCore", core()), ...noRuns.map((r) => ({ ...r }))])], { unordered: true });
sequence("check runs over two pages", [["getChangeRequestChecks", at, verified]], [me, probe[0], { when: { match: "filter=all&per_page=100&page=1" }, ...hooks('"r1"', {}, { headers: { etag: '"r1"', link: '<x>; rel="next"' } }) }, { when: { match: "filter=all&per_page=100&page=2" }, ...hooks('"r2"', {}) }, probe[2], probe[3], ...fresh], { unordered: true });

// Stacks
const stackBody = [{ id: 12, number: 3, url: "https://api.github.com/x", html_url: "https://github.com/acme/web/stacks/3", base: { ref: "main" }, pull_requests: [
  { number: 6, title: "First", draft: false, head: { ref: "a", sha: SHA }, state: "closed", merged_at: "2026-01-01T00:00:00Z" }, { number: 7, head: { ref: "b" }, state: "open" }] }];
add("stack", "getChangeRequestStack", at, [rest("/stacks?pull_request=7", stackBody)]);
add("stack without an id", "getChangeRequestStack", at, [rest("/stacks", [{ number: 3, node_id: " ", url: "u", base: "dev", pull_requests: [] }])]);
add("stack in detail", "getChangeRequestStack", { ...at, includeDetails: true }, [rest("/stacks?pull_request=7", stackBody), rest("/stacks/3", { ...stackBody[0], base: "trunk" })]);
add("not in a stack", "getChangeRequestStack", at, [rest("/stacks", [])]);
add("stacks unsupported", "getChangeRequestStack", at, [rest("/stacks", {}, { status: 404 })]);
add("stacks failing", "getChangeRequestStack", at, [rest("/stacks", {}, { status: 500 })]);
sequence("an unchanged stack costs nothing", [["getChangeRequestStack", at], ["getChangeRequestStack", at], ["getChangeRequestStack", at]], [rest("/stacks", stackBody, { headers: { etag: 'W/"1"' } }), rest("/stacks", "", { status: 304 }), rest("/stacks", [], { headers: { etag: 'W/"2"' } })]);

// Conversation
const reaction = (content, logins, extra = {}) => ({ content, viewerHasReacted: false, reactors: { totalCount: logins.length, nodes: logins.map((l) => user(l)) }, ...extra });
const comment = (id, day, fields = {}) => ({ id, body: `Body ${id}`, createdAt: `2026-01-${day}T00:00:00Z`, lastEditedAt: null, url: `https://github.com/c/${id}`, isMinimized: false, author: user("bob"), ...fields });
const review = (id, day, state, fields = {}) => ({ id, body: "", state, submittedAt: day && `2026-01-${day}T00:00:00Z`, lastEditedAt: null, url: `https://github.com/r/${id}`, isMinimized: false, author: user("eve", { avatarUrl: "" }), ...fields });
const commit = (id, parents = 1) => ({ commit: { id, oid: `${id}-oid`, messageHeadline: `Commit ${id}`, committedDate: "2026-01-01T00:00:00Z", parents: { totalCount: parents }, authors: { nodes: [{ name: "Ada", email: "ada@x.test", user: { login: "ada" } }, { name: null, email: "co@x.test", user: null }] } } });
const talk = (fields = {}) => gql("PullRequestActivity", pr({
  author: user("ada", { avatarUrl: "" }), commits: { nodes: [commit("c1"), commit("c2", 2)] }, comments: { pageInfo: last, nodes: [comment("i1", "03"), comment("i2", "01", { isMinimized: true }), comment("i3", "02", { author: null, lastEditedAt: "2026-01-04T00:00:00Z" })] },
  reviews: { pageInfo: last, nodes: [review("r1", "02", "COMMENTED"), review("r2", "05", "APPROVED"), review("r3", "04", "DISMISSED", { body: "<!-- bot -->" }), review("r4", null, "PENDING", { body: "draft" })] }, ...fields }));
const stats = gql("PullRequestCommitStats", data({ nodes: [{ __typename: "Commit", oid: "c1-oid", additions: 5, deletions: -1, changedFilesIfAvailable: null }, null] }));
const said = (id, day, fields = {}) => ({ id, author: user("bob"), body: `Said ${id}`, createdAt: `2026-01-${day}T00:00:00Z`, lastEditedAt: null, url: `https://github.com/t/${id}`, isMinimized: false, pullRequestReview: { url: "https://github.com/r" }, reactionGroups: null, ...fields });
const thread = (id, comments, fields = {}, page = last) => ({ id, isResolved: false, isOutdated: false, path: "src/a.ts", line: 12, diffSide: "RIGHT", comments: { totalCount: comments.length, pageInfo: page, nodes: comments }, ...fields });
const threads = (fields = {}, nodes = [thread("t1", [said("m1", "03", { reactionGroups: [reaction("THUMBS_UP", ["octo", "bob"], { viewerHasReacted: true })] }), said("m2", "06", { author: null })])], page = last) => gql("ReviewThreads", data({
  viewer: { login: "Octo" }, repository: { pullRequest: {
    reviewThreads: { totalCount: nodes.length, pageInfo: page, nodes }, viewerCanUpdate: true, viewerDidAuthor: false, author: user("ada"), reactionGroups: [reaction("HEART", ["zed"]), reaction("EYES", []), reaction("NEW", ["x"])],
    comments: { nodes: [{ id: "i1", lastEditedAt: "2026-01-09T00:00:00Z", author: user("bob"), reactionGroups: [reaction("ROCKET", ["octo"], { viewerHasReacted: true })] }] }, reviews: { nodes: [{ id: "r2", lastEditedAt: null, author: bot("eve"), reactionGroups: [] }] },
    reviewRequests: { nodes: [{ requestedReviewer: user("bob") }, { requestedReviewer: { __typename: "Team", combinedSlug: "acme/core", teamName: "Core", teamAvatarUrl: null } }] },
    latestReviews: { nodes: [{ state: "APPROVED", isMinimized: false, author: user("eve") }, { state: "COMMENTED", isMinimized: true, author: user("hidden") }, { state: "COMMENTED", isMinimized: false, author: user("bob") }] },
    reviewDismissals: { pageInfo: last, nodes: [{ __typename: "ReviewDismissedEvent", dismissalMessage: "Outdated", review: { id: "r3" } }, { __typename: "Other" }] },
    commits: { nodes: [{ commit: { oid: "c1-oid", messageHeadline: "Commit c1", committedDate: "2026-01-01T00:00:00Z", authors: { nodes: [{ name: "Ada", avatarUrl: "https://a.test/x", user: { login: "ada" } }, { name: "Co", avatarUrl: "", user: null }] } } }] }, ...fields } } }));
const both = { unordered: true };
add("activity", "getChangeRequestActivity", at, [talk(), stats, threads()], both);
add("activity: hidden and outdated threads", "getChangeRequestActivity", at, [talk(), stats, threads({ commits: { nodes: [] } }, [
  thread("t1", [said("m1", "01", { isMinimized: true }), said("m2", "02")], { line: null, isOutdated: true, diffSide: "LEFT", isResolved: true }), thread("t2", [said("m3", "02", { isMinimized: true })]), thread("t3", [said("m4", "02")], { path: "" }), null])], both);
add("activity: a long thread says there is more", "getChangeRequestActivity", at, [talk(), stats, threads({}, [thread("t1", [said("m1", "03")], {}, more("tc"))])], both);
add("activity: more pages of everything", "getChangeRequestActivity", at, [
  talk({ comments: { pageInfo: more("pc"), nodes: [comment("i1", "03")] }, reviews: null }), { when: { match: "/graphql", body: '"commentsAfter":"pc"' }, body: pr({ comments: { pageInfo: last, nodes: [comment("i9", "01")] } }) }, stats,
  threads({ reviewDismissals: { pageInfo: more("d1"), nodes: [] } }, [thread("t1", [said("m1", "03")])], more("th")), gql("ReviewThreadPages", data({ viewer: { login: "octo" }, repository: { pullRequest: { reviewThreads: { totalCount: 2, pageInfo: last, nodes: [thread("t2", [said("m5", "04", { author: bot("late") })])] } } } })),
  gql("ReviewDismissals", pr({ timelineItems: { pageInfo: last, nodes: [{ __typename: "ReviewDismissedEvent", dismissalMessage: "Later", review: { id: "r3" } }] } }))], both);
add("activity without its threads", "getChangeRequestActivity", at, [talk(), stats, gql("ReviewThreads", { message: "no" }, { status: 500 })], both);
add("activity: thread rate limit fails it", "getChangeRequestActivity", at, [talk(), stats, gql("ReviewThreads", {}, { status: 429, headers: { "x-ratelimit-reset": "4102444800" } })], { results: true });
add("activity: only merge commits ask for no stats", "getChangeRequestActivity", at, [talk({ commits: { nodes: [commit("m", 2)] } }), threads()], both);
const paged = (owner) => data({ viewer: { login: "octo" }, repository: { pullRequest: { id: "PR" } }, node: { __typename: "PullRequestReviewThread", pullRequest: { id: owner }, comments: { pageInfo: more("n2"), nodes: [said("m1", "01"), said("m2", "02", { isMinimized: true, pullRequestReview: null })] } } });
add("one page of a thread", "getReviewThreadComments", { ...at, threadId: "T1", cursor: "n1" }, [gql("ReviewThreadComments", paged("PR"))]);
add("a thread of another pull request", "getReviewThreadComments", { ...at, threadId: "T1", cursor: "n1" }, [gql("ReviewThreadComments", paged("PR_other"))]);

// Files
const patch = "diff --git a/x.txt b/x.txt\nindex 1..2 100644\n--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/big.js b/big.js\nindex 3..4 100644\n--- a/big.js\n+++ b/big.js\n@@ -1 +1 @@\n-é\n";
const file = (filename, fields = {}) => ({ filename, status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b", ...fields });
const listing30 = [file("a b.txt"), file("new.txt", { status: "added" }), file("gone.txt", { status: "removed", patch: "@@ -1 +0,0 @@\n-a\n" }), file("to.txt", { status: "renamed", previous_filename: "from.txt", patch: undefined, additions: 0, deletions: 0 }), file("moved.txt", { status: "renamed", previous_filename: "était.txt" }), file("bin.png", { patch: null, additions: 0, deletions: 0 }), file("huge.js", { patch: undefined, additions: 900 }), { filename: 5 }];
const full = { when: { match: "/pulls/7" }, body: patch };
add("diff", "getDiff", at, [full]);
add("diff too large for GitHub", "getDiff", at, [rest("/files?per_page=30&page=1", listing30), rest("/pulls/7", { message: "too large" }, { status: 406 })]);
add("diff: both refused gives the first refusal", "getDiff", at, [rest("/files", { message: "later" }, { status: 500 }), rest("/pulls/7", { message: "too large" }, { status: 406 })]);
add("diff past 8 MB is read by file", "getDiff", at, [rest("/files", listing30), { when: { match: "/pulls/7" }, body: patch, times: 50_000 }]);
add("diff page", "getDiff", { ...at, cursor: "2" }, [rest("page=2", Array.from({ length: 30 }, (_, i) => file(`f${i}`)))]);
for (const cursor of ["0", "02", "x", "12345678"]) add(`diff cursor ${cursor}`, "getDiff", { ...at, cursor }, []);
add("diff of a commit", "getDiff", { ...at, commit: SHA }, [rest(`/commits/${SHA}?per_page=30&page=1`, { files: listing30 })]);
add("diff of a commit without files", "getDiff", { ...at, commit: "abcdef1" }, [rest("/commits/abcdef1", { sha: SHA })]);
add("diff of a commit that is not one", "getDiff", { ...at, commit: "main" }, []);
add("diff of one file", "getDiff", { ...at, path: "big.js" }, [{ when: { match: "/pulls/7" }, body: `${patch.trimEnd()}+${"é😀".repeat(900)}\n` }]);
add("diff of a file it does not hold", "getDiff", { ...at, path: "nope" }, [full]);
add("diff of another shape", "getDiff", { ...at, cursor: "1" }, [rest("/files", { message: "x" })]);
const refs = rest("/pulls/7", { base: { sha: BASE }, head: { sha: SHA } });
const contents = { ...at, changeType: "change", oldPath: "src/a b.ts", newPath: "src/c#d.ts" };
const old = { when: { match: "/contents/src/a%20b.ts" }, body: "old" };
const now = { when: { match: "/contents/src/c%23d.ts" }, body: "new é" };
add("file contents from the merge base", "getDiffFileContents", contents, [refs, rest("/compare/", { merge_base_commit: { sha: "c".repeat(40) } }), old, now], both);
add("file contents when the compare fails", "getDiffFileContents", contents, [refs, rest("/compare/", {}, { status: 404 }), old, now], both);
add("file contents of a new file", "getDiffFileContents", { ...contents, changeType: "new" }, [refs, now]);
add("file contents of a deleted file", "getDiffFileContents", { ...contents, changeType: "deleted" }, [refs, rest("/compare/", {}), old]);
add("file contents of a commit", "getDiffFileContents", { ...contents, commit: SHA }, [rest(`/commits/${SHA}`, { sha: SHA, parents: [{ sha: BASE }] }), old, now], both);
add("file contents of a root commit", "getDiffFileContents", { ...contents, commit: SHA, changeType: "new" }, [rest(`/commits/${SHA}`, { sha: SHA, parents: [] }), now]);
add("file contents without revisions", "getDiffFileContents", contents, [rest("/pulls/7", { base: {} })]);
add("binary file contents", "getDiffFileContents", { ...contents, changeType: "new" }, [refs, { ...now, body: "a\0b" }]);
add("oversized file contents", "getDiffFileContents", { ...contents, changeType: "new" }, [refs, { ...now, body: "x".repeat(1024), times: 1025 }]);
const files = (operation, nodes, page = last) => gql(operation, pr({ files: { pageInfo: page, nodes } }));
const viewed = (path, state) => ({ path, viewerViewedState: state });
add("viewed files", "getFilesViewed", at, [files("PullRequestFilesViewed", [viewed("a", "VIEWED"), viewed("b", "DISMISSED"), viewed("", "VIEWED"), null, viewed("c", "UNVIEWED")], more("f1")), files("PullRequestFilesViewed", [viewed("d", "VIEWED")])]);
add("viewed files, too many", "getFilesViewed", at, Array.from({ length: 6 }, (_, i) => files("PullRequestFilesViewed", [viewed(`f${i}`, "VIEWED")], more(`f${i}`))));
add("viewed files with a stuck cursor", "getFilesViewed", at, [files("PullRequestFilesViewed", [viewed("a", "VIEWED")], more("f1")), files("PullRequestFilesViewed", [viewed("b", "VIEWED")], more("f1"))]);
add("file stats", "getFileStats", at, [files("PullRequestFileStats", [{ path: "a", additions: 1, deletions: 2 }])]);
add("file stats of nothing", "getFileStats", at, [gql("PullRequestFileStats", pr(null))]);

cases.push({ name: "summaries asked together share a document", op: "together", args: { steps: [1, 2, 3].map((number) => ({ op: "pull.getChangeRequestSummary", args: { number } })) }, env: TOKEN, results: true,
  replies: [{ when: { match: "/graphql", body: "_2_number" }, body: sliced([summary(), summary(), summary()]) }] });

process.stdout.write(JSON.stringify(cases));
