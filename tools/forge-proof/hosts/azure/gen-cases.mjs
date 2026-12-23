// node gen-cases.mjs > cases.json, which ../../run.sh does and git ignores: the budget cases need answers
// of up to a megabyte. The cases repeat the same few Azure answers, so they are written once here.
import * as zlib from "node:zlib";

const cases = [];
const add = (name, op, args, replies = [], extra = {}) => cases.push({ name, op, args, replies, ...extra });
const az = (match, stdout, more = {}) => ({ when: { match: `az ${match}` }, stdout, ...more });
const invoke = (resource, stdout, more = {}) => ({ when: { match: `--resource ${resource} ` }, stdout, ...more });
const refuse = (match, stderr, code = 1) => ({ when: { match }, stdout: "", stderr, code });

const NOT_FOUND = "TF401180: The requested pull request was not found.";
const SIGNED_OUT = "Please run 'az login' to setup account.";
const THROTTLED = "ERROR: TF400733: The request has been canceled: Request was blocked due to exceeding usage of resource 'Global'.";
const ERRORS = [["missing", NOT_FOUND], ["signed out", SIGNED_OUT], ["throttled", THROTTLED], ["failing", "ERROR: boom"]];

const ORIGIN = "https://dev.azure.com/acme/Web%20App/_git/web";
const SSH = "git@ssh.dev.azure.com:v3/acme/Web%20App/web";
const LEGACY = "https://acme.visualstudio.com/DefaultCollection/Web%20App/_git/web";
const context = (remoteUrl, remoteName = "origin") => ({
  provider: { kind: "azure-devops", name: "Azure DevOps", baseUrl: "https://dev.azure.com" }, remoteName, remoteUrl,
});
const NO_AZ = { env: { PATH: "/nonexistent" } };

add("describe", "describe", {});
for (const [name, args] of [
  ["signed in", { stdout: "azure-user@example.com\n", stderr: "", exitCode: 0 }],
  ["crlf", { stdout: "azure-user@example.com\r\nmore\r\n", stderr: "", exitCode: 0 }],
  ["signed out", { stdout: "", stderr: "Please run 'az login' to setup account.\n", exitCode: 1 }],
  ["token line hidden", { stdout: "", stderr: "Token: abc\n  other line\n", exitCode: 1 }],
  ["silent failure", { stdout: "", stderr: " \n", exitCode: 1 }],
  ["blank", { stdout: "\n", stderr: "", exitCode: 0 }],
]) add(`parseAuth ${name}`, "parseAuth", args);
add("headBranchProbe", "headBranchProbe", { headSelectors: ["octo:feat", "feat", "origin/feat"], state: "open" });

// Source control provider
const change = {
  pullRequestId: 42, title: " Add Azure provider ", sourceRefName: "refs/heads/feature/source-control", targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: "a".repeat(40) }, status: "active", creationDate: "2026-01-02T00:00:00.1234567+00:00", closedDate: null,
  forkSource: null, _links: { web: { href: `${ORIGIN}/pullrequest/42` } },
};
const rest = {
  pullRequestId: 863, title: "Fix Azure link", sourceRefName: "refs/heads/fix", targetRefName: "main", status: "active",
  url: "https://dev.azure.com/saplyai/a8fe4088-ad76-4eda-aaaa-e3329713a097/_apis/git/repositories/16108a25/pullRequests/863",
  repository: { name: "CV engine", project: { name: "CV-engine" } },
};
const changes = [
  change,
  { ...change, pullRequestId: 43, status: "Completed", closedDate: "2026-01-04T10:00:00Z", isDraft: true },
  { ...change, pullRequestId: 44, status: "abandoned", closedDate: "2026-01-05T10:00:00Z", forkSource: { name: "refs/heads/x" } },
  rest,
  { ...rest, pullRequestId: 5, repository: { webUrl: "https://dev.azure.com/o/p/_git/r//" } },
  { ...rest, pullRequestId: 6, url: "https://acme.visualstudio.com/p/_apis/git/x" },
  { ...rest, pullRequestId: 7, url: "https://tfs.example.com/p/_apis/git/x" },
  { ...change, pullRequestId: 0 }, { ...change, title: "  " }, { ...change, isDraft: null }, { ...change, closedDate: "nope" }, "text", null,
];
add("sources list", "sources.listChangeRequests", { headSelector: "user/feat/1-(#2)-slug", state: "open", context: context(ORIGIN) }, [az("repos pr list", changes)]);
add("sources list all states", "seq", {
  steps: ["open", "closed", "merged", "all"].map((state) => ({ op: "sources.listChangeRequests", args: { headSelector: "octo:feat", state, limit: 3 } })),
}, [az("repos pr list", [change], { repeat: true })]);
for (const prefix of ["refs/heads/", "refs/pull/", "refs/tags/"])
  add(`sources list ${prefix}`, "sources.listChangeRequests", { headSelector: "x", source: { refName: `${prefix}@a/b#c é` }, state: "open", context: context(SSH) }, [az("repos pr list", "[]")]);
add("sources list empty output", "sources.listChangeRequests", { headSelector: "feat", state: "open" }, [az("repos pr list", " \n")]);
add("sources list unreadable", "sources.listChangeRequests", { headSelector: "feat", state: "open" }, [az("repos pr list", "{}")]);
// Rules every command of the server shares.
for (const stderr of ["Authentication failed", "401 Unauthorized", "Too Many Requests", "HTTP 429", "The pull request does not exist", "TF400733: pull request not found", "az devops login; tf400733"])
  add(`sources get stderr ${stderr}`, "sources.getChangeRequest", { reference: "42" }, [refuse("az repos pr show", stderr)]);
for (const [name, stderr] of ERRORS) {
  add(`sources list ${name}`, "sources.listChangeRequests", { headSelector: "feat", state: "open" }, [refuse("az repos pr list", stderr)]);
  add(`sources get ${name}`, "sources.getChangeRequest", { reference: "https://u:p@dev.azure.com/a/_git/b/pullrequest/42?x=1" }, [refuse("az repos pr show", stderr)]);
}
add("sources without az", "sources.getChangeRequest", { reference: "42", context: context(ORIGIN) }, [], NO_AZ);
for (const reference of ["42", " #42 ", `${ORIGIN}/pullrequest/42?_a=files`, "x/pull-request/42/", "x/_pulls/42", "@notes.txt", "--help", "feature", "x/pulls/42", "42a"])
  add(`sources get ${reference}`, "sources.getChangeRequest", { reference, context: context(LEGACY) }, [az("repos pr show", change)]);
