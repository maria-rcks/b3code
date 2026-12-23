// Writes cases.json: node cases.mjs > cases.json
const user = (accountId, displayName, more = {}) => ({ accountId, displayName, emailAddress: `${displayName.toLowerCase()}@acme.test`, avatarUrls: { "48x48": `https://avatars.test/${accountId}` }, ...more });
const JULIUS = user("acc_julius", "Julius");
const THEO = user("acc_theo", "Theo");
const APP = { accountId: "acc_app", accountType: "app", displayName: " Robot ", avatarUrls: { "16x16": "x" }, emailAddress: null };
const BARE = { accountId: "acc_bare" };
const status = (name, category) => ({ name, ...(category ? { statusCategory: { key: category } } : {}) });
const TODO = status("To Do", "new"), IN_PROGRESS = status("In Progress", "indeterminate"), DONE = status("Done", "done");
const issue = (key, fields = {}, extra = {}) => ({
  id: `id_${key}`, key,
  fields: {
    summary: `Issue ${key}`, status: IN_PROGRESS, project: { key: key.split("-")[0] }, reporter: JULIUS, assignee: THEO, labels: ["bug"],
    created: "2026-07-01T10:00:00.000+0200", updated: "2026-07-02T10:00:00.000+0000", resolutiondate: null, ...fields,
  },
  ...extra,
});
const doc = (...content) => ({ type: "doc", version: 1, content });
const p = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });

const on = (method, match, body, more = {}) => ({ when: { method, match }, body, ...more });
const get = (match, body, more) => on("GET", match, body, more);
const post = (match, body, more) => on("POST", match, body, more);
const none = { status: 204 };

const cases = [];
const add = (name, op, args, replies = [], more = {}) => cases.push({ name, op, args, replies, ...more });
const both = { unordered: true };

add("describe", "describe", {});
add("issue urls", "parseIssueUrl", { urls: [
  "https://acme.atlassian.net/browse/ENG-1", "https://ACME.atlassian.net/browse/E_2-10?focusedCommentId=3#x", "https://a.b.atlassian.net:444/browse/ENG-1/more",
  "http://acme.atlassian.net/browse/ENG-1", "https://atlassian.net/browse/ENG-1", "https://acme.atlassian.net.evil.test/browse/ENG-1", "https://acmeatlassian.net/browse/ENG-1",
  "https://acme.atlassian.net/issues/ENG-1", "https://acme.atlassian.net/browse/eng-1", "https://acme.atlassian.net/browse/ENG-0", "https://acme.atlassian.net/browse/", "https://acme.atlassian.net/browse",
] });

const me = get("/rest/api/3/myself", JULIUS);
const project = (key, name) => ({ key, name });
const listedProjects = (n, from = 0) => ({ values: Array.from({ length: n }, (_, i) => project(`P${from + i}`, `Project ${from + i}`)) });
const cred = (site, email = "j@acme.test", token = "tok_new") => ({ stored: null, credential: { token, fields: { site, email } } });
const probe = [me, get("/project/search", { values: [project("ENG", "Engineering"), project(" ", "x"), project("X", "")] })];
for (const site of ["https://other.atlassian.net/jira/software", "acme", " Acme-2 ", "acme.atlassian.net", "acme.atlassian.net:8443/x", "HTTPS://acme.atlassian.net"]) add(`probe ${site}`, "probeCredential", cred(site), probe, both);
for (const site of ["http://plain.test", "", "acme corp", "localhost:3000", "https://localhost", "ftp://acme.test", "acme/x"]) add(`probe refuses site ${JSON.stringify(site)}`, "probeCredential", cred(site), []);
add("probe without an email", "probeCredential", cred("acme", "  "), []);
add("probe with non-ascii secrets", "probeCredential", cred("acme", " jülius@acme.test ", "tök:én"), probe, both);
add("probe pages of projects", "probeCredential", cred("acme"), [me, get("startAt=0", listedProjects(100)), get("startAt=100", listedProjects(3, 100))], both);
add("probe reads five pages at most", "probeCredential", cred("acme"), [me, { ...get("/project/search", listedProjects(100)), repeat: true }], both);
add("probe named by email", "probeCredential", cred("acme"), [get("/myself", { ...JULIUS, displayName: " " }), probe[1]], both);
add("probe named by id", "probeCredential", cred("acme"), [get("/myself", BARE), probe[1]], both);

