// What a client asks about pull requests, in order. A label ending in "again" must cost no request on either
// server, one ending in "refused" fails on both.
import { sha, type Fake } from "./fake.ts";

export interface World { web: string; again: string; api: string; plain: string; fake: Fake }
/** `http` posts to the diff route; `act` changes the fake and is not compared. */
export type Step = { label: string } & ({ method: string; payload: (w: World) => object } | { act: (w: World) => void });

const call = (label: string, method: string, payload: (w: World) => object): Step => ({ label, method: `pullRequests.${method}`, payload });
const twice = (label: string, method: string, payload: (w: World) => object): Step[] => [call(label, method, payload), call(`${label}, again`, method, payload)];
const http = (label: string, payload: (w: World) => object): Step => ({ label, method: "http", payload });
const web = (number: number, more: object = {}) => (w: World) => ({ projectId: w.web, host: "github.com", repository: "acme/web", number, ...more });
const api = (more: object = {}) => (w: World) => ({ projectId: w.api, host: "github.com", repository: "acme/api", number: 1, ...more });
const named = (projectId: keyof Omit<World, "fake">, repository: string, number: number, more: object = {}) => (w: World) => ({ projectId: w[projectId], repository, number, ...more });

const contents = { changeType: "change", oldPath: "src/a.ts", newPath: "src/a.ts" };

