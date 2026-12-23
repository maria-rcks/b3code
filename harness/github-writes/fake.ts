// A fake GitHub that takes writes: github.com and an Enterprise Server (bench.test) over HTTPS on
// loopback, behind a proxy that tunnels only those names. It keeps what is written, so reads after a
// write show it, and remembers every request. The checkout's own fake (scripts/metrics/core/forge.ts)
// answers reads only.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

export interface Seen {
  host: string;
  method: string;
  path: string;
  operation?: string;
  /** GraphQL variables, or the REST body. */
  sent: unknown;
  authorized: boolean;
}

const AT = "2026-01-02T00:00:00Z";
const user = (login: string) => ({ __typename: "User", id: `U_${login}`, login, name: login.toUpperCase(), avatarUrl: `https://avatars.test/${login}` });
const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null, hasPreviousPage: false, startCursor: null }, nodes });
const oid = (n: number) => String(n).repeat(40).slice(0, 40);

const STATUSES = [
  { id: "IS_1", name: "Backlog", category: { key: "backlog", state: "OPEN", stateReason: null } },
  { id: "IS_2", name: "Doing", category: { key: "started", state: "OPEN", stateReason: null } },
  { id: "IS_3", name: "Shipped", category: { key: "completed", state: "CLOSED", stateReason: "COMPLETED" } },
  { id: "IS_4", name: "Twin", category: { key: "duplicate", state: "CLOSED", stateReason: "DUPLICATE" } },
];

const FORM = `name: Bug report
description: Report broken behavior.
title: "[Bug]: "
labels: [bug, needs-triage]
assignees: "ana, bo"
body:
  - type: markdown
    attributes: { value: Search first. }
  - type: dropdown
    attributes: { label: Area, options: [Web, Server], default: 1 }
    validations: { required: true }
  - type: checkboxes
    attributes:
      label: Terms
      options: [{ label: I agree, required: true }, plain]
`;

/** Keeps what the document selects, as GitHub does: a server must not lean on fields it never asked for. */
const select = (query: string, data: any, variables: any): any => {
  const tokens = query.match(/"(?:[^"\\]|\\.)*"|\.\.\.|[A-Za-z_]\w*|[{}()[\]:$!@=|]|-?\d+/g)!;
  let i = 0;
  const skipArguments = () => {
    if (tokens[i] !== "(") return;
    for (let depth = 0; ; i++) {
      if (tokens[i] === "(") depth++;
      if (tokens[i] === ")" && --depth === 0) break;
    }
    i++;
  };
  /** Whether `@include` and `@skip` keep what follows. */
  const directives = () => {
    let keep = true;
    while (tokens[i] === "@") {
      const [, name, , , , dollar, variable] = tokens.slice(i, i + 7);
      const on = dollar === "$" ? variables[variable!] === true : dollar === "true";
      if ((name === "include" && !on) || (name === "skip" && on)) keep = false;
      i++;
      i++;
      skipArguments();
    }
    return keep;
  };
  type Field = { key: string; name: string; on?: string; spread?: string; keep: boolean; fields?: Field[] };
  const set = (): Field[] => {
    const out: Field[] = [];
    for (i++; tokens[i] !== "}"; ) {
      if (tokens[i] === "...") {
        i++;
        if (tokens[i] === "on") out.push({ key: "", name: "", on: tokens[i + 1]!, keep: ((i += 2), directives()), fields: set() });
        else out.push({ key: "", name: "", spread: tokens[i++]!, keep: directives() });
        continue;
      }
      let key = tokens[i++]!;
      let name = key;
      if (tokens[i] === ":") {
        name = tokens[i + 1]!;
        i += 2;
      }
      skipArguments();
      const keep = directives();
      out.push({ key, name, keep, ...(tokens[i] === "{" ? { fields: set() } : {}) });
    }
    i++;
    return out;
  };
  const fragments = new Map<string, Field[]>();
  let root: Field[] = [];
  while (i < tokens.length) {
    if (tokens[i] === "fragment") {
      const name = tokens[i + 1]!;
      i += 4;
      fragments.set(name, set());
    } else {
      while (tokens[i] !== "{") tokens[i] === "(" ? skipArguments() : i++;
      root = set();
    }
  }
  const pick = (value: any, fields: Field[] | undefined): any => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map((v) => pick(v, fields));
    if (!fields) return value;
    const out: any = {};
    for (const f of fields) {
      if (!f.keep) continue;
      if (f.spread) Object.assign(out, pick(value, fragments.get(f.spread)));
      else if (f.on) (value.__typename === undefined || value.__typename === f.on || !/^[A-Z]/.test(value.__typename)) && Object.assign(out, pick(value, f.fields));
      else out[f.key] = pick(f.key in value ? value[f.key] : value[f.name], f.fields);
    }
    return out;
  };
  return pick(data, root);
};