add("viewer", "getViewer", {}, [me]);
add("viewer padded name", "getViewer", {}, [get("/myself", APP)]);
add("viewer without a name", "getViewer", {}, [get("/myself", { ...BARE, displayName: null })]);
add("viewer not connected", "getViewer", { stored: null }, []);
add("viewer with a broken site", "getViewer", { stored: { token: "t", fields: { email: "a@b.test" } } }, []);

const errors = [
  ["429", { status: 429, headers: { "retry-after": "120" }, body: { errorMessages: ["slow"] } }],
  ["429 without a time", { status: 429 }],
  ["429 with a date", { status: 429, headers: { "retry-after": "Fri, 01 Jan 2100 00:00:00 GMT" } }],
  ["401", { status: 401, body: { message: "no" } }],
  ["403", { status: 403 }],
  ["403 said", { status: 403, body: { errorMessages: [" ", " Not yours. "] } }],
  ["404", { status: 404, body: "gone" }],
  ["404 said", { status: 404, body: { errorMessages: ["Issue does not exist"], errors: {} } }],
  ["400 field errors", { status: 400, body: { errorMessages: [], errors: { summary: "", labels: "Too long" } } }],
  ["400 message", { status: 400, body: { errorMessages: null, errors: null, message: "Bad" } }],
  ["400 odd body", { status: 400, body: { errorMessages: "x", message: "Bad" } }],
  ["400 odd errors", { status: 400, body: { errors: { a: 1 }, message: "Bad" } }],
  ["500", { status: 500, body: "<html>" }],
  ["dropped", { drop: true }],
  ["200 html", { body: "<html>" }],
  ["200 empty", { body: "" }],
  ["wrong shape", { body: { ...JULIUS, accountId: 3 } }],
  ["wrong avatars", { body: { ...JULIUS, avatarUrls: { "48x48": null } } }],
  ["null members", { body: { ...JULIUS, avatarUrls: null, emailAddress: null, accountType: null } }],
  ["redirect", { status: 302, headers: { location: "https://acme.atlassian.net/rest/api/3/other" } }],
];
for (const [name, reply] of errors) add(`error: ${name}`, "getViewer", {}, [reply, get("/other", THEO)]);

const list = { state: "open", involvement: "all", viewer: "Julius", limit: 30, sort: "updated" };
const found = (issues = [], nextPageToken) => post("/search/jql", { issues, ...(nextPageToken === undefined ? {} : { nextPageToken }) });
add("list with every filter", "listIssues", { ...list, involvement: "assigned", assignee: "Theo", labels: ["bug", "a\"b\\c"], query: "12", sort: "created", cursor: "page2" }, [
  get("/user/search", [user("acc_other", "Theodore"), THEO]),
  found([
    issue("ENG-2", { status: DONE, resolutiondate: "2026-07-03T00:00:00.000+0000" }),
    issue("ENG-3", { resolutiondate: "2026-07-03T00:00:00.000+0000", reporter: null, assignee: null, labels: null }),
    issue("ENG-4", { reporter: APP, assignee: BARE, created: "not a date", updated: "2026-07-02", labels: [] }),
    issue("ENG-5", { created: "2026-07-01T10:00:00", updated: "2026-07-01T10:00:00.123456-0730", status: { name: "Odd", statusCategory: null } }),
    { id: "1", key: "ENG-6", fields: { summary: "s", status: { name: "Odd" }, created: "2026-07-01T10:00:00Z", updated: "2026-07-01T10:00Z" } },
  ], "page3"),
]);
add("list unknown assignee", "listIssues", { ...list, assignee: "acc_x" }, [get("/user/search", [user("acc_other", "Theodore")]), found()]);
for (const involvement of ["authored", "mentioned", "all"]) add(`list ${involvement}`, "listIssues", { ...list, involvement, state: "closed", scope: " eng " }, [found([], null)]);
for (const query of ["ENG-12", "eng-12", "#12", "12 ", "012", "OPS-12", "crash 12", "say \"hi\" \\", "", "ENG-", "#"]) add(`list query ${JSON.stringify(query)}`, "listIssues", { ...list, state: "all", query }, [found()]);
add("list retries without the reference", "listIssues", { ...list, query: "#99" }, [{ ...found(), status: 400, body: { errorMessages: ["An issue with key 'ENG-99' does not exist for field 'key'."] } }, found([issue("ENG-1")])]);
add("list does not retry text", "listIssues", { ...list, query: "x" }, [{ ...found(), status: 400, body: { errorMessages: ["Bad"] } }]);
add("list does not retry a refusal", "listIssues", { ...list, query: "#99" }, [{ ...found(), status: 401 }]);
add("list not connected", "listIssues", { ...list, stored: null }, []);
add("list wrong shape", "listIssues", list, [found([issue("ENG-1", { summary: null })])]);

