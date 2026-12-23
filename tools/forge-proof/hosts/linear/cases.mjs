// Writes cases.json: node cases.mjs > cases.json
const user = (id, displayName, more = {}) => ({ id, name: displayName, displayName, email: `${displayName}@acme.test`, avatarUrl: null, ...more });
const JULIUS = user("usr_julius", "julius");
const THEO = user("usr_theo", "theo", { avatarUrl: "https://avatars.test/theo", name: "Theo Browne", email: "Theo@Acme.test" });
const state = (name, type, position = 0) => ({ id: `st_${name.toLowerCase().replaceAll(" ", "-")}`, name, type, position });
const page = (hasNextPage = false, endCursor = null) => ({ hasNextPage, endCursor });
const conn = (nodes, more = false) => ({ nodes, pageInfo: page(more, more ? "cur" : null) });
const label = (id, name, color, description) => ({ id, name, color, ...(description === undefined ? {} : { description }) });

const issue = (identifier, overrides = {}) => ({
  id: `iss_${identifier}`, identifier, number: Number(identifier.split("-")[1]), title: `Issue ${identifier}`,
  url: `https://linear.app/acme/issue/${identifier}`, description: "body",
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-02T00:00:00.000Z", completedAt: null, canceledAt: null,
  state: state("In Progress", "started"),
  team: { key: identifier.split("-")[0], states: { nodes: [
    state("Canceled", "canceled", 3), state("Done", "completed", 2), state("Shipped", "completed", 1.5), state("In Progress", "started", 1),
    state("Odd", "mystery", 0), state("Todo", "unstarted", 0), state("Triage", "triage", 9), state("Same", "duplicate", 4), state("Later", "backlog", -1),
  ] } },
  creator: JULIUS, botActor: null, assignee: THEO, labels: { nodes: [{ id: "lbl_bug", name: "Bug", color: "#f00" }] },
  ...overrides,
});
const bare = (identifier) => issue(identifier, { comments: conn([]), reactions: [], attachments: { nodes: [] }, history: { nodes: [] } });
const comment = (id, more = {}) => ({ id, body: `body ${id}`, createdAt: "2026-07-02T01:00:00.000Z", url: `https://linear.app/c/${id}`, user: THEO, botActor: null, reactions: [], ...more });
const template = (id, more = {}) => ({ id, name: `Template ${id}`, description: null, content: null, type: "issue", hasFormFields: false, templateData: "{}", ...more });
const teamData = (more = {}, workspace = conn([label("lbl_ws", "Workspace", "#0f0", "shared")])) => ({
  teams: { nodes: [{
    id: "team_eng", key: "ENG", name: "Engineering",
    states: conn([state("Canceled", "canceled", 3), state("Done", "completed", 2), state("Todo", "unstarted", 1)]),
    labels: conn([label("lbl_bug", "Bug", "#f00", null), label("lbl_ux", "ÜX", "#00f", "looks")]),
    members: conn([JULIUS, THEO]),
    templates: { nodes: [] },
    ...more,
  }] },
  issueLabels: workspace,
});
const viewer = { viewer: JULIUS, organization: { urlKey: "acme" }, teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering" }, { id: "t2", key: "OPS", name: "Operations" }] } };

const ok = (data, more = {}) => ({ body: { data }, ...more });
// Linear answers one URL, so replies to concurrent reads are told apart by the operation in the body.
const on = (operation, data, more = {}) => ({ when: { body: `"operationName":"${operation}"` }, body: { data }, ...more });
const refuse = (status, body, headers) => ({ status, body, ...(headers ? { headers } : {}) });

const list = { state: "open", involvement: "all", viewer: "julius", sort: "updated", limit: 50 };
const listed = ok({ issues: conn([]) });
const cases = [];
const add = (name, op, args, replies = [], more = {}) => cases.push({ name, op, args, replies, ...more });

add("describe", "describe", {});
add("issue urls", "parseIssueUrl", { urls: [
  "https://linear.app/acme/issue/ENG-1", "https://linear.app/acme/issue/ENG-1/issue-title", "https://linear.app/acme/issue/ENG-1/old-title?view=all#comment",
  "https://LINEAR.app/other-workspace/issue/E_2-10", "https://linear.app:443/acme/issue/ENG-1", "http://linear.app/acme/issue/ENG-1", "https://example.com/acme/issue/ENG-1",
  "https://linear.app.example.com/acme/issue/ENG-1", "https://linear.app:444/acme/issue/ENG-1", "https://linear.app/acme/team/ENG-1", "https://linear.app//issue/ENG-1",
  "https://linear.app/acme/issue/", "https://linear.app/acme/issue", "https://linear.app/acme/issue/ENG-0", "https://linear.app/acme/issue/eng-1", "https://linear.app/acme/issue/ENG-1extra",
  "https://linear.app/acme/issue/ENG-X-1", "https://linear.app/",
] });

add("probe a new key", "probeCredential", { stored: null, credential: { token: "lin_api_new", fields: {} } }, [ok(viewer)]);
add("probe refused key", "probeCredential", { stored: null, credential: { token: "bad", fields: {} } }, [refuse(401, { errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] })]);
add("probe key that cannot be a header", "probeCredential", { stored: null, credential: { token: "a\r\nx-evil: 1", fields: {} } }, []);
add("viewer", "getViewer", {}, [ok(viewer)]);
add("viewer without a display name", "getViewer", {}, [ok({ ...viewer, viewer: { ...JULIUS, displayName: "" } })]);
add("viewer not connected", "getViewer", { stored: null }, []);