/** One host's repository. Every owner and name on the host means it. */
const repository = (host: string) => {
  const dotcom = host === "github.com";
  const name = dotcom ? "acme/web" : "bench/project";
  const reactions = new Map<string, Set<string>>();
  const groups = (id: string) =>
    ["THUMBS_UP", "HEART"].map((content) => {
      const on = reactions.get(id)?.has(content) ?? false;
      return { content, viewerHasReacted: on, reactors: { totalCount: on ? 1 : 0, nodes: on ? [user("me")] : [] } };
    });
  const issues = new Map<number, any>();
  const addIssue = (number: number, title: string, body: string, labels: string[], assignees: string[]) =>
    issues.set(number, { number, title, body, labels, assignees, state: "OPEN", stateReason: null, status: "IS_1", comments: [] as any[] });
  addIssue(1, "Composer loses focus", "Typing drops focus.", ["bug"], ["ana"]);
  issues.get(1).comments.push({ id: "IC_1", body: "Repro attached.", author: "bo" });
  addIssue(2, "Older report", "Second.", [], []);

  const issueNode = (issue: any) => ({
    __typename: "Issue",
    id: `I_${issue.number}`,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    url: `https://${host}/${name}/issues/${issue.number}`,
    author: user("ana"),
    state: issue.state,
    stateReason: issue.stateReason,
    createdAt: AT,
    updatedAt: `2026-01-0${2 + issue.number}T00:00:00Z`,
    closedAt: issue.state === "CLOSED" ? AT : null,
    assignees: page(issue.assignees.map(user)),
    labels: page(issue.labels.map((l: string) => ({ name: l, color: "d73a4a" }))),
    comments: {
      ...page(issue.comments.map((c: any) => ({ __typename: "IssueComment", id: c.id, author: user(c.author), body: c.body, createdAt: AT, url: `https://${host}/${name}/issues/${issue.number}#${c.id}`, reactionGroups: groups(c.id) }))),
      totalCount: issue.comments.length,
    },
    reactionGroups: groups(`I_${issue.number}`),
    viewerCanUpdate: true,
    viewerCanClose: true,
    viewerCanReopen: true,
    viewerCanSetStatus: true,
    status: STATUSES.find((s) => s.id === issue.status),
    closedByPullRequestsReferences: page(issue.number === 1 ? [{ number: 1, title: "Change 1", url: `https://${host}/${name}/pull/1`, state: "OPEN", isDraft: false, repository: { nameWithOwner: name } }] : []),
    timelineItems: { nodes: [{ __typename: "LabeledEvent", id: "LE_1", createdAt: AT, actor: user("bo"), label: { name: "bug" } }] },
  });

  const pulls = new Map<number, any>();
  const addPull = (number: number, more: object = {}) =>
    pulls.set(number, { number, title: `Change ${number}`, body: `Body ${number}`, head: `topic-${number}`, state: "OPEN", draft: false, auto: null, labels: ["bug"], reviewers: [], queue: false, merge: "CLEAN", behind: 2, canModify: true, ...more });
  addPull(1);
  addPull(2, { state: "MERGED" });
  addPull(3, { queue: true });
  addPull(4, { merge: "BLOCKED" });
  addPull(5);
  addPull(6);
  addPull(7);
  const branches = new Map<string, string>([["topic-2", oid(2)], ["main", oid(9)]]);
  const approved = new Set<number>();
  const viewed = new Map<string, boolean>();

  const pullNode = (pr: any) => ({
    __typename: "PullRequest",
    id: `PR_${pr.number}`,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    url: `https://${host}/${name}/pull/${pr.number}`,
    state: pr.state,
    isDraft: pr.draft,
    mergeable: "MERGEABLE",
    mergeStateStatus: pr.merge,
    reviewDecision: null,
    additions: 3,
    deletions: 1,
    changedFiles: 2,
    createdAt: AT,
    updatedAt: AT,
    mergedAt: pr.state === "MERGED" ? AT : null,
    closedAt: pr.state === "OPEN" ? null : AT,
    mergeCommit: null,
    mergedBy: null,
    headRefName: pr.head,
    baseRefName: "main",
    headRefOid: oid(pr.number),
    isCrossRepository: false,
    maintainerCanModify: pr.canModify,
    headRepositoryOwner: { __typename: "User", login: name.split("/")[0] },
    headRepository: { id: "R_1", name: name.split("/")[1], nameWithOwner: name, viewerPermission: "ADMIN" },
    headRef: { id: `REF_${pr.number}` },
    repository: { nameWithOwner: name },
    author: user("me"),
    autoMergeRequest: pr.auto === null ? null : { mergeMethod: pr.auto },
    mergeQueueRemovals: { nodes: [] },
    isMergeQueueEnabled: pr.queue,
    viewerMergeBodyText: "Change text\n\nCo-authored-by: Claude <noreply@anthropic.com>",
    viewerCanUpdate: true,
    viewerDidAuthor: true,
    viewerCanUpdateBranch: true,
    baseRef: { compare: { behindBy: pr.behind } },
    reviewRequests: { nodes: pr.reviewers.map((r: string) => ({ requestedReviewer: user(r) })) },
    latestReviews: { nodes: [] },
    labels: page(pr.labels.map((l: string) => ({ name: l, color: "d73a4a", description: null }))),
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { ...page([]), totalCount: 0 } } } }] },
    reactionGroups: groups(`PR_${pr.number}`),
    ...(dotcom && (pr.number === 5 || pr.number === 6)
      ? { stack: { number: 3, size: 2, baseRefName: "main" }, stackEntry: { position: pr.number - 4 } }
      : { stack: null, stackEntry: null }),
  });

  const node = (id: string) => {
    if (id === "IC_1") return { __typename: "IssueComment", id, issue: { id: "I_1" }, pullRequest: null };
    if (id === "IC_pr") return { __typename: "IssueComment", id, issue: { id: "I_none" }, pullRequest: { id: "PR_1" } };
    if (id === "RC_pr") return { __typename: "PullRequestReviewComment", id, reviewCommentPullRequest: { id: "PR_1" } };
    if (id === "T_1") return { __typename: "PullRequestReviewThread", id, threadPullRequest: { id: "PR_1" } };
    if (id === "T_other") return { __typename: "PullRequestReviewThread", id, threadPullRequest: { id: "PR_9" } };
    return null;
  };
  const byId = (id: string) => pulls.get(Number(id.replace("PR_", "")));
  const settings = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "ADMIN" };
  const people = page(["ana", "bo", "me"].map(user));
  const labels = page(["bug", "docs"].map((l) => ({ name: l, color: "0e8a16", description: `${l} work` })));

  /** `data`, `undefined` for what this fake does not know, or an error answer. */
  const graphql = (operation: string, v: any): any => {
    const pull = (key: string, change: (pr: any) => void, id = v.pullRequestId ?? v.input?.pullRequestId) => {
      const pr = byId(id);
      change(pr);
      return { [key]: { pullRequest: pullNode(pr) } };
    };
    const issue = issues.get(v.number);
    const pr = pulls.get(v.number);
    const own = (more: object) => ({ repository: { ...settings, planningStatuses: dotcom ? { nodes: STATUSES } : null, ...more } });
    switch (operation) {
      case "IssueViewer":
      case "RoutingIdentityViewer":
        return { viewer: { login: "me", databaseId: 7 } };
      case "IssueSearch":
      case "IssueSearchWithStatus":
        return { search: page([...issues.values()].filter((i) => !v.q.includes("is:open") || i.state === "OPEN").map(issueNode)) };
      case "IssueDetail":
      case "IssueDetailWithStatus":
      case "IssueLinkMetadata":
      case "IssueNodeId":
      case "IssueStatuses":
      case "IssueComments":
        return { viewer: { login: "me" }, ...own({ issue: issue ? issueNode(issue) : null }) };
      case "IssueCommentScope":
        return { ...own({ issue: issue ? issueNode(issue) : null }), node: node(v.commentId) };
      case "SetIssueStatus": {
        const target = issues.get(Number(v.issueId.replace("I_", "")));
        const status = STATUSES.find((s) => s.id === v.statusId)!;
        Object.assign(target, { status: status.id, state: status.category.state, stateReason: status.category.stateReason });
        return { setIssueStatus: { clientMutationId: null } };
      }
      case "IssueCandidates":
        return own({ labels, assignableUsers: people });
      case "IssueTemplates":
        return own({
          issueTemplates: [{ filename: "feature.md", name: "Feature", about: "An idea", title: null, body: "Why?", assignees: { nodes: [] }, labels: { nodes: [{ name: "idea" }] } }],
          templateDirectory: { __typename: "Tree", entries: [
            { name: "bug.yml", object: { __typename: "Blob", isTruncated: false, text: FORM } },
            { name: "config.yml", object: { __typename: "Blob", isTruncated: false, text: "blank_issues_enabled: false\n" } },
          ] },
        });
      case "AddReaction":
      case "RemoveReaction": {
        const set = reactions.get(v.subjectId) ?? new Set();
        reactions.set(v.subjectId, set);
        if (operation === "AddReaction") set.add(v.content);
        else set.delete(v.content);
        return { [operation === "AddReaction" ? "addReaction" : "removeReaction"]: { reaction: { content: v.content } } };
      }
      case "PullRequestNodeId":
      case "PullRequestActionState":
      case "PullRequestMergeMessage":
      case "PullRequestBranchToDelete":
      case "PullRequestCore":
      case "PullRequestSummary":
      case "PullRequestStackMembership":
      case "PullRequestBranchAccess":
      case "PullRequestByNumber":
      case "PullRequestPreview":
      case "PullRequestStats":
      case "PullRequestWatchFingerprint":
      case "PullRequestCheckContexts":
      case "ViewerPermissions":
        return { viewer: { login: "me" }, ...own({ pullRequest: pr ? pullNode(pr) : null }) };
      case "PullRequestSubject":
        return { ...own({ pullRequest: pr ? pullNode(pr) : null }), node: node(v.subjectId) };
      case "PullRequestHeads":
      case "PullRequestsByHead":
        return own({ pullRequests: page([...pulls.values()].filter((p) => p.head === v.head && (!v.states || v.states.includes(p.state))).map(pullNode)) });
      case "PullRequestSourceBranch": {
        const branch = v.ref.replace("refs/heads/", "");
        return { node: { __typename: "Repository", defaultBranchRef: { name: "main" }, ref: branches.has(branch) ? { target: { __typename: "Commit", oid: branches.get(branch) } } : null } };
      }
      case "DeletePullRequestBranch":
        for (const update of v.input.refUpdates) branches.delete(update.name.replace("refs/heads/", ""));
        return { updateRefs: { clientMutationId: null } };
      case "MergePullRequest":
        return pull("mergePullRequest", (p) => (p.state = "MERGED"));
      case "EnablePullRequestAutoMerge":
        return pull("enablePullRequestAutoMerge", (p) => (p.auto = v.input.mergeMethod));
      case "DisablePullRequestAutoMerge":
      case "DisableStackAutoMerge":
        return pull("disablePullRequestAutoMerge", (p) => (p.auto = null));
      case "UpdatePullRequestBranch":
        return pull("updatePullRequestBranch", (p) => (p.behind = 0));
      case "MarkPullRequestReadyForReview":
        return pull("markPullRequestReadyForReview", (p) => (p.draft = false));
      case "ConvertPullRequestToDraft":
        return pull("convertPullRequestToDraft", (p) => (p.draft = true));
      case "ClosePullRequest":
        return pull("closePullRequest", (p) => (p.state = "CLOSED"));
      case "ReopenPullRequest":
        return pull("reopenPullRequest", (p) => (p.state = "OPEN"));
      case "RevertPullRequest":
        return { revertPullRequest: { revertPullRequest: { id: "PR_99" } } };
      case "UpdatePullRequest":
        return pull("updatePullRequest", (p) => Object.assign(p, v.title === undefined ? {} : { title: v.title }, v.body === undefined ? {} : { body: v.body }, v.maintainerCanModify === undefined ? {} : { canModify: v.maintainerCanModify }));
      case "AddComment":
        return { addComment: { clientMutationId: null } };
      case "UpdateIssueComment":
        return { updateIssueComment: { issueComment: { id: v.commentId } } };
      case "UpdateReviewComment":
        return { updatePullRequestReviewComment: { pullRequestReviewComment: { id: v.commentId } } };
      case "AddReviewThreadReply":
        return { addPullRequestReviewThreadReply: { comment: { id: "RC_new" } } };
      case "ResolveReviewThread":
        return { resolveReviewThread: { thread: { isResolved: true } } };
      case "UnresolveReviewThread":
        return { unresolveReviewThread: { thread: { isResolved: false } } };
      case "SetFileViewed":
        viewed.set(v.path, v.viewed);
        return { [v.viewed ? "markFileAsViewed" : "unmarkFileAsViewed"]: { clientMutationId: null } };
      case "PullRequestFilesViewed":
        return own({ pullRequest: { files: page(["a.ts", "b.ts"].map((file) => ({ path: file, viewerViewedState: viewed.get(file) ? "VIEWED" : "UNVIEWED" }))) } });
      case "ReviewerCandidates":
        return own({ assignableUsers: people, pullRequest: pr ? pullNode(pr) : null });
      case "LabelCandidates":
        return own({ labels, pullRequest: pr ? pullNode(pr) : null });
      case "RepositoryLabels":
        return own({ labels });
      case "RepositoryAuthors":
        return own({ mentionableUsers: people });
      case "RepositoryReferences": {
        const candidate = (n: any) => ({ __typename: "Issue", number: n.number, title: n.title, issueState: n.state });
        return { search: page([...issues.values()].map(candidate)), ...(v.exact ? { repository: { issueOrPullRequest: { __typename: "PullRequest", number: 1, title: "Change 1", pullRequestState: "OPEN" } } } : {}) };
      }
      default:
        return undefined;
    }
  };

  const restRepository = { id: 1, node_id: "R_1", name: name.split("/")[1], full_name: name, private: false, default_branch: "main", html_url: `https://${host}/${name}`, ssh_url: `git@${host}:${name}.git`, owner: { login: name.split("/")[0], id: 1, type: "User" }, permissions: { admin: true, maintain: true, push: true, triage: true, pull: true } };
  const jobs = [
    { id: 11, run_id: 100, conclusion: "failure" },
    { id: 12, run_id: 100, conclusion: "timed_out" },
    { id: 21, run_id: 200, conclusion: "failure" },
    { id: 22, run_id: 200, conclusion: "success" },
  ];
  const starred = new Set<string>();

  /** `[status, body]`; a string body is sent as text. */
  const rest = (method: string, url: URL, body: any): [number, unknown] => {
    const full = url.pathname.replace(/^\/api\/v3/, "").replace(/^\//, "");
    if (full === "user") return [200, { login: "me", id: 7, name: "Me", avatar_url: "", type: "User" }];
    const star = /^user\/starred\/(.+)$/.exec(full);
    if (star) {
      if (method === "PUT") starred.add(star[1]!);
      return starred.has(star[1]!) ? [204, ""] : [404, { message: "Not Found" }];
    }
    if (method === "POST" && /^(user|orgs\/[^/]+)\/repos$/.test(full)) {
      const owner = full.startsWith("orgs/") ? full.split("/")[1]! : "me";
      return [201, { ...restRepository, full_name: `${owner}/${body.name}`, html_url: `https://${host}/${owner}/${body.name}`, ssh_url: `git@${host}:${owner}/${body.name}.git` }];
    }
    const at = /^repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(full);
    if (!at || at[2] === "missing") return [404, { message: "Not Found" }];
    const rest = at[3] ?? "";
    if (rest === "") return [200, { ...restRepository, full_name: `${at[1]}/${at[2]}` }];
    const part = rest.split("/");
    if (rest === "issues" && method === "POST") {
      const number = issues.size + 20;
      addIssue(number, body.title, body.body, body.labels, body.assignees);
      return [201, { number, html_url: `https://${host}/${name}/issues/${number}` }];
    }
    if (part[0] === "issues" && part[2] === "labels") {
      const pr = pulls.get(Number(part[1]));
      if (method === "POST") pr.labels = [...new Set([...pr.labels, ...body.labels])];
      else pr.labels = pr.labels.filter((l: string) => l !== decodeURIComponent(part[3]!));
      return [200, pr.labels.map((l: string) => ({ name: l }))];
    }
    if (part[0] === "issues" && issues.has(Number(part[1]))) {
      const issue = issues.get(Number(part[1]));
      if (part[2] === "comments") {
        issue.comments.push({ id: `IC_${100 + issue.comments.length}`, body: body.body, author: "me" });
        return [201, { id: 1 }];
      }
      if (method === "PATCH") {
        // Without triage access GitHub drops labels and still answers with success.
        const { labels: wanted, assignees, title, body: text, state, state_reason } = body;
        if (wanted && !wanted.includes("denied")) issue.labels = wanted;
        if (assignees) issue.assignees = assignees;
        if (title !== undefined) issue.title = title;
        if (text !== undefined) issue.body = text;
        if (state) Object.assign(issue, { state: state.toUpperCase(), stateReason: state_reason?.toUpperCase() ?? null, status: state === "open" ? "IS_1" : "IS_4" });
      }
      return [200, { title: issue.title, body: issue.body, labels: issue.labels.map((l: string) => ({ name: l })), assignees: issue.assignees.map((login: string) => ({ login })) }];
    }
    if (part[0] === "pulls" && part[2] === "reviews") return [200, { id: 1 }];
    if (part[0] === "pulls" && part[2] === "requested_reviewers") {
      const pr = pulls.get(Number(part[1]));
      pr.reviewers = method === "POST" ? [...pr.reviewers, ...body.reviewers] : pr.reviewers.filter((r: string) => !body.reviewers.includes(r));
      return [201, {}];
    }
    if (part[0] === "pulls" && part[2] === "merge-async") {
      if (method === "PUT") return [202, { status: "pending", details: { uuid: "u 1" } }];
      for (const n of [5, 6]) pulls.get(n).state = "MERGED";
      return [200, { status: "merged", details: {} }];
    }
    if (rest === "stacks") {
      const number = Number(url.searchParams.get("pull_request"));
      if (!dotcom || (number !== 5 && number !== 6)) return [200, []];
      return [200, [{ id: 33, number: 3, url: "https://api.github.com/stacks/3", html_url: "https://github.com/acme/web/stacks/3", base: { ref: "main" }, pull_requests: [5, 6].map((n) => ({ number: n, title: `Change ${n}`, draft: false, head: { ref: `topic-${n}`, sha: oid(n) }, state: pulls.get(n).state === "OPEN" ? "open" : "closed", merged_at: pulls.get(n).state === "MERGED" ? AT : null })) }]];
    }
    if (rest === "actions/runs") {
      const gated = url.searchParams.get("status") === "action_required" && url.searchParams.get("branch") === "topic-7";
      return [200, { total_count: gated ? 2 : 0, workflow_runs: gated ? [701, 702].filter((id) => !approved.has(id)).map((id) => ({ id, name: `Gate ${id}`, html_url: `https://${host}/${name}/actions/runs/${id}`, status: "completed", conclusion: "action_required", head_branch: "topic-7", pull_requests: [{ number: 7 }] })) : [] }];
    }
    const approve = /^actions\/runs\/(\d+)\/approve$/.exec(rest);
    if (approve) {
      approved.add(Number(approve[1]));
      return [201, {}];
    }
    const job = /^actions\/jobs\/(\d+)(\/logs|\/rerun)?$/.exec(rest);
    if (job) {
      if (job[2] === "/rerun") return job[1] === "21" ? [403, { message: "This job is already running" }] : [201, {}];
      if (job[2] === "/logs") return job[1] === "11" ? [200, "one\ntwo\nthree\nfour\n"] : [404, { message: "Not Found" }];
      const found = jobs.find((j) => j.id === Number(job[1]));
      return found ? [200, found] : [404, { message: "Not Found" }];
    }
    const run = /^actions\/runs\/(\d+)\/(jobs|rerun-failed-jobs)$/.exec(rest);
    if (run) {
      if (run[2] === "rerun-failed-jobs") return [201, {}];
      const own = jobs.filter((j) => j.run_id === Number(run[1]));
      return [200, { total_count: own.length, jobs: own }];
    }
    if (part[0] === "check-runs") return part[2] === "annotations" ? [200, [{ annotation_level: "failure", message: "No minutes left" }]] : [200, { conclusion: "skipped", output: { title: "Billing", summary: null } }];
    return [404, { message: "Not Found" }];
  };
  return { graphql, rest };
};