const item = (field, fromString, toString) => ({ field, fromString, toString });
const history = (id, items, more = {}) => ({ id, author: THEO, created: "2026-07-02T09:00:00.000+0000", items, ...more });
const histories = [
  history("h1", [item("status", "Done", "In Progress"), item("resolution", "Done", null), item("labels", "old bug", "bug new"), item("assignee", "Julius", "Theo"), item("summary", "Was", "Issue ENG-7"), item("Rank", "", "Ranked higher")]),
  history("h2", [item("status", "To Do", "Done"), item("resolution", null, "Fixed")], { author: null }),
  history("h3", [item("status", "To Do", " In Progress "), item("status", null, null), item("labels", null, "  a  b a "), item("labels", "x y x", null), item("assignee", null, "Theo"), item("assignee", "Theo", null), item("summary", "a", null)], { author: APP }),
  history("h4", []),
];
const transitions = [
  { id: "31", name: "Finish", to: DONE }, { id: "41", name: "Cancel", to: status("Canceled", "done") }, { id: "11", name: "Back", to: TODO }, { id: "12", name: "Odd", to: status("Odd", "undefined") },
  { id: "13", name: "Plain", to: status("Plain") }, { id: "14", name: "Stay", to: status("In Progress", "new") },
];
const comment = (id, more = {}) => ({ id, author: THEO, created: "2026-07-02T11:00:00.000+0000", body: doc(p(`Hi ${id}`)), ...more });
const allowed = (names) => ({ permissions: Object.fromEntries(["TRANSITION_ISSUES", "ADD_COMMENTS", "EDIT_ISSUES", "ASSIGN_ISSUES"].filter((n) => names !== null).map((n) => [n, { havePermission: names.includes(n), id: "1" }])) });
const full = [
  get("/issue/ENG-7?", issue("ENG-7", { description: doc(p("Body"), { type: "mediaSingle" }) }, { transitions, changelog: { histories } })),
  get("/issue/ENG-7/comment", { total: 51, comments: [comment("c9"), comment("c8", { author: null, jsdPublic: true }), comment("c7", { author: APP, jsdPublic: false, body: "plain" }), comment("c6", { jsdPublic: null, body: null })] }),
  get("/mypermissions", allowed(["TRANSITION_ISSUES", "ADD_COMMENTS", "ASSIGN_ISSUES"])),
  me,
];
add("issue detail", "getIssue", { key: " eng-7 " }, full, both);
add("issue detail with little allowed", "getIssue", { key: "ENG-7" }, [full[0], full[1], get("/mypermissions", { permissions: { EDIT_ISSUES: { havePermission: true } } }), me], both);
add("issue detail without permissions or viewer", "getIssue", { key: "ENG-7" }, [full[0], full[1], get("/mypermissions", null, { status: 500 }), get("/myself", null, { status: 500 })], both);
add("service desk detail", "getIssue", { key: "ENG-7" }, [get("/issue/ENG-7?", issue("ENG-7", { project: { key: "ENG", projectTypeKey: "service_desk" }, status: DONE, description: null })), get("/issue/ENG-7/comment", { total: 1, comments: [comment("a")] }), full[2], me], both);
add("issue missing", "getIssue", { key: "ENG-7" }, [get("/issue/ENG-7?", { errorMessages: ["Issue does not exist or you do not have permission to see it."] }, { status: 404, delay: 400 }), full[1], full[2], me], both);
for (const key of ["123", "ENG-0", "1NG-1", "E G-1", "ENG-1x", ""]) add(`issue key ${JSON.stringify(key)}`, "getIssue", { key }, []);
add("issue not connected", "getIssue", { key: "ENG-7", stored: null }, []);

