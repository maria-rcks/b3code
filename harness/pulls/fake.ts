// A fake github.com for reading pull requests: two repositories on one host, one the viewer may write to
// and one they may only read, with files, commits, conversations and checks that never change by themselves.
// `push` moves a head and `limited` answers like an exhausted quota. It remembers every request.
// Writes that succeed are harness/github-writes' part.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

export interface Seen {
  method: string;
  path: string;
  operation?: string;
  sent: unknown;
}

const user = (login: string) => ({ __typename: "User", id: `U_${login}`, login, name: login.toUpperCase(), avatarUrl: `https://avatars.test/${login}` });
const last = { hasNextPage: false, endCursor: null, hasPreviousPage: false, startCursor: null };
const page = (nodes: unknown[], pageInfo: object = last) => ({ pageInfo, nodes, totalCount: nodes.length });
const sha = (seed: string) => createHash("sha1").update(seed).digest("hex");
const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`;

const SETTINGS = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, autoMergeAllowed: true };

interface Pull {
  repository: string;
  number: number;
  author: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  updated: number;
  labels: string[];
  revision: number;
  draft?: boolean;
  checks?: Array<[name: string, conclusion: string]>;
}

const FILES = [
  { path: "src/a.ts", status: "modified", additions: 2, deletions: 1, patch: "@@ -1,2 +1,3 @@\n kept\n-old\n+new\n+more" },
  { path: "src/a.test.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+test" },
  { path: "docs/to.md", status: "renamed", previous_filename: "docs/from.md", additions: 0, deletions: 0 },
  { path: "pnpm-lock.yaml", status: "modified", additions: 900, deletions: 800 },
];

const makeWorld = () => {
  const pulls: Pull[] = [
    { repository: "acme/web", number: 1, author: "ana", state: "OPEN", updated: 20, labels: ["bug", "area: web"], revision: 1, checks: [["build", "SUCCESS"], ["lint", "FAILURE"], ["e2e", "CANCELLED"]] },
    { repository: "acme/web", number: 2, author: "me", state: "MERGED", updated: 10, labels: [], revision: 1 },
    { repository: "acme/web", number: 3, author: "me", state: "OPEN", updated: 20, labels: ["docs"], revision: 1, draft: true },
    { repository: "acme/api", number: 1, author: "bo", state: "OPEN", updated: 15, labels: [], revision: 1 },
    { repository: "acme/other", number: 4, author: "bo", state: "CLOSED", updated: 5, labels: [], revision: 1 },
  ];
  const head = (p: Pull) => sha(`${p.repository}#${p.number}r${p.revision}`);
  const permission = (repository: string) => (repository === "acme/api" ? "READ" : "WRITE");
  const node = (p: Pull) => ({
    __typename: "PullRequest",
    id: `PR_${p.repository}_${p.number}`,
    number: p.number,
    title: `Change ${p.number} of ${p.repository}`,
    body: `Body at revision ${p.revision}`,
    url: `https://github.com/${p.repository}/pull/${p.number}`,
    state: p.state,
    isDraft: p.draft ?? false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: p.number === 1 ? "REVIEW_REQUIRED" : null,
    additions: 903,
    deletions: 801,
    changedFiles: FILES.length,
    createdAt: day(1),
    updatedAt: day(p.updated),
    mergedAt: p.state === "MERGED" ? day(p.updated) : null,
    closedAt: p.state === "OPEN" ? null : day(p.updated),
    mergeCommit: p.state === "MERGED" ? { oid: sha(`merge ${p.number}`) } : null,
    mergedBy: p.state === "MERGED" ? user("me") : null,
    headRefName: `topic-${p.number}`,
    baseRefName: "main",
    headRefOid: head(p),
    isCrossRepository: false,
    maintainerCanModify: false,
    headRepositoryOwner: { __typename: "User", login: "acme" },
    headRepository: { id: "R_1", name: p.repository.split("/")[1], nameWithOwner: p.repository, viewerPermission: permission(p.repository) },
    headRef: { id: `REF_${p.number}` },
    repository: { nameWithOwner: p.repository },
    author: user(p.author),
    autoMergeRequest: null,
    mergeQueueRemovals: { nodes: [], filteredCount: 0 },
    viewerCanUpdate: permission(p.repository) !== "READ",
    viewerDidAuthor: p.author === "me",
    viewerCanUpdateBranch: permission(p.repository) !== "READ",
    baseRef: { compare: { behindBy: 3 } },
    reviewRequests: { nodes: p.author === "me" ? [] : [{ requestedReviewer: user("me") }, { requestedReviewer: { __typename: "Team", slug: "core", combinedSlug: "acme/core", teamName: "Core", teamAvatarUrl: null } }] },
    latestReviews: { nodes: [] },
    labels: page(p.labels.map((name) => ({ name, color: "d73a4a", description: null }))),
    commits: {
      nodes: [{ commit: { statusCheckRollup: p.checks === undefined ? null : {
        state: "FAILURE",
        contexts: page(p.checks.map(([name, conclusion], i) => ({
          __typename: "CheckRun", name, status: "COMPLETED", conclusion, startedAt: day(2), completedAt: day(3), detailsUrl: `https://github.com/${p.repository}/actions/runs/10/job/${i}`,
          checkSuite: { workflowRun: { event: "pull_request", runNumber: 5, workflow: { id: "W1", name: "CI" } } },
        }))),
      } } }],
    },
    stack: null,
    stackEntry: null,
  });
  // The fragment for remarks in a thread asks for no name.
  const said = (id: string, n: number, author = "bo") => ({ id, author: { ...user(author), name: undefined }, body: `Said ${id}`, createdAt: day(n), lastEditedAt: null, url: `https://github.com/t/${id}`, isMinimized: false, pullRequestReview: { url: "https://github.com/r" }, reactionGroups: null });
  const commits = (p: Pull) => [sha(`${p.repository}#${p.number}c1`), head(p)];
  const conversation = (p: Pull) => ({
    author: user(p.author),
    commits: { nodes: commits(p).map((oid, i) => ({ commit: { id: `C_${oid}`, oid, messageHeadline: `Commit ${i + 1}`, committedDate: day(2 + i), parents: { totalCount: 1 }, authors: { nodes: [{ name: "Ana", email: "ana@x.test", user: { login: "ana" } }] } } })) },
    comments: page([{ id: "IC_1", body: "First remark", createdAt: day(4), lastEditedAt: null, url: "https://github.com/c/1", isMinimized: false, author: user("bo") }]),
    reviews: page([{ id: "PRR_1", body: "Please fix", state: "CHANGES_REQUESTED", submittedAt: day(5), lastEditedAt: null, url: "https://github.com/r/1", isMinimized: false, author: user("bo") }]),
  });
  const threads = (p: Pull) => ({
    reviewThreads: page([
      { id: "T_1", isResolved: false, isOutdated: false, path: "src/a.ts", line: 2, diffSide: "RIGHT", comments: page([said("RC_1", 5), said("RC_2", 6, "me")], { ...last, hasNextPage: true, endCursor: "n1" }) },
      { id: "T_2", isResolved: true, isOutdated: false, path: "src/a.ts", line: 1, diffSide: "LEFT", comments: page([said("RC_3", 5)]) },
    ]),
    viewerCanUpdate: permission(p.repository) !== "READ", viewerDidAuthor: p.author === "me", author: user(p.author), reactionGroups: [],
    comments: { nodes: [{ id: "IC_1", lastEditedAt: null, author: user("bo"), reactionGroups: [{ content: "HEART", viewerHasReacted: true, reactors: { totalCount: 1, nodes: [user("me")] } }] }] },
    reviews: { nodes: [] }, reviewRequests: { nodes: [{ requestedReviewer: user("me") }] }, latestReviews: { nodes: [{ state: "CHANGES_REQUESTED", isMinimized: false, author: user("bo") }] },
  });

  const graphql = (operation: string, v: any): any => {
    const repository = `${v.owner}/${v.name}`;
    const p = pulls.find((x) => x.repository === repository && x.number === v.number);
    const own = (more: object) => ({ repository: { ...SETTINGS, viewerPermission: permission(repository), ...more } });
    switch (operation) {
      case "RoutingIdentityViewer":
        return { viewer: { login: "me", databaseId: 7 } };
      case "PullRequestSearch": {
        const q = String(v.q);
        const found = pulls.filter((x) => q.includes(`repo:${x.repository}`) && (!q.includes("is:open") || x.state === "OPEN") && (!q.includes("is:merged") || x.state === "MERGED") && (!q.includes("author:") || q.includes(`author:${x.author}`) || q.includes(`author:"${x.author}"`)));
        return { search: page(found.sort((a, b) => b.updated - a.updated || a.number - b.number).map(node)) };
      }
      case "PullRequestList":
        return own({ pullRequests: page(pulls.filter((x) => x.repository === repository && (!v.states || v.states.includes(x.state))).map(node)) });
      case "PullRequestCore":
      case "PullRequestSummary":
      case "PullRequestStats":
      case "PullRequestPreview":
      case "PullRequestStackMembership":
      case "PullRequestCheckContexts":
      case "PullRequestBranchAccess":
      case "PullRequestByNumber":
      case "ViewerPermissions":
        return { viewer: { login: "me" }, ...own({ pullRequest: p ? node(p) : null }) };
      case "PullRequestHeads":
        return own({ pullRequests: page(pulls.filter((x) => x.repository === repository && `topic-${x.number}` === v.head).map(node)) });
      case "PullRequestActivity":
        return own({ pullRequest: p ? conversation(p) : null });
      case "PullRequestCommitStats":
        return { nodes: v.ids.map((id: string, i: number) => ({ __typename: "Commit", oid: id.replace("C_", ""), additions: i + 1, deletions: i, changedFilesIfAvailable: 1 })) };
      case "ReviewThreads":
        return { viewer: { login: "me" }, ...own({ pullRequest: p ? threads(p) : null }) };
      case "ReviewThreadComments":
        return { viewer: { login: "me" }, ...own({ pullRequest: p ? { id: node(p).id } : null }), node: v.threadId === "T_1" ? { __typename: "PullRequestReviewThread", pullRequest: { id: "PR_acme/web_1" }, comments: page([said("RC_4", 7)]) } : null };
      case "PullRequestFileStats":
      case "PullRequestFilesViewed":
        return own({ pullRequest: p ? { files: page(FILES.map((f, i) => ({ path: f.path, additions: f.additions, deletions: f.deletions, viewerViewedState: ["VIEWED", "DISMISSED", "UNVIEWED", "UNVIEWED"][i] }))) } : null });
      case "ActorAvatars":
        return { nodes: v.ids.map((id: string) => user(id.replace("U_", ""))) };
      default:
        return undefined;
    }
  };

  const rest = (url: URL): [number, unknown] => {
    if (url.pathname === "/user") return [200, { login: "me", id: 7, name: "Me", avatar_url: "", type: "User" }];
    const at = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(url.pathname);
    if (!at) return [404, { message: "Not Found" }];
    const [, repository, what] = at as unknown as [string, string, string];
    if (what === "stacks") return [200, []];
    if (what === "actions/runs") return [200, { total_count: 0, workflow_runs: [] }];
    const list = () => (Number(url.searchParams.get("page") ?? "1") > 1 ? [] : FILES.map(({ path: filename, ...f }) => ({ filename, ...f })));
    const one = /^pulls\/(\d+)(\/files)?$/.exec(what);
    const p = one && pulls.find((x) => x.repository === repository && x.number === Number(one[1]));
    if (p) {
      if (one![2]) return [200, list()];
      return [200, { number: p.number, base: { sha: sha("base"), ref: "main" }, head: { sha: head(p), ref: `topic-${p.number}` } }];
    }
    const commit = /^commits\/([0-9a-f]+)$/.exec(what);
    if (commit) return [200, { sha: commit[1], parents: [{ sha: sha("base") }], files: list().slice(0, 1) }];
    if (what.startsWith("compare/")) return [200, { merge_base_commit: { sha: sha("merge base") } }];
    const contents = /^contents\/(.+)$/.exec(what);
    if (contents) return [200, `${decodeURIComponent(contents[1]!)} at ${url.searchParams.get("ref")}\n`];
    return [404, { message: "Not Found" }];
  };
  /** The whole diff of pull request 1; GitHub refuses the others as too large. */
  const patch = (p: Pull) => FILES.slice(0, 2).map((f) => `diff --git a/${f.path} b/${f.path}\nindex 1111111..${head(p).slice(0, 7)} 100644\n--- a/${f.path}\n+++ b/${f.path}\n${f.patch}\n`).join("");
  return {
    graphql,
    rest,
    diff: (url: URL): [number, unknown] | undefined => {
      const one = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(url.pathname);
      const p = one && pulls.find((x) => x.repository === one[1] && x.number === Number(one[2]));
      if (!p) return undefined;
      return p.number === 1 ? [200, patch(p)] : [406, { message: "Sorry, the diff exceeded the maximum number of files (300)." }];
    },
    /** A push to acme/web#1. */
    push() {
      pulls[0]!.revision += 1;
      pulls[0]!.updated += 1;
    },
  };
};