add("list with every filter", "listIssues", { ...list, involvement: "assigned", labels: ["Bug", "B\"q"], assignee: "theo", sort: "created", query: "eng-12", cursor: "cur_1" }, [
  ok({ issues: { nodes: [
    issue("ENG-2", { state: state("Done", "completed"), completedAt: "2026-07-03T00:00:00.000Z", canceledAt: "2026-07-04T00:00:00.000Z" }),
    issue("ENG-1", { creator: null, botActor: { name: "GitHub", userDisplayName: "octo", avatarUrl: "https://a.test/gh" }, assignee: null, labels: { nodes: [] } }),
    issue("ENG-3", { creator: null, botActor: { name: null, userDisplayName: "octo", avatarUrl: null }, state: state("Dup", "duplicate"), canceledAt: "2026-07-05T00:00:00.000Z" }),
    issue("ENG-4", { creator: null, botActor: { name: "", userDisplayName: null, avatarUrl: null } }),
    issue("ENG-5", { creator: null, botActor: { name: null, userDisplayName: null, avatarUrl: null } }),
    issue("ENG-6", { creator: null }),
  ], pageInfo: page(true, "cur_2") } }),
]);
for (const involvement of ["authored", "mentioned", "all"]) add(`list ${involvement}`, "listIssues", { ...list, involvement, state: "closed", scope: " eng " }, [listed]);
for (const query of ["12", "#7", "OPS-3", "ENG-0", "crash 12", " 12 ", "", "9007199254740993", "123456789012345678901234"]) add(`list query ${JSON.stringify(query)}`, "listIssues", { ...list, state: "all", query }, [listed]);
add("list query past finite", "listIssues", { ...list, query: "9".repeat(400) }, [listed]);
add("list ends", "listIssues", list, [ok({ issues: { nodes: [], pageInfo: page(false, "ignored") } })]);
add("list next page without cursor", "listIssues", list, [ok({ issues: { nodes: [], pageInfo: page(true, null) } })]);