const commentsReply = (total, n) => get("/comment", { total, comments: Array.from({ length: n }, (_, i) => comment(`c${i}`)) });
add("comments", "getComments", { key: "eng-7", cursor: "50" }, [commentsReply(120, 50)]);
add("comments end", "getComments", { key: "ENG-7", cursor: "100" }, [commentsReply(102, 2)]);
add("comments page went away", "getComments", { key: "ENG-7", cursor: "100" }, [commentsReply(102, 0)]);
add("comments odd cursor", "getComments", { key: "ENG-7", cursor: "x1" }, [commentsReply(1, 1)]);
add("comments bad key", "getComments", { key: "x", cursor: "1" }, []);
add("comments not connected", "getComments", { key: "ENG-7", cursor: "1", stored: null }, []);

const types = get("/issuetypes", { issueTypes: [{ id: "5", name: "Sub-task", subtask: true }, { id: "1", name: "Bug" }, { id: "3", name: "Task" }] });
const people = get("/user/assignable/search", [JULIUS, THEO]);
const last = get("/user/assignable/search", []);
const made = post("/rest/api/3/issue", { id: "1", key: "ENG-9" });
const create = { title: "New \"one\"", body: "Hello **there**", labels: [], assignees: [] };
add("create", "create", { ...create, labels: [" bug ", "ux"], assignees: ["THEO@acme.test"] }, [types, people, last, made]);
add("create bare", "create", { ...create, body: " \n ", scope: "eng" }, [types, made]);
add("create by name past the pages", "create", { ...create, assignees: [" mara "] }, [types, last, get("/user/search", [THEO, user("acc_mara", "Mara")]), made]);
add("create by id past the pages", "create", { ...create, assignees: ["acc_z"] }, [types, last, get("/user/search", []), get("accountId=acc_z", [user("acc_z", "Zed")]), get("accountId=acc_z", []), made]);
add("create unknown assignee", "create", { ...create, assignees: ["ghost"] }, [types, people, last, get("/user/search", [THEO]), get("accountId=ghost", [])]);
add("create unknown spaced assignee", "create", { ...create, assignees: ["a ghost"] }, [types, last, get("/user/search", [])]);
add("create two assignees", "create", { ...create, assignees: ["a", "b"] }, [types]);
add("create spaced label", "create", { ...create, labels: ["ok", "not ok"] }, [types]);
add("create without a Task", "create", create, [get("/issuetypes", { issueTypes: [{ id: "5", name: "Sub-task", subtask: true }, { id: "1", name: "Bug", subtask: false }] }), made]);
add("create without types", "create", create, [get("/issuetypes", { issueTypes: [{ id: "5", name: "Sub-task", subtask: true }] })]);
add("create in an odd project", "create", { ...create, scope: "a b/ç" }, [types, made]);
add("create refused", "create", create, [types, { ...made, status: 400, body: { errorMessages: [], errors: { customfield_1: "Team is required." } } }]);
add("create not connected", "create", { ...create, stored: null }, []);

const plain = get("fields=project", issue("ENG-7"));
const desk = get("fields=project", { fields: { project: { key: "ENG", projectTypeKey: "service_desk" } } });
const said = post("/comment", {});
add("comment", "comment", { key: "eng-7", body: "Looking `at` it" }, [plain, said]);
add("comment empty", "comment", { key: "ENG-7", body: "" }, [plain, said]);
add("comment public outside a desk", "comment", { key: "ENG-7", body: "x", audience: "public" }, [plain, said]);
add("comment internal outside a desk", "comment", { key: "ENG-7", body: "x", audience: "internal" }, [plain]);
for (const audience of [undefined, "public", "internal"]) add(`service desk comment ${audience}`, "comment", { key: "ENG-7", body: "x", audience }, [desk, said]);
add("comment without a project", "comment", { key: "ENG-7", body: "x" }, [get("fields=project", { fields: {} }), said]);
add("comment answered with text", "comment", { key: "ENG-7", body: "x" }, [plain, post("/comment", "ok")]);
add("comment other project", "comment", { key: "OPS-1", body: "x" }, []);
add("comment bad key", "comment", { key: "x", body: "x" }, []);