export const steps: Step[] = [
  ...twice("list", "list", () => ({ state: "open" })),
  ...twice("list some projects", "list", (w) => ({ state: "open", projectIds: [w.api, w.plain] })),
  call("list the same projects in another order, again", "list", (w) => ({ state: "open", projectIds: [w.plain, w.api] })),
  call("list one host", "list", () => ({ state: "all", host: "GitHub.com", limit: 2 })),
  call("list with filters", "list", (w) => ({ state: "open", projectId: w.web, involvement: "reviewing", filters: { draft: "hide", labels: [["bug", "docs"]], excludedLabels: ["wontfix"], author: "ana" } })),
  call("list my own", "list", (w) => ({ state: "open", projectId: w.web, filters: { author: "@me" } })),
  call("list merged", "list", (w) => ({ state: "merged", projectId: w.web })),
  call("list a project without a host", "list", (w) => ({ state: "open", projectId: w.plain })),
  call("list from a broken cursor, refused", "list", () => ({ state: "open", cursors: { "github.com acme/web": "x" } })),
  ...twice("line counts", "listStats", (w) => ({ refs: [web(1)(w), web(3)(w), api()(w)] })),
  call("line counts through another checkout", "listStats", (w) => ({ refs: [named("again", "ACME/web", 1)(w)] })),
  call("line counts of nothing", "listStats", (w) => ({ refs: [named("plain", "acme/web", 1)(w)] })),

  call("preview of a listed one, again", "preview", web(1)),
  ...twice("preview of another repository", "preview", named("web", "acme/other", 4, { host: "github.com" })),
  ...twice("summary", "summary", web(1)),
  ...twice("detail", "detail", web(1)),
  call("detail spelled differently, again", "detail", named("web", "ACME/WEB", 1)),
  call("checks after the detail, again", "checks", web(1)),
  call("preview after the detail, again", "preview", web(1)),
  ...twice("activity", "activity", web(1)),
  ...twice("detail of a merged one", "detail", web(2)),
  ...twice("detail through another checkout", "detail", named("again", "acme/web", 3)),
  call("detail of nothing, refused", "detail", web(99)),
  call("detail of another project's repository, refused", "detail", named("web", "acme/api", 1)),
  call("detail without a host, refused", "detail", named("plain", "acme/api", 1)),
  call("detail on a host nobody has, refused", "detail", named("web", "acme/api", 1, { host: "gitlab.com" })),
  ...twice("not in a stack", "stack", web(1)),
  ...twice("breakdown", "changeBreakdown", web(1)),
  ...twice("viewed files", "filesViewed", web(1)),
  call("more of a thread", "threadComments", web(1, { threadId: "T_1", cursor: "n1" })),
  call("a thread that is not there, refused", "threadComments", web(1, { threadId: "T_9", cursor: "n1" })),
  call("linked threads", "linkedThreads", web(1)),
  call("review guide", "reviewGuide", web(1)),
  call("a guide of another repository, refused", "generateReviewGuide", named("web", "acme/other", 4, { host: "github.com" })),

  http("diff", web(1)),
  http("diff, again", web(1)),
  http("diff by file", web(3)),
  http("diff by file, second page", web(3, { cursor: "2" })),
  http("one withheld file", web(1, { path: "src/a.ts" })),
  http("diff of a commit", web(1, { commit: sha("acme/web#1c1").slice(0, 9) })),
  http("diff of a commit it does not list, refused", web(1, { commit: "abcdef1" })),
  http("diff of a branch, refused", web(1, { commit: "main" })),
  ...twice("contents", "diffFileContents", web(1, contents)).slice(0, 1),
  call("contents at a commit", "diffFileContents", web(1, { ...contents, commit: sha("acme/web#1c1").slice(0, 9) })),
  call("contents of a new file", "diffFileContents", web(1, { changeType: "new", oldPath: "src/a.test.ts", newPath: "src/a.test.ts" })),
  call("contents of a file it does not change, refused", "diffFileContents", web(1, { ...contents, oldPath: ".env", newPath: ".env" })),

  call("routing", "routing", web(1)),
  call("routing identity", "routingIdentity", () => ({ host: "GITHUB.com" })),
  call("routing on an unknown host, refused", "routingIdentity", () => ({ host: "gitlab.com" })),
  ...twice("detail as the named account", "detail", web(1, { expectedAccountId: "7" })),
  call("checks as the named account", "checks", web(1, { expectedAccountId: "7" })),
  call("detail as somebody else, refused", "detail", web(1, { expectedAccountId: "8" })),
  call("comment as somebody else, refused", "comment", web(1, { expectedAccountId: "8", body: "hi" })),

  call("merge without access, refused", "runAction", api({ action: "merge" })),
  call("close without access, refused", "runAction", api({ action: "close" })),
  call("rebase merge, refused", "runAction", web(1, { action: "merge", mergeMethod: "fast-forward" })),
  call("merge a head that moved, refused", "runAction", web(1, { action: "merge", expectedHeadSha: "abcdef1" })),
  call("review a head that moved, refused", "submitReview", web(1, { verdict: "approve", body: "", comments: [], expectedHeadSha: "abcdef1" })),
  call("empty review, refused", "submitReview", web(1, { verdict: "comment", body: " ", comments: [] })),
  call("label without access, refused", "setLabels", api({ labels: ["bug"], applied: true })),
  call("label choices without access, refused", "labelCandidates", api()),
  call("ask for a review without access, refused", "requestReviewers", api({ reviewers: [{ id: "bo", kind: "user" }], requested: true })),
  call("reviewer choices without access, refused", "reviewerCandidates", api()),
  call("resolve without access, refused", "setThreadResolution", api({ threadId: "T_1", resolved: true })),
  call("a stack action without heads, refused", "runAction", web(1, { action: "merge", stackNumber: 3 })),
  call("an update of nothing, refused", "update", web(1)),

  { label: "push", act: (w) => w.fake.push() },
  // The refused actions above already made readers read again.
  call("detail after a push", "detail", web(1)),
  call("invalidate", "invalidate", (w) => ({ reference: web(1)(w) })),
  ...twice("detail once told", "detail", web(1)),
  call("summary after the detail, again", "summary", web(1)),
  http("diff after the push", web(1)),
  call("activity after the push", "activity", web(1)),
  call("the list after refused actions", "list", () => ({ state: "open" })),
  call("invalidate everything", "invalidate", () => ({})),
  call("the list after that", "list", () => ({ state: "open" })),
  call("report a state", "reportState", (w) => ({ reference: web(1)(w), state: "open" })),
  call("report on a project without a host, refused", "reportState", (w) => ({ reference: named("plain", "acme/web", 1)(w), state: "open" })),

  { label: "out of quota", act: (w) => (w.fake.state.limited = true) },
  call("held detail while limited, again", "detail", web(1)),
  call("a new summary while limited, refused", "summary", api()),
  call("a background read while paused, refused", "changeBreakdown", web(3)),
  call("an opened one while paused, refused", "detail", api()),
  { label: "quota is back", act: (w) => (w.fake.state.limited = false) },
  call("a background read, still paused, refused", "changeBreakdown", web(3)),
  call("an opened one, too, refused", "detail", api()),
];