add("sources get rest url", "sources.getChangeRequest", { reference: "863" }, [az("repos pr show", rest)]);
add("sources get unreadable", "sources.getChangeRequest", { reference: "863" }, [az("repos pr show", { ...change, title: 3 })]);

for (const [name, url] of [
  ["user", "https://user@dev.azure.com/acme/My%20Project/_git/My%20Repo"], ["shorthand", "https://dev.azure.com/acme/_git/My%20Repo"],
  ["ssh url", "ssh://git@ssh.dev.azure.com/v3/acme/project/My%20Repo"], ["old ssh", "acme@vs-ssh.visualstudio.com:v3/acme/p/r"],
  ["legacy", "https://acme.visualstudio.com/My%20Project/_git/My%20Repo/"], ["legacy collection", LEGACY], ["query", `${ORIGIN}?view=x`],
  ["http", "http://dev.azure.com/acme/p/_git/r"], ["github", "https://github.com/acme/repo"], ["at sign", "https://dev.azure.com/acme/p/_git/%40.env"],
  ["bad escape", "https://dev.azure.com/acme/p/_git/%zz"], ["bad label", "https://-acme.visualstudio.com/p/_git/r"], ["dash", "https://dev.azure.com/acme/p/_git/-repo"],
  ["dot git", "https://dev.azure.com/acme/p/_git/service.git"], ["deep", "https://dev.azure.com/acme/p/_git/r/x"],
]) {
  const repository = { name: "My Repo", webUrl: "w", remoteUrl: "r", sshUrl: "s", defaultBranch: " refs/heads/master " };
  add(`default branch ${name}`, "getDefaultBranch", { context: context(url) }, [az("repos show", repository)]);
  add(`scoped list ${name}`, "sources.listChangeRequests", { headSelector: "feat", state: "open", context: context(url) }, [az("repos pr list", "[]")]);
}
add("default branch without context", "getDefaultBranch", {});
add("default branch none", "getDefaultBranch", { context: context(ORIGIN) }, [az("repos show", { name: "n", webUrl: "w", remoteUrl: "r", sshUrl: "s", defaultBranch: null })]);
add("default branch failing", "getDefaultBranch", { context: context(ORIGIN) }, [refuse("az repos show", "boom")]);

const repository = { name: "repo", webUrl: "https://w", remoteUrl: "https://r", sshUrl: "git@s:x", project: { name: "project" } };
for (const path of ["project/repo", "repo", " a / project / repo ", "@p/repo", "project/@r", "@r"]) {
  add(`clone urls ${path}`, "getRepositoryCloneUrls", { repository: path, context: context(ORIGIN) }, [az("repos show", repository)]);
  add(`create repository ${path}`, "createRepository", { repository: path, visibility: "private" }, [az("repos create", { ...repository, project: undefined })]);
}
const guid = "0a1b2c3d-0000-1111-2222-333344445555";
add("clone urls both at", "getRepositoryCloneUrls", { repository: "@p/@r" }, [az("devops project show", { id: guid }), az("repos show", repository)]);
add("clone urls both at bad id", "getRepositoryCloneUrls", { repository: "@p/@r" }, [az("devops project show", { id: "@x" })]);
add("clone urls unreadable", "getRepositoryCloneUrls", { repository: "p/r?token=1" }, [az("repos show", { ...repository, sshUrl: " " })]);
add("create repository failing", "createRepository", { repository: "p/r", visibility: "private" }, [refuse("az repos create", "unknown")]);

const body = { files: { "body.md": "The body\n" } };
const created = { baseRefName: "main", headSelector: "octo:feature", bodyFile: "$CWD/body.md" };
for (const [name, args] of [
  ["plain", { title: "Add it" }], ["at title", { title: "@notes.txt", draft: true }], ["equals title", { title: "a=@notes.txt" }],
  ["at branches", { title: "x", baseRefName: "@base", headSelector: "@head", context: context(ORIGIN) }],
  ["target", { title: "x", source: { refName: "s" }, target: { refName: "t" }, context: context(SSH) }],
]) add(`create change ${name}`, "createChangeRequest", { ...created, ...args }, [az("repos pr create", "{}")], body);
add("create change failing", "createChangeRequest", { ...created, title: "x" }, [refuse("az repos pr create", SIGNED_OUT)], body);