export const startFake = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-github-writes-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  const names = ["github.com", "api.github.com", "bench.test"];
  // A CA and a certificate signed by it: Blood's TLS refuses a self-signed certificate that is its own CA
  // (docs/GAPS.md, forge).
  const ca = path.join(dir, "ca.pem");
  const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  ssl("req", "-x509", ...ec, "-keyout", "ca.key", "-out", ca, "-days", "2", "-subj", "/CN=fake ca", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  fs.writeFileSync(path.join(dir, "leaf.ext"), `subjectAltName=${names.map((n) => `DNS:${n}`).join(",")}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n`);
  ssl("req", ...ec, "-keyout", key, "-out", "leaf.csr", "-subj", "/CN=github.com");
  ssl("x509", "-req", "-in", "leaf.csr", "-CA", ca, "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "leaf.ext", "-out", cert);
  const hosts: Record<string, ReturnType<typeof repository>> = { "github.com": repository("github.com"), "bench.test": repository("bench.test") };
  const seen: Seen[] = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c) => chunks.push(c));
    request.on("end", () => {
      const host = (request.headers.host ?? "").replace(/^api\./, "");
      const url = new URL(request.url ?? "/", `https://${host}`);
      const text = Buffer.concat(chunks).toString();
      const answer = (status: number, body: unknown, type = "application/json; charset=utf-8") => {
        const out = typeof body === "string" ? body : JSON.stringify(body);
        response.writeHead(status, { "content-type": type, "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4900", "x-ratelimit-reset": "4000000000", "x-ratelimit-resource": url.pathname.endsWith("graphql") ? "graphql" : "core" });
        response.end(status === 204 ? undefined : out);
      };
      const authorized = /^(token|bearer) gh[pu]_fake/i.test(request.headers.authorization ?? "");
      const repo = hosts[host];
      if (!repo) return answer(404, { message: "Not Found" });
      if (url.pathname === "/graphql" || url.pathname === "/api/graphql") {
        const sent = JSON.parse(text);
        const operation = sent.operationName ?? "anonymous";
        seen.push({ host, method: "POST", path: url.pathname, operation, sent: sent.variables ?? {}, authorized });
        // A sliced document asks for the same thing several times under `_0_`, `_1_`, ... names.
        const prefixes = [...new Set(Object.keys(sent.variables ?? {}).map((k) => /^(_\d+_)?/.exec(k)?.[1] ?? ""))];
        if (prefixes.length === 0) prefixes.push("");
        const data: Record<string, unknown> = {};
        for (const prefix of prefixes) {
          const own = Object.fromEntries(Object.entries(sent.variables ?? {}).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
          const one = repo.graphql(operation, own);
          if (one === undefined) return answer(200, { data: null, errors: [{ message: `the fake has no ${operation}` }] });
          for (const [k, v] of Object.entries(one)) data[prefix + k] = v;
        }
        return answer(200, { data: select(sent.query, data, sent.variables ?? {}) });
      }
      // The app's device flow lives on the web host and posts forms.
      if (url.pathname === "/login/device/code" || url.pathname === "/login/oauth/access_token") {
        seen.push({ host, method: request.method!, path: url.pathname, sent: Object.fromEntries(new URLSearchParams(text)), authorized: true });
        return url.pathname === "/login/device/code"
          ? answer(200, { device_code: "device", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 })
          : answer(200, { access_token: "ghu_fake", expires_in: 28800, refresh_token: "ghr_fake", refresh_token_expires_in: 15897600, token_type: "bearer" });
      }
      const body = text === "" ? undefined : JSON.parse(text);
      seen.push({ host, method: request.method!, path: url.pathname + url.search, sent: body ?? null, authorized });
      const [status, out] = repo.rest(request.method!, url, body);
      answer(status, out, typeof out === "string" ? "text/plain; charset=utf-8" : undefined);
    });
  });
  const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));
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
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    }
    upstream.on("error", () => client.destroy());
  });
  const proxyPort = await new Promise<number>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve((proxy.address() as net.AddressInfo).port)));
  const proxyUrl = `http://127.0.0.1:${proxyPort}`;
  return {
    seen,
    env: {
      T3CODE_FEATURE_FLAGS: "github_app_client_id=Iv1", GH_TOKEN: "ghp_fake_dotcom",
      GITHUB_TOKEN: "",
      GH_HOST: "bench.test",
      GH_ENTERPRISE_TOKEN: "ghp_fake_enterprise",
      GITHUB_ENTERPRISE_TOKEN: "",
      GH_CONFIG_DIR: path.join(dir, "gh"),
      NODE_EXTRA_CA_CERTS: ca,
      GIT_SSL_CAINFO: ca,
      GIT_TERMINAL_PROMPT: "0",
      NODE_USE_ENV_PROXY: "1",
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      NO_PROXY: "127.0.0.1,localhost,::1",
      no_proxy: "127.0.0.1,localhost,::1",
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