const errors = [
  ["429 with reset", refuse(429, { errors: [{ message: "Rate limited" }] }, { "x-ratelimit-requests-reset": "4102444800000" })],
  ["429 with complexity reset", refuse(429, "slow down", { "x-ratelimit-complexity-reset": " 4102444800000 " })],
  ["429 past reset", refuse(429, "", { "x-ratelimit-requests-reset": "1000" })],
  ["429 bad reset", refuse(429, "", { "x-ratelimit-requests-reset": "soon", "x-ratelimit-complexity-reset": "4102444800000" })],
  ["429 undecodable errors", refuse(429, { errors: ["nope"] })],
  ["rate limited on a 400", refuse(400, { errors: [{ message: "x" }, { message: "Rate limited", extensions: { code: "RATELIMITED" } }] }, { "x-ratelimit-requests-reset": "4102444800000" })],
  ["401", refuse(401, "nope")],
  ["403", refuse(403, { message: "no" })],
  ["authentication error on a 400", refuse(400, { errors: [{ message: "x", extensions: { code: "AUTHENTICATION_ERROR" } }] })],
  ["refusal text", refuse(400, { errors: [{ message: "  Argument Validation Error  ", locations: [{ line: 1, column: 2 }], path: ["issues", 0] }] })],
  ["refusal on a 200 with data", refuse(200, { data: { issues: null }, errors: [{ message: "Partial" }] })],
  ["blank refusal", refuse(200, { errors: [{ message: "   " }] })],
  ["bad locations", refuse(200, { errors: [{ message: "m", locations: null }] })],
  ["bad path", refuse(200, { errors: [{ message: "m", path: [true] }] })],
  ["bad extensions", refuse(200, { errors: [{ message: "m", extensions: [] }] })],
  ["error extras", refuse(200, { errors: [{ message: "m", more: { a: 1 } }], extensions: { cost: 1 } })],
  ["bad result extensions", refuse(200, { errors: [{ message: "m" }], extensions: null })],
  ["empty errors", refuse(200, { errors: [], data: { issues: conn([]) } })],
  ["errors is text", refuse(502, { errors: "Throttled" })],
  ["errors is text on a 200", refuse(200, { errors: "Throttled" })],
  ["no data", refuse(200, { data: null })],
  ["500 with data", refuse(500, { data: { issues: conn([]) } })],
  ["500 html", refuse(500, "<html>")],
  ["200 html", refuse(200, "<html>")],
  ["200 empty", refuse(200, "", { "content-type": "application/json" })],
  ["200 broken json", refuse(200, "{", { "content-type": "application/json; charset=utf-8" })],
  ["503 broken json", refuse(503, "{", { "content-type": "application/json" })],
  ["200 array", refuse(200, "[]", { "content-type": "application/json" })],
  ["200 number", refuse(200, "3", { "content-type": "APPLICATION/JSON" })],
  ["graphql media type", refuse(200, JSON.stringify({ data: { issues: conn([]) } }), { "content-type": "application/graphql-response+json" })],
  ["graphql media type refusal", refuse(500, JSON.stringify({ message: "x" }), { "content-type": "application/graphql-response+json" })],
  ["404 json", refuse(404, { message: "x" })],
  ["dropped", { drop: true }],
  ["wrong shape", ok({ issues: conn([{ ...issue("ENG-1"), title: null }]) })],
  ["missing nullable", ok({ issues: conn([(({ creator, ...rest }) => rest)(issue("ENG-1"))]) })],
  ["wrong page info", ok({ issues: { nodes: [], pageInfo: { hasNextPage: "no", endCursor: null } } })],
];
for (const [name, reply] of errors) add(`error: ${name}`, "listIssues", list, [reply]);
add("list not connected", "listIssues", { ...list, stored: null }, []);