// `git remote -v` picks the scope when T3 selected no remote.
const remotes = (...entries) => entries.map(([name, url, filter = ""]) => `${name}\t${url} (fetch)${filter}\n${name}\tpush-url (push)\n`).join("");
const azure = (org) => `https://dev.azure.com/${org}/P/_git/R`;
for (const [name, reply] of [
  ["origin wins", { stdout: remotes(["upstream", azure("up")], ["origin", azure("own")]) }],
  ["first azure", { stdout: remotes(["github", "https://github.com/a/b"], ["zebra", azure("zebra")], ["alpha", azure("alpha")]) }],
  ["foreign origin", { stdout: remotes(["upstream", azure("up")], ["origin", "https://github.com/a/b"]) }],
  ["partial clone", { stdout: remotes(["origin", "https://dev.azure.com/o/My Project/_git/R", " [blob:none]"]) }],
  ["cut line", { stdout: `origin\t${azure("own")} (fetch)` }], ["odd line", { stdout: `${remotes(["origin", azure("own")])}what\n` }],
  ["no repository", { stdout: "", stderr: "fatal: not a git repository", code: 128 }],
  ["too long", { stdout: `${remotes(["origin", azure("own")])}${remotes(["x", `https://e/${"y".repeat(66_000)}`])}` }],
]) add(`primary remote ${name}`, "sources.getChangeRequest", { reference: "42" }, [{ when: { match: "git remote -v" }, ...reply }, az("repos pr show", change)], { git: true });

// Templates and checkouts run on real repositories.
const GIT = {
  GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b.c", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b.c",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_CONFIG_NOSYSTEM: "1",
};
const COMMIT = "git add -A && git commit -q --allow-empty -m base";
const PUBLISH = "git remote add origin ../origin.git && git update-ref refs/remotes/origin/main main && git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main";
const template = (name, files, { before = "true", publish = PUBLISH, after = "true" } = {}) =>
  add(`template ${name}`, "readChangeRequestTemplate", { treeish: "release" }, [], {
    files, env: GIT, setup: `git init -q -b main . && ${before} && ${COMMIT} && ${publish} && ${after}`,
  });
template("folder", { ".AzureDevOps/PULL_REQUEST_TEMPLATE.TXT": " Template \n", "pull_request_template.md": "Root" });
template("folder order", { "docs/pull_request_template.md": "docs", ".vsts/pull_request_template.md": "vsts" });
template("root after docs", { "docs/other.md": "x", "Pull_Request_Template.md": "Root" });
template("nested only", { "docs/deep/pull_request_template.md": "x" });
template("symlink", { "secret.txt": "x" }, { before: "ln -s secret.txt pull_request_template.md" });
template("blank", { "pull_request_template.md": " \n" });
template("long", { "pull_request_template.md": "line of text é\n".repeat(1000) });
template("exact limit", { "pull_request_template.md": "x".repeat(8000) });
template("huge tree", { "pull_request_template.md": "x" }, { before: "for i in $(seq 1 2000); do : > file-$i; done" });
template("other branch and checkout", { "pull_request_template.md": "main" }, { after: "git checkout -q -b release && echo release > pull_request_template.md && git commit -qam r && echo edited > pull_request_template.md" });
template("first remote", { "pull_request_template.md": "main" }, { publish: PUBLISH.replaceAll("origin", "upstream") });
template("no head", { "pull_request_template.md": "main" }, { publish: "git remote add origin ../origin.git" });
template("no remote", { "pull_request_template.md": "main" }, { publish: "true" });
add("template no repository", "readChangeRequestTemplate", { treeish: "release" });

const REFS = "git symbolic-ref -q HEAD; git for-each-ref --format='%(refname) %(objectname) %(upstream)'; git config --local --list | grep -E '^(remote|branch)[.]' | sort; cat a.txt";
const HEAD_BRANCH = "feature/source-control";
const checkout = (name, { more = {}, args = {}, setup = "true", replies } = {}) =>
  add(`checkout ${name}`, "checkoutChangeRequest", { reference: "42", context: context(ORIGIN, "up"), ...args }, replies ?? [az("repos pr show", { ...change, ...more })], {
    files: { "a.txt": "base\n" }, env: GIT, after: REFS,
    setup: [
      "git init -q -b main .", COMMIT, "git init -q --bare -b main ../r.git", `git checkout -q -b ${HEAD_BRANCH}`, "echo feature > a.txt", "git commit -qam feature",
      `git push -q ../r.git main ${HEAD_BRANCH}`, "git checkout -q main", `git branch -q -D ${HEAD_BRANCH}`, "git remote add up ../r.git", "git remote add origin ../r.git", setup,
    ].join("\n"),
  });
checkout("new branch");
checkout("without context", { args: { context: undefined } });
checkout("existing branch", { setup: `git branch -q ${HEAD_BRANCH} main` });
checkout("current branch", { setup: `git checkout -q -b ${HEAD_BRANCH} main` });
checkout("fork", { more: { forkSource: { name: "refs/heads/x" } } });
checkout("missing remote branch", { more: { sourceRefName: "refs/heads/nope" } });
checkout("missing remote branch, local kept", { more: { sourceRefName: "refs/heads/nope" }, setup: "git branch -q nope main" });
checkout("local changes", { setup: "echo dirty > a.txt" });
checkout("unreachable remote", { setup: "rm -rf ../r.git" });
checkout("unknown pull request", { replies: [refuse("az repos pr show", NOT_FOUND)] });

// Pull requests
const pull = {
  pullRequestId: 42, title: "Add the page", description: "Body text", status: "active", isDraft: false, mergeStatus: "succeeded",
  createdBy: { displayName: "Ana", uniqueName: "ana@acme.dev", imageUrl: "https://i/1" },
  reviewers: [{ displayName: "Bilal", uniqueName: "bilal@acme.dev" }, { displayName: " " }, { displayName: "Team" }], labels: null,
  sourceRefName: "refs/heads/feat/page", targetRefName: "refs/heads/main", creationDate: "2026-07-01T00:00:00Z",
  url: "https://dev.azure.com/acme/_apis/git/repositories/web/pullRequests/42", repository: { name: "web", project: { name: "platform" } },
};
const show = (more = {}) => az("repos pr show", { ...pull, ...more });
const pulls = (count, from) => Array.from({ length: count }, (_, i) => ({ ...pull, pullRequestId: from + i, labels: [{ name: "bug" }, { name: " " }] }));
add("viewer", "getViewer", {}, [az("account show", { name: "bilal@acme.dev", type: "user" })]);
add("viewer by listing", "getViewer", {}, [az("account show", ""), az("repos pr list", [pull])]);
add("viewer unnamed", "getViewer", {}, [az("account show", { name: null }), az("repos pr list", "")]);
add("viewer unreadable", "getViewer", {}, [az("account show", "nope"), az("repos pr list", "nope")]);
add("viewer signed out", "getViewer", {}, [refuse("az account show", SIGNED_OUT), refuse("az repos pr list", SIGNED_OUT)]);
add("viewer without az", "getViewer", {}, [], NO_AZ);

for (const [name, args, replies] of [
  ["whole", { limit: 10 }, [pulls(3, 1)]], ["cut", { limit: 2 }, [pulls(3, 1)]], ["exact", { limit: 3 }, [pulls(3, 1)]], ["empty", { limit: 3 }, [""]],
  ["skipped rows", { limit: 3 }, [[{ bad: 1 }, ...pulls(2, 1), { ...pull, sourceRefName: " " }], [...pulls(2, 5)]]],
  ["skipped rows then none", { limit: 2 }, [[{}, {}, {}], []]], ["unreadable", { limit: 2 }, ["{}"]],
  ["cursor", { limit: 10, cursor: { updatedBefore: "2026-07-02T00:00:00Z", delivered: 20 } }, [pulls(2, 1)]],
  ["authored", { limit: 5, state: "merged", involvement: "authored", filters: { author: "ana@acme.dev" } }, [[{ ...pull, status: "completed", closedDate: "2026-07-05T00:00:00Z" }]]],
  ["reviewing", { limit: 5, state: "closed", involvement: "reviewing", filters: { author: " @Me " } }, [[{ ...pull, status: "abandoned", closedDate: "2026-07-05T00:00:00Z", mergeStatus: "conflicts" }]]],
  ["author", { limit: 5, state: "all", filters: { author: "ana@acme.dev" } }, [pulls(1, 1)]],
  ["at values", { limit: 5, repository: "@web", viewer: "@bilal", involvement: "reviewing", filters: { author: "@ana" } }, [pulls(1, 1)]],
  ["two at values", { limit: 5, viewer: "@bilal", involvement: "reviewing", filters: { author: "@ana" } }, [pulls(1, 1)]],
]) add(`list ${name}`, "listChangeRequests", args, replies.map((stdout) => az("repos pr list", stdout)));
for (const [name, stderr] of ERRORS) {
  add(`list ${name} error`, "listChangeRequests", { limit: 5 }, [refuse("az repos pr list", stderr)]);
  add(`preview ${name} error`, "getChangeRequestPreview", { number: 42 }, [refuse("az repos pr show", stderr)]);
}
add("preview", "getChangeRequestPreview", { number: 42 }, [show({ isDraft: null, createdBy: null })]);
add("preview without branches", "getChangeRequestPreview", { number: 42 }, [show({ url: null, repository: null })]);
add("preview unreadable", "getChangeRequestPreview", { number: 42 }, [show({ title: null })]);

const BUILD = "0609b952-1397-4640-95ec-e00a01b2c241";
const policy = (status, more = {}, settings = {}, context) => ({
  status, context, configuration: { url: "https://dev.azure.com/acme/p-guid/_apis/policy/configurations/1", isBlocking: true, isEnabled: true, type: { id: BUILD, displayName: "Build" }, settings, ...more },
});
const policies = [
  policy("approved", {}, { displayName: "CI" }, { buildId: 7 }), policy("rejected", { isBlocking: false }, { defaultDisplayName: "Lint" }, { buildId: 8 }),
  policy("broken"), policy("running", {}, null, { buildDefinitionName: "Nightly" }), policy("notApplicable", {}, { statusName: "ext/status" }),
  policy("queued"), policy("queued", {}, { manualQueueOnly: true }), policy("queued", { isBlocking: false }, { displayName: "Opt" }, { isExpired: true, buildId: 9 }),
  policy("weird"), policy("approved", { isEnabled: false }), policy("approved", { isDeleted: true }), policy("approved", { type: { id: "fa4e907d", displayName: "Reviewers" } }),
  policy("approved", { type: { id: "CBDC66DA-9728-4af8-aada-9a5a32e4a226" } }),
];
const checks = (stdout, more) => az("repos pr policy list", stdout, more);
add("checks", "getChangeRequestChecks", { number: 42 }, [show(), checks(policies)]);
add("checks draft", "getChangeRequestChecks", { number: 42 }, [show({ isDraft: true }), checks(policies)]);
add("checks paged", "getChangeRequestChecks", { number: 42 }, [show(), checks(Array(100).fill(policies[0])), checks([policies[1]])]);
add("checks endless", "getChangeRequestChecks", { number: 42 }, [show(), checks(Array(100).fill(policies[0]), { repeat: true })]);
add("checks bad row", "getChangeRequestChecks", { number: 42 }, [show(), checks([...policies, { status: "x" }])]);
add("checks too long", "getChangeRequestChecks", { number: 42 }, [show(), checks("x".repeat(1_000_100))]);
add("summary", "getChangeRequestSummary", { number: 42 }, [show(), checks(policies)]);
add("summary passing", "getChangeRequestSummary", { number: 42 }, [show(), checks([policies[0]])]);
add("summary no checks", "getChangeRequestSummary", { number: 42 }, [show({ status: "completed", closedDate: "2026-07-05T00:00:00Z" }), checks([])]);
add("summary checks unreadable", "getChangeRequestSummary", { number: 42 }, [show(), checks("nope")]);

const HEAD = "a".repeat(40), BASE = "b".repeat(40), NEXT = "c".repeat(40);
const iteration = (id, head = HEAD) => ({ id, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: BASE } });
const iterations = invoke("pullRequestIterations", { value: [iteration(2, NEXT), iteration(1), { id: 3 }, { id: 4, sourceRefCommit: { commitId: HEAD }, commonRefCommit: null }] });
const entries = (list, more = {}) => invoke("pullRequestIterationChanges", { changeEntries: list, ...more });
const id = (digit) => digit.repeat(40);
const edit = (path, more = {}) => ({ changeType: "edit", item: { path: `/${path}`, objectId: id("1").toUpperCase().slice(0, 39) + "A", originalObjectId: id("2") }, ...more });
const labels = invoke("pullRequestLabels", { count: 1, value: [{ id: "4f1c", name: "release-1.0" }, { name: null }, 3] });
add("detail", "getChangeRequest", { number: 42 }, [show({ autoCompleteSetBy: { displayName: "Ana" }, completionOptions: { mergeStrategy: "Squash" } }), iterations, entries([edit("a.ts"), edit("b.ts")]), checks(policies), labels]);
add("detail with nothing else readable", "getChangeRequest", { number: 42 }, [show({ labels: [{ name: "kept" }] }), refuse("pullRequestIterations", "x"), refuse("policy list", "x"), refuse("pullRequestLabels", "x")]);
add("detail without a location", "getChangeRequest", { number: 42 }, [show({ repository: { name: "web" }, _links: { web: { href: "https://x/42" } } }), checks([])]);
for (const [strategy, more] of [["rebase", {}], ["RebaseMerge", {}], ["noFastForward", {}], ["other", { squashMerge: true }], ["other", {}]])
  add(`detail auto merge ${strategy} ${JSON.stringify(more)}`, "getChangeRequest", { number: 42 }, [show({ _links: { web: { href: "https://x/42" } }, repository: null, autoCompleteSetBy: {}, completionOptions: { mergeStrategy: strategy, ...more } }), checks([])]);
add("detail merge options without auto complete", "getChangeRequest", { number: 42 }, [show({ _links: { web: { href: "https://x/42" } }, repository: null, completionOptions: { mergeStrategy: "squash" } }), checks([])]);

const comment = (more) => ({ id: 1, content: "Hello", author: { displayName: "Ana" }, publishedDate: "2026-07-03T00:00:00Z", commentType: "text", ...more });
const threads = {
  value: [
    { id: 9, threadContext: { filePath: "/src/a.ts" }, comments: [comment(), comment({ id: 2, commentType: "System" }), comment({ id: 3, isDeleted: true }), comment({ id: 4, content: " " })] },
    { id: 8, threadContext: null, comments: [comment({ id: null, publishedDate: "2026-07-02T00:00:00Z" }), comment({ id: 5, publishedDate: null })] },
    { id: 7, isDeleted: true, comments: [comment()] }, { id: "x" }, { id: 6, comments: [{ id: "bad" }] },
  ],
};
add("activity", "getChangeRequestActivity", { number: 42 }, [show(), invoke("pullRequestThreads", threads)]);
add("activity unreadable", "getChangeRequestActivity", { number: 42 }, [show(), invoke("pullRequestThreads", "[]")]);
add("activity without a location", "getChangeRequestActivity", { number: 42 }, [show({ repository: {}, _links: { web: { href: "https://x" } } })]);
add("activity failing", "getChangeRequestActivity", { number: 42 }, [refuse("az repos pr show", NOT_FOUND)]);
add("permissions", "getViewerPermissions", { number: 42 });

// Diffs
const item = (path, commit, stdout) => ({ when: { match: `path=${encodeURIComponent(`/${path}`)} versionDescriptor.versionType=commit versionDescriptor.version=${commit}` }, stdout });
const sides = (path, before, after) => [item(path, BASE, { content: before }), item(path, NEXT, { content: after })];
const noBlobs = refuse("--resource blobs", "x");
const diff = (name, list, replies, args = {}, more = {}) =>
  add(`diff ${name}`, "getDiff", { number: 42, ...args }, [show(), iterations, entries(list, more), ...replies], { unordered: true });
const lines = (prefix, count, width = 0) => `${Array.from({ length: count }, (_, i) => `${prefix} ${i} ${"z".repeat(width)}`).join("\n")}\n`;
const numbered = (count, change = {}) => Array.from({ length: count }, (_, i) => change[i] ?? `line ${i}`).filter((l) => l !== null).join("\n");
diff("changed", [edit("README.md")], [noBlobs, ...sides("README.md", "one\ntwo\nthree\n", "one\ntwo again\nthree\n")]);
diff("kinds", [
  { changeType: "add", item: { path: "/new.md", objectId: id("1") } }, { changeType: "delete", sourceServerItem: "/gone.md", item: { originalObjectId: id("2") } },
  { changeType: "rename", sourceServerItem: "/docs/old.md", item: { path: "/docs/new.md" } }, { changeType: "edit, rename", originalPath: "/x y.md", item: { path: "/x\tz.md" } },
  { changeType: "edit", item: { path: "/dir", isFolder: true } }, { changeType: "edit", item: { path: "/sub", gitObjectType: "commit" } }, { changeType: 3 }, { changeType: "edit" },
], [
  noBlobs, item("new.md", NEXT, { content: "one\ntwo" }), item("gone.md", BASE, { content: "gone\n" }), ...sides("docs/old.md", "same\n", "x"),
  item("docs/new.md", NEXT, { content: "same\n" }), item("x y.md", BASE, { content: "a\nb" }), item("x\tz.md", NEXT, { content: "a\nb\n" }),
]);
diff("many hunks", [edit("h#&.ts")], [noBlobs, ...sides("h#&.ts", numbered(60), numbered(60, { 0: "first", 7: null, 15: "x\ny", 40: "changed", 59: "last" }))]);
diff("shuffled", [edit("s.ts")], [noBlobs, ...sides("s.ts", "a\nb\nc\na\nb\nb\na\n", "c\nb\na\nb\na\nc\n")]);
diff("newline only", [edit("n.ts"), edit("crlf.ts")], [noBlobs, ...sides("n.ts", "a\nb\n", "a\nb"), ...sides("crlf.ts", "a\r\nb\r\n", "a\nb\n")]);
diff("empty and same", [edit("e.ts"), edit("s.ts")], [noBlobs, ...sides("e.ts", "", ""), ...sides("s.ts", "a\n", "a\n")]);
diff("binary", [edit("logo.png"), edit("nul.bin")], [
  noBlobs, item("logo.png", BASE, { content: "aGk=" }), item("logo.png", NEXT, { content: "aGk=", contentMetadata: { isBinary: true } }), ...sides("nul.bin", "a\u0000b", "c"),
]);
diff("too far apart", [edit("g.ts"), edit("after.ts")], [noBlobs, ...sides("g.ts", lines("old", 2000), lines("new", 2000)), ...sides("after.ts", "a\n", "b\n")]);
diff("too big", [edit("big.ts"), edit("long.ts")], [noBlobs, ...sides("big.ts", "x".repeat(524_289), "y"), ...sides("long.ts", `${"p".repeat(300_000)}\n`, `${"q".repeat(300_000)}\n`)]);
// TypeScript kills the read of the other side when one is refused; the delay lets that one be sent first.
diff("refused file", [edit("a.ts"), edit("b.ts"), edit("c.ts")], [noBlobs, ...sides("a.ts", "1\n", "2\n"), item("b.ts", BASE, { content: "1\n" }), { ...refuse(`path=%2Fb.ts versionDescriptor.versionType=commit versionDescriptor.version=${NEXT}`, "x"), delay: 1500 }, ...sides("c.ts", "1\n", "2\n")]);
diff("truncated list", [edit("a.ts")], [noBlobs, ...sides("a.ts", "1\n", "2\n")], {}, { nextSkip: 10_000 });
diff("odd next skip", [edit("a.ts")], [noBlobs, ...sides("a.ts", "1\n", "2\n")], {}, { nextSkip: 1.5 });
diff("bad cursor", [edit("a.ts")], [noBlobs, ...sides("a.ts", "1\n", "2\n")], { cursor: "2:x" });
diff("second file", [edit("a.ts"), edit("b.ts")], [noBlobs, ...sides("b.ts", "1\n", "2\n")], { cursor: "2:1" });
diff("unknown iteration", [edit("a.ts")], [], { cursor: "77:0" });
diff("past the end", [edit("a.ts")], [], { cursor: "2:9" });
add("diff signed out", "getDiff", { number: 42 }, [show(), iterations, entries([edit("a.ts")]), refuse("--resource blobs", SIGNED_OUT)]);
add("diff throttled per file", "getDiff", { number: 42 }, [show(), iterations, entries([{ changeType: "add", item: { path: "/a.ts" } }]), refuse("--resource items", THROTTLED)]);
add("diff without a location", "getDiff", { number: 42 }, [show({ repository: {}, _links: { web: { href: "https://x" } } })]);
add("diff paged changes", "getDiff", { number: 42 }, [
  show(), iterations, entries([{ changeType: "add", item: { path: "/a.ts" } }], { nextSkip: 2000 }), entries([{ changeType: "add", item: { path: "/b.ts" } }], { nextSkip: 0 }),
  item("a.ts", NEXT, { content: "1\n" }), item("b.ts", NEXT, { content: "2\n" }),
], { unordered: true });

/** Entries as Azure streams them: data descriptors, with sizes only in the central directory. */
const zip = (list) => {
  const parts = [], directory = [];
  let offset = 0;
  for (const [name, data, stored] of list) {
    const label = Buffer.from(name), plain = Buffer.from(data), packed = stored ? plain : zlib.deflateRawSync(plain);
    const local = Buffer.alloc(30), tail = Buffer.alloc(16), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0), local.writeUInt16LE(8, 6), local.writeUInt16LE(stored ? 0 : 8, 8), local.writeUInt16LE(label.length, 26);
    tail.writeUInt32LE(0x08074b50, 0), tail.writeUInt32LE(packed.length, 8), tail.writeUInt32LE(plain.length, 12);
    central.writeUInt32LE(0x02014b50, 0), central.writeUInt16LE(stored ? 0 : 8, 10), central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(plain.length, 24), central.writeUInt16LE(label.length, 28), central.writeUInt32LE(offset, 42);
    parts.push(local, label, packed, tail), directory.push(central, label);
    offset += local.length + label.length + packed.length + tail.length;
  }
  const middle = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0), end.writeUInt16LE(list.length, 8), end.writeUInt16LE(list.length, 10), end.writeUInt32LE(middle.length, 12), end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, middle, end]);
};
const blobs = (bytes) => ({ when: { match: "--resource blobs" }, stdout: "", out: { arg: "--out-file", base64: Buffer.from(bytes).toString("base64") } });
const both = (path, before, after) => ({ changeType: "edit", item: { path: `/${path}`, objectId: id(after), originalObjectId: id(before) } });
diff("from blobs", [both("plain.ts", "a", "b"), both("bom.ts", "c", "d"), both("bin", "a", "e"), both("latin", "a", "F"), both("utf16", "a", "9"), both("stored", "8", "b")], [
  blobs(zip([[id("a"), "plain text\n"], [id("b"), "plain café ✓\n"], [id("c"), "\uFEFFone\n"], [id("d"), "\uFEFFtwo\n"], [id("e"), [0x89, 0, 1]], [id("f"), [0x63, 0xe9]], [id("9"), [0xff, 0xfe, 0x68, 0]], [id("8"), "stored\n", true], [id("7"), "never asked for"]])),
  ...sides("latin", "plain\n", "café\n"), ...sides("utf16", "plain\n", "h\n"),
]);
diff("from a broken archive", [both("a.ts", "a", "b")], [blobs("not a zip at all, but long enough"), ...sides("a.ts", "1\n", "2\n")]);
diff("from no archive", [both("a.ts", "a", "b")], [{ when: { match: "--resource blobs" }, stdout: "" }, ...sides("a.ts", "1\n", "2\n")]);
const wide = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
add("diff in two slices", "seq", {
  steps: [{ op: "getDiff", args: { number: 42 } }, { op: "getDiff", args: { number: 42, cursor: "2:2" } }, { op: "getDiffFileContents", args: { number: 42, changeType: "change", oldPath: "a.ts", newPath: "a.ts" } }, { op: "getChangeRequestActivity", args: { number: 42 } }],
}, [show(), { ...iterations, repeat: true }, entries(wide.map((p) => edit(p))), { ...noBlobs, repeat: true }, ...wide.flatMap((p) => sides(p, lines("old", 100, 900), lines("new", 100, 900))).map((r) => ({ ...r, repeat: true })), invoke("pullRequestThreads", threads)], { unordered: true });