export const startFake = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-github-reads-"));
  const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
  const names = ["github.com", "api.github.com"];
  // A CA and a certificate it signed: Blood's TLS refuses a certificate that is its own CA (docs/GAPS.md, forge).
  const ca = path.join(dir, "ca.pem");
  const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  ssl("req", "-x509", ...ec, "-keyout", "ca.key", "-out", ca, "-days", "2", "-subj", "/CN=fake ca", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  fs.writeFileSync(path.join(dir, "leaf.ext"), `subjectAltName=${names.map((n) => `DNS:${n}`).join(",")}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n`);
  ssl("req", ...ec, "-keyout", key, "-out", "leaf.csr", "-subj", "/CN=github.com");
  ssl("x509", "-req", "-in", "leaf.csr", "-CA", ca, "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "leaf.ext", "-out", cert);
  const world = makeWorld();
  const seen: Seen[] = [];
  const state = { limited: false };
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "https://api.github.com");
      const answer = (status: number, body: unknown, more: Record<string, string> = {}) => {
        const text = typeof body === "string" ? body : JSON.stringify(body);
        response.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4900", "x-ratelimit-reset": "4000000000", "x-ratelimit-resource": url.pathname === "/graphql" ? "graphql" : "core", ...more });
        response.end(text);
      };
      // The provider CLIs' own traffic.
      if (/\.git\//.test(url.pathname)) return answer(404, { message: "Not Found" });
      if (url.pathname !== "/graphql") {
        seen.push({ method: request.method!, path: url.pathname + url.search, sent: request.headers.accept ?? null });
        if (state.limited) return answer(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" });
        const diff = (request.headers.accept ?? "").includes("diff") ? world.diff(url) : undefined;
        return answer(...(diff ?? world.rest(url)));
      }
      const sent = JSON.parse(Buffer.concat(chunks).toString());
      const variables = sent.variables ?? {};
      seen.push({ method: "POST", path: url.pathname, operation: sent.operationName ?? "anonymous", sent: variables });
      if (state.limited) return answer(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" });
      const prefixes = [...new Set(Object.keys(variables).map((k) => /^(_\d+_)?/.exec(k)?.[1] ?? ""))];
      if (prefixes.length === 0) prefixes.push("");
      const data: Record<string, unknown> = {};
      for (const prefix of prefixes) {
        const own = Object.fromEntries(Object.entries(variables).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
        const one = world.graphql(sent.operationName, own);
        if (one === undefined) return answer(200, { data: null, errors: [{ message: `the fake has no ${sent.operationName}` }] });
        for (const [k, v] of Object.entries(one)) data[prefix + k] = v;
      }
      answer(200, { data });
    });
  });
  const listen = (s: net.Server) => new Promise<number>((resolve) => s.listen(0, "127.0.0.1", () => resolve((s.address() as net.AddressInfo).port)));
  const port = await listen(server);
  const sockets = new Set<net.Socket>();
  const proxy = http.createServer((_, response) => response.writeHead(405).end());
  proxy.on("connect", (request, client: net.Socket) => {
    client.on("error", () => client.destroy());
    if (!names.some((n) => request.url === `${n}:443`)) return client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = net.connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    for (const s of [client, upstream]) sockets.add(s);
  });
  const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
  return {
    seen,
    state,
    push: world.push,
    env: {
      GH_TOKEN: "ghp_fake", GITHUB_TOKEN: "", GH_HOST: "", GH_ENTERPRISE_TOKEN: "", GITHUB_ENTERPRISE_TOKEN: "", GH_CONFIG_DIR: path.join(dir, "gh"), NODE_EXTRA_CA_CERTS: ca, GIT_SSL_CAINFO: ca, GIT_TERMINAL_PROMPT: "0",
      NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl, NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1",
    },
    stop() {
      for (const s of sockets) s.destroy();
      proxy.close();
      server.close();
      server.closeAllConnections();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};
export type Fake = Awaited<ReturnType<typeof startFake>>;
export { sha };