const put = on("PUT", "/issue/ENG-7", undefined, none);
const readable = get("/issue/ENG-7?", issue("ENG-7", { description: doc(p("old")) }));
add("update everything", "update", { key: "ENG-7", title: "T", body: "# New", labels: ["a", " b "], assignees: ["theo"] }, [readable, people, last, put]);
add("update clears", "update", { key: "ENG-7", title: "", body: "", labels: [], assignees: [] }, [readable, put]);
add("update unassign", "update", { key: "ENG-7", title: "Renamed", assignees: [] }, [put]);
add("update unwritable", "update", { key: "ENG-7", body: "new" }, [get("/issue/ENG-7?", issue("ENG-7", { description: doc({ type: "mediaSingle", content: [] }) }))]);
add("update two assignees", "update", { key: "ENG-7", assignees: ["a", "b"] }, []);
add("update spaced label", "update", { key: "ENG-7", labels: ["a b"] }, []);
add("update other project", "update", { key: "OPS-7", title: "x" }, []);
add("update refused", "update", { key: "ENG-7", title: "x" }, [{ ...put, status: 400, body: { errors: { summary: "Too long" } } }]);
add("update not connected", "update", { key: "ENG-7", title: "x", stored: null }, []);

const moving = (more) => get("/issue/ENG-7?", issue("ENG-7", {}, { transitions: more }));
const moved = post("/transitions", undefined, none);
add("set state", "setState", { key: "eng-7", state: "Done" }, [moving([transitions[0], transitions[2]]), moved]);
add("set state already there", "setState", { key: "ENG-7", state: "In Progress" }, [moving([transitions[0]])]);
add("set state by the move's name", "setState", { key: "ENG-7", state: "Finish" }, [moving([transitions[0], { id: "9", name: "Cancel", to: DONE }]), moved]);
add("set state ambiguous", "setState", { key: "ENG-7", state: "Done" }, [moving([transitions[0], { id: "9", name: "Cancel", to: DONE }])]);
add("set state without a move", "setState", { key: "ENG-7", state: "To Do" }, [moving([transitions[0]])]);
add("set state without transitions", "setState", { key: "ENG-7", state: "To Do" }, [get("/issue/ENG-7?", issue("ENG-7"))]);
add("set state other project", "setState", { key: "OPS-1", state: "Done" }, []);
add("set state refused", "setState", { key: "ENG-7", state: "Done" }, [moving([transitions[0]]), { ...moved, status: 409, body: { errorMessages: ["Conflict"] } }]);

const labels = (n, from = 0) => ({ values: Array.from({ length: n }, (_, i) => `l${from + i}`) });
add("candidates", "listCandidates", {}, [get("/rest/api/3/label", { values: ["bug", " ", "ux"] }), get("/user/assignable/search", [JULIUS, APP, BARE]), last], both);
add("candidates paged", "listCandidates", {}, [get("label?startAt=0", labels(100)), get("label?startAt=100", labels(1, 100)), people, last], both);
add("candidates truncated labels", "listCandidates", {}, [{ ...get("/rest/api/3/label", labels(100)), repeat: true }, last], both);
add("candidates truncated people", "listCandidates", { query: "th o" }, [{ ...people, repeat: true }]);
add("candidates search", "listCandidates", { query: "th&o" }, [people, last]);
add("candidates not connected", "listCandidates", { stored: null }, []);