const contents = (args) => ({ number: 42, oldPath: "old.ts", newPath: "new.ts", ...args });
add("contents", "getDiffFileContents", contents({ changeType: "rename-changed" }), [show(), iterations, item("old.ts", BASE, { content: "1" }), item("new.ts", NEXT, { content: "2" })], { unordered: true });
add("contents new", "getDiffFileContents", contents({ changeType: "new" }), [show(), iterations, item("new.ts", NEXT, { content: null })]);
add("contents deleted", "getDiffFileContents", contents({ changeType: "deleted" }), [show(), iterations, item("old.ts", BASE, "nope")]);
add("contents without iterations", "getDiffFileContents", contents({ changeType: "new" }), [show(), invoke("pullRequestIterations", { value: [] })]);
const revised = [edit("README.md", { item: { path: "/README.md", objectId: "8f80" } }), { changeType: "delete", item: { path: "/gone.md", objectId: "0000" } }];
add("revisions", "getFileRevisions", { number: 42, paths: ["README.md", "gone.md", "never.md"] }, [show(), iterations, entries(revised)]);
add("revisions of a cut list", "getFileRevisions", { number: 42, paths: ["README.md", "never.md"] }, [show(), iterations, entries(revised, { nextSkip: 10_000 })]);
add("revisions of nothing", "getFileRevisions", { number: 42, paths: [] });
add("revisions failing", "getFileRevisions", { number: 42, paths: ["a"] }, [show(), refuse("pullRequestIterations", "x")]);