const history = (id, more = {}) => ({
  id, createdAt: "2026-07-01T01:00:00.000Z", actor: JULIUS, botActor: null, fromState: null, toState: null, fromAssignee: null, toAssignee: null,
  addedLabels: null, removedLabels: null, fromTitle: null, toTitle: null, ...more,
});
const attach = (url, more = {}) => ({ url, title: "Fix it", sourceType: "github", metadata: {}, ...more });
const TODO = state("Todo", "unstarted"), DONE = state("Done", "completed"), CANCELED = state("Canceled", "canceled");
const full = issue("ENG-7", {
  description: null,
  comments: { nodes: [
    comment("cmt_1", { reactions: [{ id: "r1", emoji: "+1", user: JULIUS }, { id: "r1b", emoji: "👍", user: THEO }, { id: "r1c", emoji: "thumbsup", user: THEO }] }),
    comment("cmt_2", { user: null, botActor: { name: "Slack", userDisplayName: null, avatarUrl: null } }),
    comment("cmt_3", { user: null }),
  ], pageInfo: page(true, "cmt_cur") },
  reactions: [
    { id: "r2", emoji: "🚀", user: THEO }, { id: "r3", emoji: "rocket", user: JULIUS }, { id: "r4", emoji: "🤷", user: THEO },
    { id: "r5", emoji: "❤️", user: null }, { id: "r6", emoji: "heart", user: THEO }, { id: "r7", emoji: "eyes", user: { ...THEO, displayName: "" } },
    { id: "r8", emoji: "tada", user: THEO }, { id: "r9", emoji: "smile", user: THEO }, { id: "r10", emoji: "confused", user: THEO }, { id: "r11", emoji: "-1", user: THEO },
  ],
  attachments: { nodes: [
    attach("https://github.com/acme/web/pull/12", { metadata: { status: "merged" } }),
    attach("https://github.com/acme/web/pull/12", { title: "Again" }),
    attach("https://github.com/acme/web/pull/13/", { metadata: { status: "closed" }, title: "  " }),
    attach("https://github.com/acme/web/pull/14/files", {}),
    attach("https://github.com/acme/web/pull/15?x=1", { metadata: { status: "draft" } }),
    attach("https://github.com/acme/web/pull/16/#y", { metadata: { status: "open", draft: true } }),
    attach("https://github.com/acme/web/pull/17x"),
    attach("https://github.com/acme/web/issues/18"),
    attach("https://github.com/acme/a/b/pull/19"),
    attach("https://github.com//web/pull/20"),
    attach("https://gitlab.com/group/sub/app/-/merge_requests/21", { sourceType: "gitlab", metadata: [1] }),
    attach("https://gitlab.com/a/-/merge_requests/x/-/merge_requests/22?tab=1", { metadata: "text" }),
    attach("https://gitlab.com//-/merge_requests/23"),
    attach("http://github.com/acme/web/pull/24"),
    attach("https://example.test/doc", { sourceType: null }),
  ] },
  history: { nodes: [
    history("h1", { actor: null, botActor: { name: "GitHub", userDisplayName: null, avatarUrl: null }, fromState: TODO, toState: DONE, toAssignee: JULIUS, addedLabels: [{ id: "lbl_bug", name: "Bug", color: "#f00" }] }),
    history("h2", { fromState: DONE, toState: TODO, removedLabels: [{ id: "lbl_bug", name: "Bug", color: "#f00" }], fromAssignee: JULIUS, toAssignee: THEO }),
    history("h3", { fromState: DONE, toState: CANCELED, fromAssignee: THEO, toAssignee: THEO }),
    history("h4", { toState: TODO, fromTitle: "Old", toTitle: "New" }),
    history("h5", { toState: DONE, fromTitle: "Same", toTitle: "Same" }),
    history("h6", { fromState: TODO, toState: TODO, fromAssignee: THEO }),
    history("h7", { actor: null }),
  ] },
});
add("issue detail", "getIssue", { key: " eng-7 " }, [on("T3Issue", { issue: full }), on("T3Viewer", viewer)], { unordered: true });
add("issue detail without a viewer", "getIssue", { key: "ENG-7" }, [on("T3Issue", { issue: { ...full, comments: conn([]) } }), { ...on("T3Viewer", null), status: 500 }], { unordered: true });
add("issue detail with null reactions users and no viewer", "getIssue", { key: "ENG-7" }, [on("T3Issue", { issue: { ...bare("ENG-7"), reactions: [{ id: "x", emoji: "eyes", user: null }] } }), { ...on("T3Viewer", null), status: 500 }], { unordered: true });
add("issue not found", "getIssue", { key: "ENG-404" }, [{ ...on("T3Issue", null), status: 400, delay: 400, body: { errors: [{ message: "Entity Not Found: Issue" }] } }, on("T3Viewer", viewer)], { unordered: true });
add("issue refused", "getIssue", { key: "ENG-404" }, [{ ...on("T3Issue", null), status: 400, delay: 400, body: { errors: [{ message: "Too complex" }] } }, on("T3Viewer", viewer)], { unordered: true });
for (const key of ["123", "ENG-0", "E_G-1", "ENG-1x", "", "é-1"]) add(`issue key ${JSON.stringify(key)}`, "getIssue", { key }, []);
add("issue not connected", "getIssue", { key: "ENG-1", stored: null }, []);