// --- the document format ---
const T = (text, ...marks) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((m) => (typeof m === "string" ? { type: m } : m)) } : {}) });
const href = (h) => ({ type: "link", attrs: { href: h } });
const P = (...content) => ({ type: "paragraph", content });
const N = (type, attrs, ...content) => ({ type, ...(attrs ? { attrs } : {}), content });
const li = (...content) => N("listItem", null, ...content);
const samples = [
  null, "already text", 3, [], {}, { type: "doc" }, doc(), doc(p("one"), p(""), p("two")),
  doc(P(T("a*b_c_d _e_ é_ñ ٣_ _x [z] <b> & \\ ` ~ x"))), doc(P(T("# no\n> no\n- no\n+ no\n= no\n 1. no\n12) no\n1.no\r# x\u2028# y"))),
  doc(P(T(" lead ", "strong"), T("em", "em", "strong"), T(" ", "strike"), T("x", "strike", href("https://a.test/(b)\\c")), T("y", href("https://a.test/a b<c>")), T("co`de", "code", href("u")), T("`"), T("`", "code"), T(" a ", "code"), T("  ", "code"), T(" `` ", "code"))),
  doc(P(T("x", { type: "link" }), T("y", { type: "link", attrs: { href: 3 } }), T("z", "underline"), T("", "code"))),
  doc(P(N("hardBreak"), N("mention", { text: "@Theo" }), N("mention"), N("emoji", { shortName: ":x:" }), N("emoji", { text: "🎉", shortName: ":x:" }), N("emoji"), N("inlineCard", { url: "u" }), N("status", { text: "S" }), N("mediaInline"), N("odd", null, T("in")), N("inlineExtension"))),
  ...[1700000000000, "1700000000000", 0, null, "", "x", -1, 9e15, 1e13, 253402300800000, -62167219200001, 1.9, true].map((timestamp) => doc(P(N("date", { timestamp })))), doc(P(N("date"))),
  ...[1, 3, 9, 0, "2", null, -4, 2.7].map((level) => doc(N("heading", { level }, T("H #"), T("##")))), doc(N("heading", null, T("#"))),
  doc(N("bulletList", null, li(p("a"), p("b"), N("orderedList", { order: 3 }, li(p("c")), li(p("d")))), li(N("codeBlock", { language: "ts" }, T("x\n\ny"))), li(), li(P()), li(P(), p("after")))),
  doc(N("orderedList", { order: 9 }, li(p("a"), N("bulletList", null, li(p("b\nc")))), li(p("d"))), N("orderedList", { order: 0 }, li(p("a"))), N("orderedList", null, li(p("a"), N("orderedList", { order: 1 }, li(p("n")))))),
  doc(N("taskList", null, N("taskItem", { state: "DONE" }, T("a")), N("taskItem", { state: "TODO" }, T("b")), N("taskList", null, N("taskItem", null, T("c"))))),
  doc(N("codeBlock", null, T("```\nx\n````")), N("codeBlock", { language: "" })), doc(N("blockquote", null, p("a"), P(), p("b\nc")), N("panel", { panelType: "info" }, p("p"))),
  doc({ type: "rule" }, N("expand", { title: "T" }, p("x")), N("expand", { title: "" }, p("x")), N("nestedExpand", { title: "T" })),
  doc(N("table", null, N("tableRow", null, N("tableHeader", { colspan: 2 }, p("a|b"))), N("tableRow", null, N("tableCell", null, p("1"), p("2")), N("tableCell", null, P(T("x"), N("hardBreak"), T("y"))), N("tableCell", null)))), doc(N("table")), doc(N("table", null, N("tableRow", null))),
  doc(N("mediaSingle", null, N("media")), N("mediaGroup"), N("blockCard", { url: "u" }), N("embedCard", { url: "v" }), N("blockCard"), { type: "text", text: "loose" }, { type: "unknown" }, N("layoutSection", null, N("layoutColumn", null, p("col")))),
  doc(null, 3, { text: "no type" }, p("kept")), doc({ type: "paragraph", content: null }),
  doc(N("tableCell", { colspan: "2" }, p("x"))), doc(N("tableCell", { colspan: 1, rowspan: null }, p("x"))), doc(N("tableCell", null, N("bulletList"))), doc(N("tableCell", null, P(N("hardBreak")))),
  doc(P(T("x", "subsup"))), doc({ ...p("x"), marks: [{ type: "alignment" }] }), ...["extension", "bodiedExtension", "layoutSection", "decisionList", "embedCard", "media"].map((t) => doc(N(t))),
];
add("read documents", "adfToMarkdown", { documents: samples });