const acted = az("repos pr update", { ...pull, autoCompleteSetBy: { displayName: "A" }, completionOptions: { squashMerge: true } });
for (const [action, mergeMethod] of [["merge", "squash"], ["merge", "merge"], ["merge"], ["ready"], ["draft"], ["close"], ["reopen"], ["enable-auto-merge"], ["enable-auto-merge", "squash"], ["enable-auto-merge", "merge"], ["disable-auto-merge"], ["update-branch"]])
  add(`action ${action} ${mergeMethod ?? ""}`, "runAction", { number: 42, action, ...(mergeMethod && { mergeMethod }) }, [acted]);
add("action silent", "runAction", { number: 42, action: "close" }, [az("repos pr update", "")]);
add("action failing", "runAction", { number: 42, action: "close" }, [refuse("az repos pr update", "Unauthorized")]);
for (const [name, args] of [["title", { title: "New" }], ["dash body", { body: "- a\n- b" }], ["one at", { title: "New", body: "@notes" }], ["both at", { title: "@t", body: "@b" }], ["nothing", {}]])
  add(`update ${name}`, "updateChangeRequest", { number: 42, ...args }, [az("repos pr update", "{}", { repeat: true })]);
add("update failing", "updateChangeRequest", { number: 42, title: "x" }, [refuse("az repos pr update", NOT_FOUND)]);
for (const requested of [true, false])
  add(`reviewers ${requested}`, "setReviewerRequest", { number: 42, requested, reviewers: [{ id: "a@acme.dev", kind: "user" }, { id: "b@acme.dev", kind: "user" }] }, [az("repos pr reviewer", "[]")]);