add("comments", "getComments", { key: "ENG-7", cursor: "c1" }, [ok({ issue: { comments: { nodes: [comment("a", { reactions: [{ id: "r", emoji: "eyes", user: JULIUS }] }), comment("b")], pageInfo: page(true, "c2") } } }), ok(viewer)]);
add("comments without reactions", "getComments", { key: "eng-7", cursor: "c1" }, [ok({ issue: { comments: conn([comment("a")]) } })]);
add("comments viewer unknown", "getComments", { key: "eng-7", cursor: "" }, [ok({ issue: { comments: conn([comment("a", { reactions: [{ id: "r", emoji: "eyes", user: JULIUS }] })]) } }), refuse(500, "")]);
add("comments of a missing issue", "getComments", { key: "eng-7", cursor: "c1" }, [ok({ issue: null })]);
add("comments bad key", "getComments", { key: "x", cursor: "c1" }, []);

const create = { title: "New", body: "Hello \"there\"\n\u0001\u007f/é", labels: [], assignees: [] };
const created = ok({ issueCreate: { success: true, issue: { identifier: "ENG-9", url: "https://linear.app/acme/issue/ENG-9" } } });
add("create", "create", { ...create, labels: [" bug", "üx", "WORKSPACE"], assignees: ["THEO@acme.test"] }, [ok(teamData()), created]);
add("create bare", "create", { ...create, scope: "eng" }, [ok(teamData()), created]);
add("create by id", "create", { ...create, assignees: ["usr_julius"] }, [ok(teamData()), created]);
add("create by handle", "create", { ...create, assignees: ["Theo"] }, [ok(teamData()), created]);
add("create unknown label", "create", { ...create, labels: ["Bug", "Nope"] }, [ok(teamData())]);
add("create unknown member", "create", { ...create, assignees: ["ghost"] }, [ok(teamData())]);
add("create two assignees", "create", { ...create, assignees: ["theo", "julius"] }, [ok(teamData())]);
add("create unknown team", "create", { ...create, scope: "nope" }, [ok({ teams: { nodes: [] }, issueLabels: conn([]) })]);
add("create not applied", "create", create, [ok(teamData()), ok({ issueCreate: { success: false, issue: null } })]);
add("create without an issue", "create", create, [ok(teamData()), ok({ issueCreate: { success: true, issue: null } })]);

add("comment", "comment", { key: "ENG-1", body: "hi" }, [ok({ issue: bare("ENG-1") }), ok({ commentCreate: { success: true } })]);
add("comment not applied", "comment", { key: "ENG-1", body: "hi" }, [ok({ issue: bare("ENG-1") }), ok({ commentCreate: { success: false } })]);
add("comment outside the team", "comment", { key: "OPS-1", body: "hi", scope: "eng " }, [ok({ issue: bare("OPS-1") })]);
add("comment missing issue", "comment", { key: "ENG-1", body: "hi" }, [refuse(400, { errors: [{ message: "not found" }] })]);
add("comment bad key", "comment", { key: "nope", body: "hi" }, []);

const updated = ok({ issueUpdate: { success: true } });
const one = ok({ issue: bare("ENG-1") });
add("update text", "update", { key: "ENG-1", title: "T", body: "B" }, [one, updated]);
add("update everything", "update", { key: "ENG-1", title: "T", body: "", labels: ["bug"], assignees: ["theo"] }, [one, ok(teamData()), updated]);
add("update clears", "update", { key: "ENG-1", labels: [], assignees: [] }, [one, ok(teamData()), updated]);
add("update nothing", "update", { key: "ENG-1" }, [one, updated]);
add("update unknown label", "update", { key: "ENG-1", labels: ["zzz"] }, [one, ok(teamData())]);
add("update two assignees", "update", { key: "ENG-1", assignees: ["a", "b"] }, [one, ok(teamData())]);
add("update not applied", "update", { key: "ENG-1", title: "T" }, [one, ok({ issueUpdate: { success: false } })]);

add("set state", "setState", { key: "ENG-1", state: "Canceled" }, [one, ok(teamData()), updated]);
add("set unknown state", "setState", { key: "ENG-1", state: "closed" }, [one, ok(teamData())]);
add("set state outside the team", "setState", { key: "OPS-3", state: "Done" }, [ok({ issue: bare("OPS-3") })]);
add("set state not connected", "setState", { key: "ENG-1", state: "Done", stored: null }, []);