const roundTrip = [
  "# Crash on launch", "Opens **then** *dies* with `EPIPE`, see [the log](https://logs.test/1).", "- first\n- second\n  1. nested", "```ts\nconst a = 1;\n```", "> quoted",
  "- [x] shipped\n- [ ] review", "## Release \\#", "Line one\\\nline two, [go](https://a.test/a\\)b) and [docs](<https://a.test/a\\\\) b>)", "- first\n\n  second\n\n  2. third",
  "| a | b |\n| --- | --- |\n| 1 | 2 |", "---", String.raw`Typed \*stars\*, \_under\_ but snake_case, \~\~gone\~\~, \[box\] \<b> \& a \\ \`tick\``,
  "\\# heading\n\\> quote\n\\- list\n\\+ list\n1\\. list\n2\\) list\n\\=== setext", "Run ``a ` b`` or `` `edge` `` or `  padded  `.", "````md\n```\nnested\n```\n````",
];
const written = [
  roundTrip.join("\n\n"), ...roundTrip, "", " ", "\n\n", "a\nb  \nc\\\nd", "a\r\nb\r\n\r\nc", "**a *b* ~~c~~ `d`** __e__ _f_ ~g~ ***h***", "**a **b** c**", "[**b** `c`](u \"t\") [x][r] [r][] [r] [no][q]\n\n[r]: https://r.test 't'\n[R]: other",
  "![alt *em*](i.png) ![](i.png) ![a][r] [![in](a.png)](b)\n\n[r]: <u v>", "<https://a.test> <a@b.test> https://a.test/x. www.a.test, a@b.test", "a <b>c</b> <!-- d --> &amp; &copy; &#35; &nope; \\& \\q",
  "<div>\nhi *x*\n</div>\n\nafter", "<!-- c -->\ntext", "Title\n===\n\nSub\n---", "####### seven\n###### six ######\n#\n#nope", "    indented\n\n      more\n\nend", "```\nopen", "~~~ js title=\"x\"\na\n~~~", "``` c\\+\\+ &amp;\nx\n```", "```\n\n```",
  "> a\n> > b\n> # h\n> - x\n>   - y\n>\n> ---\n> | a |\n> | - |\n> | b |", "> - [x] a\n\n- # h\n- > q\n- ```\n  c\n  ```\n- | a | b |\n  | - | - |\n  | c |\n- ---\n-\n- <b>x</b>",
  "3. c\n4. d\n\n1) x\n\n0. z", "* a\n+ b\n- c", "- a\n\n- b\n- c\n\n  d", "- [ ] a\n- b\n- [X] c\n  - [x] d", "- [x] a\n- [ ] b\n\n  more", "- [x]\n- [ ] ", "- [x] **a** b\n\n\n  - z", "1. [x] a\n2. [ ] b", "text\n- [x] a\n- [ ] é🎉\n- [ ] c", "  - [x] a\n  - [ ] b\n\n* [ ] other",
  "| a | b | c |\n|:-|:-:|-:|\n| 1 | 2 |\n| 1 | 2 | 3 | 4 |\n| `a|b` | a\\|b | **c** |\ntail", "a | b\n-- | -\nc | d", "| a |\n| - |", "| a |\n|---|---|", "Note[^1] and[^b] and [^c].\n\n[^1]: First *note*\n    more\n\n    second\n[^b]: B\n\nafter", "a `[^1]`\n\n[^1]: x",
  "- a\n  text\nlazy\n\npara", "a\n***\nb\n___", "\ttab\n\n- \ttabbed", "a\u00a0b\u2028c", "* * *\n- - -", "[a](<b> 'c') [a]( b ) [a](b\\)) [a](b(c)) [a](b c)", "a*b*c a_b_c *a *b* c*", "`a\nb` `` ` `` ` a ` `  `", "http://a.test/(x) (http://a.test/y) http://a.test/&amp; https://x", "~~~~a~~~~ ~~b~ ~~ c ~~", "\u0000nul", "# a [b](c) `d`\\\ne",
];
written.forEach((text, i) => add(`write document ${i}`, "markdownToAdf", { documents: [text] }));

console.log(JSON.stringify(cases, null, 1));