add("reviewers flag", "setReviewerRequest", { number: 42, requested: true, reviewers: [{ id: " --query", kind: "user" }] });
for (const op of ["listReviewerCandidates", "comment", "submitReview", "replyToThread", "setThreadResolution", "setReaction"]) add(op, op, { number: 42, body: "x", threadId: "1" });

// Issues
const work = {
  id: 7, url: "https://dev.azure.com/acme/_apis/wit/workItems/7",
  fields: {
    "System.Title": "Composer loses focus", "System.State": "Shipped", "System.CreatedDate": "2026-07-01T00:00:00Z", "System.ChangedDate": "2026-07-03T00:00:00Z",
    "Microsoft.VSTS.Common.ClosedDate": "2026-07-03T00:00:00Z", "System.CreatedBy": { uniqueName: "octo@acme.test", displayName: "Octo Cat" },
    "System.AssignedTo": "Theo <theo@acme.test>", "System.Tags": "bug; ui; bug", "System.TeamProject": "Web App", "System.WorkItemType": "Bug",
    "System.CommentCount": 2, "System.Description": "<p>Typing drops focus.</p>",
  },
  relations: [
    { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p-guid%2Fr-guid%2F50" }, { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p-guid%2Fr-guid%2F51" },
    { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p-guid%2Fr-guid%2F50" }, { rel: "System.LinkTypes.Related", url: "https://dev.azure.com/acme/_apis/wit/workItems/8" },
  ],
};
const fields = (more, top = {}) => ({ ...work, ...top, fields: { ...work.fields, ...more } });
const types = { value: [{ name: "Epic", states: [{ name: "Funded", category: "Proposed" }] }, { name: "Bug", states: [{ name: "Active", category: "InProgress" }, { name: "Shipped", category: "Completed" }] }] };
const workTypes = (value = types, more = {}) => invoke("workitemtypes", value, more);
const showItem = (value = work, more = {}) => az("boards work-item show", value, more);
const talk = {
  continuationToken: "next-token",
  comments: [
    { id: 3, text: "Still happening.", createdDate: "2026-07-04T00:00:00Z", createdBy: { uniqueName: "octo@acme.test" } },
    { id: 1, text: null, createdDate: "2026-07-02T00:00:00Z", createdBy: { displayName: "Julius" }, reactions: [{ type: "Like", count: 2, isCurrentUserEngaged: true }, { type: "dislike", count: 0 }, { type: "wave", count: 1 }] },
    { id: 2, text: "gone", createdDate: "2026-07-02T00:00:00Z", isDeleted: true }, { id: 4 },
  ],
};
const updates = {
  value: [
    { id: 1, revisedDate: "2026-07-01T00:00:00Z", fields: { "System.Title": { newValue: "x" } } },
    { id: 2, revisedDate: "9999-01-01T00:00:00Z", revisedBy: { uniqueName: "theo@acme.test" }, fields: { "System.ChangedDate": { newValue: "2026-07-03T00:00:00Z" }, "System.State": { oldValue: "Active", newValue: "Shipped" }, "System.Tags": { oldValue: "ui; old", newValue: "bug; ui" } } },
    { id: 3, revisedDate: "2026-07-04T00:00:00Z", fields: { "System.State": { oldValue: "Shipped", newValue: "Active" }, "System.Title": { oldValue: "a", newValue: " b " }, "System.AssignedTo": { oldValue: { uniqueName: "a@x" }, newValue: "B <b@x>" } } },
    { id: 4, revisedDate: "2026-07-05T00:00:00Z", fields: { "System.State": { oldValue: "Active", newValue: "New" }, "System.AssignedTo": { newValue: { displayName: "C" } }, "System.Tags": { newValue: "ui" } } },
    { id: 5, revisedDate: "x", fields: null }, { id: 6 },
  ],
};
const linked = (number, stdout) => az(`repos pr show --detect false --organization https://dev.azure.com/acme --id ${number}`, stdout);
const rest7 = [invoke("comments", talk), invoke("updates", updates), linked(50, { ...pull, pullRequestId: 50, status: "completed" }), refuse("--id 51", NOT_FOUND)];
add("tracker viewer", "issues.getViewer", {});
add("issue", "getIssue", { key: "7" }, [workTypes(), showItem(), ...rest7], { unordered: true });
const plainItem = (more, top = {}) => fields(more, { relations: null, ...top });
const quiet = [invoke("comments", {}), invoke("updates", { value: null })];
for (const [name, item, type = types, args = {}] of [
  ["repro steps", plainItem({ "System.Description": undefined, "Microsoft.VSTS.TCM.ReproSteps": "<div>Open it.</div>" })],
  ["empty bug", plainItem({ "System.Description": " " })],
  ["stock states", plainItem({ "System.WorkItemType": "Task", "System.State": null }), { value: [{ name: "Task" }] }],
  ["unknown type", plainItem({ "System.WorkItemType": null, "System.AssignedTo": null, "System.Tags": null, "System.CommentCount": -1 })],
  ["legacy host", plainItem({}, { url: "https://acme.visualstudio.com/Web%20App/_apis/wit/workItems/7" }), types, { host: "acme.visualstudio.com", scope: "Web App" }],
  ["legacy collection", plainItem({}, { url: "https://acme.visualstudio.com/DefaultCollection/x/_apis/wit/workItems/7" }), types, { host: "Acme.VisualStudio.com", scope: "DefaultCollection/web app" }],
]) add(`issue ${name}`, "getIssue", { key: "7", ...args }, [workTypes(type), showItem(item), ...quiet], { unordered: true });
for (const [name, args, replies] of [
  ["bad key", { key: "07" }, []], ["bad scope", { key: "7", scope: "acme" }, []], ["at scope", { key: "7", scope: "acme/@secrets" }, []],
  ["other project", { key: "7", scope: "acme/Other" }, [workTypes(), showItem()]], ["no title", { key: "7" }, [workTypes(), showItem(fields({ "System.Title": " " }))]],
  ["no page", { key: "7" }, [workTypes(), showItem({ ...work, url: "https://dev.azure.com/_apis/wit/workItems/7" })]],
  ["unreadable item", { key: "7" }, [workTypes(), showItem({ ...work, id: "7" })]], ["unreadable types", { key: "7" }, [workTypes({ value: [{}] })]],
  ["types failing", { key: "7" }, [refuse("workitemtypes", THROTTLED)]],
]) add(`issue ${name}`, "getIssue", args, replies);
add("issue long history", "getIssue", { key: "7" }, [workTypes(), showItem(plainItem({})), invoke("comments", {}), invoke("updates", { value: Array.from({ length: 100 }, (_, i) => ({ ...updates.value[1], id: i + 2 })) }, { repeat: true })], { unordered: true });

const wiql = (ids, more = {}) => invoke("wiql", { workItems: ids && ids.map((n) => ({ id: n })) }, more);
const batch = (value, more = {}) => invoke("workitemsbatch", value, more);
const rows = { count: 2, value: [work, { ...work, id: 9 }, { id: 3 }, null] };
add("issues", "listIssues", { state: "open", involvement: "mentioned", labels: ["o'hare", "x"], assignee: "theo@acme.test", sort: "created", limit: 2, cursor: "2026-07-01T00:00:00Z|7" }, [workTypes(), wiql([9, 7, 3]), batch(rows)]);
add("issues closed", "listIssues", { state: "closed", involvement: "assigned", query: "  it's é ", limit: 2 }, [workTypes({ value: [] }), wiql([9, 7, 3]), batch(rows)]);
add("issues all", "listIssues", { state: "all", involvement: "authored", limit: 900, query: " " }, [workTypes(), wiql([7]), batch(rows)]);
add("issues none", "listIssues", { limit: 0 }, [workTypes(), wiql(null)]);
for (const cursor of ["x", "2026-07-01T00:00:00Z", "2026-07-01T00:00:00Z|0", "2026-07-01T00:00:00|7", "2026-07-01T00:00:00.12Z|7", "2026-07-01T00:00:00.Z|7"])
  add(`issues cursor ${cursor}`, "listIssues", { cursor }, [workTypes(), wiql([])]);
add("issues unreadable query", "listIssues", {}, [workTypes(), wiql(["a"])]);
add("issues unreadable rows", "listIssues", {}, [workTypes(), wiql([7]), batch("nope")]);
add("issues failing", "listIssues", {}, [workTypes(), refuse("--resource wiql", SIGNED_OUT)]);
const list = { op: "listIssues", args: { limit: 2 } };
const again = { op: "listIssues", args: { limit: 2, refresh: true } };
const released = { value: [{ name: "Bug", states: [{ name: "Released", category: "Completed" }] }] };
add("issues remember the workflow", "seq", { steps: [list, list, again, again, list] }, [workTypes(), workTypes(released), refuse("workitemtypes", "x"), wiql([], { repeat: true })]);

add("comments", "getComments", { key: "7", cursor: "abc" }, [invoke("comments", talk)]);
add("comments at cursor", "getComments", { key: "7", cursor: "@/etc/hostname" });
add("comments unreadable", "getComments", { key: "7", cursor: "abc" }, [invoke("comments", { comments: 3 })]);
const make = az("boards work-item create", work);
for (const [name, args] of [
  ["plain", { title: "T", body: "B", labels: ["a", "b"], assignees: ["x@y"] }], ["bare", { title: "T", body: "" }], ["at title", { title: "@t", body: "B" }],
  ["at body", { title: "T", body: "@b" }], ["both at", { title: "@t", body: "@b", labels: ["l"] }], ["two assignees", { title: "T", body: "", assignees: ["a", "b"] }], ["at label", { title: "T", body: "", labels: ["@l"] }],
]) add(`create ${name}`, "create", { labels: [], assignees: [], ...args }, [workTypes(), make, az("boards work-item update", "{}")]);
const fresh = { title: "T", body: "", labels: [], assignees: [] };
add("create picks a type", "create", fresh, [workTypes({ value: [{ name: "Custom" }, { name: "Issue", isDisabled: true }, { name: "Task" }] }), make]);
add("create first type", "create", fresh, [workTypes({ value: [{ name: "Odd", isDisabled: true }, { name: "Custom" }] }), make]);
add("create no type", "create", fresh, [workTypes({ value: [] })]);
add("create incomplete", "create", fresh, [workTypes(), az("boards work-item create", { id: 7 })]);
add("create unreadable", "create", fresh, [workTypes(), az("boards work-item create", "")]);
add("issue comment", "issues.comment", { key: "7", body: 'He said "hi"\n@x é' }, [invoke("comments", "{}")]);
add("issue comment failing", "issues.comment", { key: "7", body: "x" }, [refuse("--resource comments", "x")]);

const change7 = az("boards work-item update", "{}", { repeat: true });
const steps = fields({ "System.Description": undefined, "Microsoft.VSTS.TCM.ReproSteps": "<div/>" });
for (const [name, args, item = work] of [
  ["title", { title: "New" }], ["body", { body: "New" }], ["everything", { title: "T", body: "B", labels: ["a", "b"], assignees: [] }], ["nothing", {}],
  ["repro steps", { body: "Close it.", labels: ["ui"] }, steps], ["both at", { title: "@t", body: "@b", labels: ["ui"] }], ["both at repro", { title: "@t", body: "@b", labels: ["ui"] }, steps],
  ["other project", { title: "x", scope: "acme/Other" }], ["two assignees", { assignees: ["a", "b"] }], ["at label", { labels: ["@/etc/hostname"] }],
]) add(`issue update ${name}`, "update", { key: "7", ...args }, [showItem(item), change7]);
for (const state of ["Shipped", "Active", "Closed", "Funded"]) add(`state ${state}`, "setState", { key: "7", state }, [showItem(), workTypes(), change7]);
add("state elsewhere", "setState", { key: "7", state: "Active", scope: "acme/Other" }, [showItem()]);
for (const content of ["thumbs-up", "thumbs-down", "heart", "hooray", "laugh", "confused", "rocket", "eyes"])
  add(`reaction ${content}`, "issues.setReaction", { key: "7", subjectId: "3", content, reacted: content !== "heart" }, [invoke("commentsReactions", "{}")]);
add("reaction on the item", "issues.setReaction", { key: "7", content: "heart", reacted: true });
add("reaction bad comment", "issues.setReaction", { key: "7", subjectId: "x", content: "heart", reacted: true });

const member = (uniqueName, more = {}) => ({ identity: { displayName: "Octo Cat", uniqueName, imageUrl: "https://i", isContainer: null, inactive: null, ...more } });
const team = (name, stdout) => ({ when: { match: `--team ${name}` }, stdout });
add("candidates", "listCandidates", {}, [
  invoke("tags", { value: [{ name: "bug" }, { name: "ui" }] }), az("devops team list --", [{ id: "t1" }, { id: "t2" }]),
  team("t1", [member("octo@acme.test"), member("group", { isContainer: true }), member(" ")]), team("t2", [member("OCTO@acme.test"), member("b@x", { displayName: " ", imageUrl: null })]),
], { unordered: true });
add("candidates without teams", "listCandidates", {}, [invoke("tags", { value: [] }), az("devops team list --", [])], { unordered: true });
add("candidates bad scope", "listCandidates", { scope: "a/b/c" });

process.stdout.write(`${JSON.stringify(cases, null, 1)}\n`);