const reacted = ok({ reactionCreate: { success: true } });
const issueReactions = (reactions) => ok({ issue: { reactions } });
const commentReactions = (issueId, reactions) => ok({ comment: { issue: issueId === null ? null : { id: issueId }, reactions } });
for (const content of ["thumbs-up", "thumbs-down", "laugh", "hooray", "confused", "heart", "rocket", "eyes"]) add(`react ${content}`, "setReaction", { key: "ENG-1", content, reacted: true }, [one, reacted]);
add("react not applied", "setReaction", { key: "ENG-1", content: "eyes", reacted: true }, [one, ok({ reactionCreate: { success: false } })]);
add("react to a comment", "setReaction", { key: "ENG-1", subjectId: "cmt", content: "eyes", reacted: true }, [one, commentReactions("iss_ENG-1", []), reacted]);
add("react to another issue's comment", "setReaction", { key: "ENG-1", subjectId: "cmt", content: "eyes", reacted: true }, [one, commentReactions("iss_other", [])]);
add("react to a comment without an issue", "setReaction", { key: "ENG-1", subjectId: "cmt", content: "eyes", reacted: false }, [one, commentReactions(null, [])]);
const mixed = [{ id: "r0", emoji: "eyes", user: null }, { id: "r1", emoji: "eyes", user: THEO }, { id: "r2", emoji: "heart", user: JULIUS }, { id: "r3", emoji: "👀", user: JULIUS }];
add("take a reaction back", "setReaction", { key: "ENG-1", content: "eyes", reacted: false }, [one, issueReactions(mixed), ok(viewer), ok({ reactionDelete: { success: true } })]);
add("take back not applied", "setReaction", { key: "ENG-1", content: "eyes", reacted: false }, [one, issueReactions(mixed), ok(viewer), ok({ reactionDelete: { success: false } })]);
add("take back a comment's", "setReaction", { key: "ENG-1", subjectId: "cmt", content: "heart", reacted: false }, [one, commentReactions("iss_ENG-1", mixed), ok(viewer), ok({ reactionDelete: { success: true } })]);
add("take back none", "setReaction", { key: "ENG-1", content: "rocket", reacted: false }, [one, issueReactions(mixed), ok(viewer)]);
add("take back viewer unknown", "setReaction", { key: "ENG-1", content: "eyes", reacted: false }, [one, issueReactions(mixed), refuse(500, "")]);

add("templates", "listTemplates", {}, [ok(teamData({ templates: { nodes: [
  template("a", { content: "Body", description: "About", templateData: JSON.stringify({ title: "T", labelIds: ["lbl_ws", "gone", "lbl_bug"], assigneeId: "usr_theo" }) }),
  template("b", { templateData: { description: "From data", title: null, labelIds: null, assigneeId: null } }),
  template("c d&é*~", { hasFormFields: true, content: "x" }),
  template("d", { templateData: { descriptionData: { type: "doc" } } }),
  template("e", { templateData: JSON.stringify({ description: { not: "text" } }) }),
  template("f", { templateData: "not json" }),
  template("g", { templateData: JSON.stringify({ title: 3, description: "lost" }) }),
  template("h", { type: "project", content: "x" }),
  template("i", { templateData: { labelIds: [1], description: "lost" } }),
  template("j", { templateData: null }),
  template("k", { content: "", templateData: { descriptionData: {} , assigneeId: "" } }),
  template("l", { templateData: JSON.stringify(JSON.stringify({ description: "twice" })) }),
  template("m", { templateData: [] }),
] } }))]);
add("templates unknown team", "listTemplates", { scope: "x y" }, [ok({ teams: { nodes: [] }, issueLabels: conn([]) })]);
add("candidates", "listCandidates", {}, [ok(teamData())]);
for (const part of ["states", "labels", "members"]) add(`candidates truncated ${part}`, "listCandidates", { query: "x" }, [ok(teamData({ [part]: conn([], true) }))]);
add("candidates truncated workspace", "listCandidates", {}, [ok(teamData({}, conn([], true)))]);
add("another endpoint", "getViewer", {}, [ok(viewer)], { env: { T3CODE_LINEAR_API_URL: "https://linear.proxy.test/graphql?x=1" } });

console.log(JSON.stringify(cases, null, 1));
