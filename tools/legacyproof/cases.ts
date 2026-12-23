// The V1 databases `compare.ts` imports with both servers, and what each run does with them.
import type * as NodeSqlite from "node:sqlite";

export type Step =
  | { readonly op: "pending" | "reconcile" | "importPending" | "restart" }
  | { readonly op: "ensure"; readonly thread: string }
  | { readonly op: "sql"; readonly sql: string }
  /** A domain event as JSON, written through the event sink. */
  | { readonly op: "event"; readonly event: Record<string, unknown> };

export interface Case {
  readonly name: string;
  /** The V1 migration the database stopped at. */
  readonly level: number;
  readonly seed: (v1: V1) => void;
  readonly steps: ReadonlyArray<Step>;
}

type Cell = string | number | null;
export type V1 = ReturnType<typeof v1Of>;
export const v1Of = (db: NodeSqlite.DatabaseSync) => {
  const insert = (table: string, row: Record<string, Cell>) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...Object.values(row));
  };
  return {
    db,
    insert,
    project: (id: string, root = `/tmp/${id.replaceAll(":", "-")}`) =>
      insert("projection_projects", { project_id: id, title: "Legacy project", workspace_root: root, scripts_json: "[]", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-04T00:00:00.000Z" }),
    thread: (id: string, project: string, row: Record<string, Cell> = {}) =>
      insert("projection_threads", {
        thread_id: id, project_id: project, title: "Legacy thread", model_selection_json: '{"instanceId":"codex","model":"gpt-5.4"}',
        runtime_mode: "full-access", interaction_mode: "default", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-04T00:00:00.000Z", ...row,
      }),
    message: (id: string, thread: string, role: string, text: string, at: string, row: Record<string, Cell> = {}) =>
      insert("projection_thread_messages", { message_id: id, thread_id: thread, role, text, attachments_json: "[]", is_streaming: 0, created_at: at, updated_at: at, ...row }),
    link: (thread: string, number: number, row: Record<string, Cell> = {}) =>
      insert("projection_thread_pull_requests", {
        thread_id: thread, host: "github.com", repository: "pingdotgg/t3code", number, url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "manual",
        linked_at: "2026-01-04T00:00:00.000Z", snapshot_json: null, stack_json: null, ...row,
      }),
  };
};

const all: Step[] = [{ op: "pending" }, { op: "reconcile" }, { op: "pending" }, { op: "importPending" }, { op: "pending" }];
/** Everything once more, in the same process and after a restart: nothing may change. */
const again: Step[] = [{ op: "reconcile" }, { op: "importPending" }, { op: "restart" }, { op: "pending" }, { op: "reconcile" }, { op: "importPending" }];
const prJson = (project: string, number: number, repository = "pingdotgg/t3code", host = "github.com") =>
  JSON.stringify({ projectId: project, repository, number, url: `https://${host}/${repository}/pull/${number}` });
const snapshot = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ state: "open", title: "Second PR", headBranch: "feature-two", baseBranch: "main", isDraft: false, updatedAt: "2026-01-03T00:00:00.000Z", syncedAt: "2026-01-03T00:00:00.000Z", ...over });
const day = (n: number, hour = 1) => new Date(Date.UTC(2026, 0, n, hour)).toISOString();
const context = JSON.stringify({ version: 1, records: [{ version: 1, contextId: "ctx_1", kind: "skill", label: "$test", name: "test" }] });
const removeKeys = (thread: string, ...keys: string[]): Step => ({
  op: "sql",
  sql: `UPDATE orchestration_v2_projection_threads SET payload_json = json_remove(payload_json, ${keys.map((k) => `'$.${k}'`).join(", ")}) WHERE thread_id = '${thread}'`,
});
const thread = (id: string, project: string, over: Record<string, unknown> = {}) => ({
  createdBy: "system", creationSource: "server", id, projectId: project, title: "V2 title", providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null, historyOrigin: "v1_import",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z", archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null, ...over,
});
const threadEvent = (id: string, type: string, payload: Record<string, unknown>, at = "2026-01-05T00:00:00.000Z"): Step => ({
  op: "event",
  event: { id, type, threadId: payload["id"], providerInstanceId: "codex", occurredAt: at, payload },
});

// LegacyV1ThreadImporter.test.ts: "imports lightweight shells, hydrates transcripts, and remains idempotent"
const importerTest: Case = {
  name: "importer-test", level: 54,
  seed: (v) => {
    const id = "thread:legacy-import", p = "project:legacy-import";
    v.project(p);
    v.thread(id, p, { title: "Migrated conversation", branch: " main ", worktree_path: " /tmp/legacy-project ", unsettled_at: "2026-01-03T12:00:00.000Z", snoozed_until: "2026-02-01T00:00:00.000Z",
      snoozed_at: "2026-01-04T00:00:00.000Z", pinned_at: "2026-01-02T00:00:00.000Z", pin_order_key: "m", linked_pull_request_json: prJson(p, 9000) });
    v.message("message:legacy:1", id, "user", "First question", day(1), { context_json: context });
    v.message("message:legacy:2", id, "assistant", "First answer", day(2), { context_json: "{broken-json" });
    v.message("message:legacy:3", id, "user", "Follow-up question", day(3), { context_json: '{"version":2,"records":[]}' });
    v.message("message:legacy:4", id, "assistant", "Partial answer", day(4), { context_json: context, is_streaming: 1 });
    v.link(id, 9002, { source: "created", linked_at: "2026-01-03T00:00:00.000Z", snapshot_json: snapshot() });
    v.link(id, 9003);
  },
  steps: [
    { op: "pending" }, { op: "reconcile" }, { op: "pending" },
    threadEvent("event:rename", "thread.metadata-updated", thread("thread:legacy-import", "project:legacy-import", { title: "Renamed after shell import", runtimeMode: "approval-required", interactionMode: "plan",
      archivedAt: "2026-01-05T00:00:00.000Z", settledOverride: "settled", settledAt: "2026-01-05T00:00:00.000Z" })),
    { op: "importPending" }, { op: "pending" },
    threadEvent("event:unpin", "thread.unpinned", thread("thread:legacy-import", "project:legacy-import", { pinnedAt: null, pinOrderKey: null })),
    removeKeys("thread:legacy-import", "snoozedUntil", "snoozedAt", "unsettledAt", "linkedPullRequest", "pullRequests"),
    { op: "reconcile" }, { op: "reconcile" }, { op: "ensure", thread: "thread:legacy-import" }, ...again,
  ],
};

// "repairs newly added metadata after an earlier metadata repair"
const repairTest: Case = {
  name: "repair-test", level: 54,
  seed: (v) => {
    const p = "project:up";
    v.project(p);
    v.thread("thread:up", p, { title: "Original v1 title", updated_at: day(1, 0), pinned_at: "2026-01-02T00:00:00.000Z", pin_order_key: "m", linked_pull_request_json: prJson(p, 9000), branch_pull_request_json: prJson(p, 9001), active_order_key: "az" });
  },
  steps: [
    { op: "reconcile" },
    threadEvent("migration:v1:thread:thread:up:metadata-repair", "thread.metadata-updated", thread("thread:up", "project:up", { title: "Renamed in v2", pinnedAt: null, autoSettleDisabledAt: null, pinOrderKey: null, linkedPullRequest: null,
      pullRequests: [], unsettledAt: null, snoozedUntil: null, snoozedAt: null })),
    { op: "reconcile" }, ...again,
  ],
};

const REPAIRED = ["pinnedAt", "autoSettleDisabledAt", "pinOrderKey", "snoozedUntil", "snoozedAt", "unsettledAt", "linkedPullRequest", "pullRequests", "branchPullRequest", "activeOrderKey"];
const repairs: Case = {
  name: "repairs", level: 54,
  seed: (v) => {
    const p = "project:r";
    v.project(p);
    const full = { pinned_at: day(2), auto_settle_disabled_at: day(3), pin_order_key: "k", snoozed_until: day(9), snoozed_at: day(4), unsettled_at: day(5), linked_pull_request_json: prJson(p, 1), branch_pull_request_json: prJson(p, 2), active_order_key: "o" };
    for (const key of [...REPAIRED, "all", "none", "broken", "unlinked", "relinked", "nolinks"]) v.thread(`t:${key}`, p, full);
    for (const id of ["t:pullRequests", "t:all", "t:unlinked"]) v.link(id, 7);
  },
  steps: [
    { op: "reconcile" }, { op: "importPending" },
    ...REPAIRED.map((key) => removeKeys(`t:${key}`, key)),
    removeKeys("t:all", ...REPAIRED),
    removeKeys("t:broken", "title", "pinnedAt"),
    // An explicit null link means it was unlinked; an own link without a list wins over V1's only when V1 has none.
    { op: "sql", sql: "UPDATE orchestration_v2_projection_threads SET payload_json = json_set(json_remove(payload_json, '$.pullRequests'), '$.linkedPullRequest', json('null')) WHERE thread_id = 't:unlinked'" },
    { op: "sql", sql: "UPDATE orchestration_v2_projection_threads SET payload_json = json_set(json_remove(payload_json, '$.pullRequests'), '$.linkedPullRequest.number', 44) WHERE thread_id = 't:relinked'" },
    { op: "sql", sql: "UPDATE projection_threads SET linked_pull_request_json = NULL WHERE thread_id = 't:nolinks'" },
    removeKeys("t:nolinks", "pullRequests"),
    { op: "reconcile" }, ...again,
  ],
};

const malformed = "2026-07-13T14:13:00.3NZ";
const badTimes: Case = {
  name: "malformed-times", level: 54,
  seed: (v) => {
    const p = "project:m";
    v.project(p);
    v.thread("thread:malformed", p, { created_at: "2026-07-13T14:00:00.000Z", updated_at: malformed, archived_at: malformed });
    v.message("message:malformed", "thread:malformed", "user", "Question", malformed, { updated_at: "2026-07-13T14:13:00.000Z" });
    v.thread("t:created", p, { created_at: malformed });
    v.thread("t:both", p, { created_at: malformed, updated_at: "" });
    for (const column of ["archived_at", "settled_at", "unsettled_at", "snoozed_until", "snoozed_at", "pinned_at", "auto_settle_disabled_at", "deleted_at"]) {
      v.thread(`t:bad:${column}`, p, { [column]: "not a date" });
      v.thread(`t:good:${column}`, p, { [column]: day(8) });
    }
    v.message("m:both", "t:both", "assistant", "No times", malformed, { updated_at: "x" });
    v.message("m:updated", "t:both", "user", "No update", day(3), { updated_at: "x" });
    TIMES.forEach((time, i) => v.thread(`t:time:${String(i).padStart(3, "0")}`, p, { created_at: time, pinned_at: time }));
  },
  steps: [...all, ...again],
};
/** Texts `new Date` reads, or does not, in ways a stored time could plausibly be broken. */
export const TIMES = [
  "2026-01-02", "2026-01", "2026", "2026-1-2", "2026-01-02 03:04:05", "2026-01-02T03:04", "2026-01-02T03:04:05", "2026-01-02T03:04:05.1Z", "2026-01-02T03:04:05.123456789Z", "2026-01-02T03:04:05+02:30",
  "2026-01-02T03:04:05-0800", "2026-01-02t03:04:05z", " 2026-01-02T03:04:05Z ", "2026-01-02T24:00:00Z", "2026-01-02T25:00:00Z", "2026-02-30T00:00:00Z", "2026-02-30", "2026-13-01", "2026/01/02 03:04", "01/02/2026",
  "Fri, 02 Jan 2026 03:04:05 GMT", "Fri Jan 02 2026 03:04:05 GMT+0200 (CEST)", "Jan 2, 2026", "2 January 2026 3:04 PM", "2026-01-02 03:04:05.678 +0000 UTC", "2026-01-02T03:04:05.678Z[UTC]", "1767323045000", "1767323045", "+002026-01-02T00:00:00.000Z",
  "-000001-01-01T00:00:00Z", "-000000-01-01T00:00:00Z", "99999-01-01", "12:34", "null", "undefined", "Invalid Date", "0", "0000-01-01T00:00:00Z", "2026-01-02T03:04:60Z", "2026-01-02T03:60:00Z", "2026-01-02T3:04:05Z", "2026-01-02T03:04:05 Z", "2026-01-02T03:04:05,678Z",
  "2026-01-02T03:04:05.Z", "20260102T030405Z", "2026-01-02 3:04:05 EST", "2026-01-02 15:04 pm", "2026-01-02 3 pm", "\u22122026-01-02",
  "Jan 2, 2026 3:04 PM UTC", "Jan 2, 2026 3:04 PM", "Fri Jan 02 2026 03:04:05 GMT+0200 (CEST)", "123456789 1", "not a date",
];

const background: Case = {
  name: "background", level: 54,
  seed: (v) => {
    v.project("project:background");
    for (const id of ["thread:first", "thread:later"]) {
      v.thread(id, "project:background", { updated_at: day(1, 0) });
      v.message(`${id}:old`, id, "user", "Old question", day(1));
      v.message(`${id}:latest`, id, "user", "Latest question", day(2));
    }
  },
  steps: [
    { op: "reconcile" },
    { op: "sql", sql: "CREATE TRIGGER broken BEFORE INSERT ON orchestration_events WHEN NEW.event_id = 'migration:v1:message:thread:first:old' BEGIN SELECT RAISE(ABORT, 'injected'); END" },
    { op: "importPending" }, { op: "pending" }, { op: "ensure", thread: "thread:first" }, { op: "restart" }, { op: "pending" }, { op: "importPending" },
    { op: "sql", sql: "DROP TRIGGER broken" },
    { op: "ensure", thread: "thread:first" }, { op: "pending" }, { op: "ensure", thread: "thread:first" }, { op: "ensure", thread: "nobody" }, ...again,
  ],
};

// LegacyV1Cutover.integration.test.ts, up to the turn that needs a provider.
const cutover: Case = {
  name: "cutover", level: 49,
  seed: (v) => {
    const p = "project:cutover";
    v.db.exec("UPDATE effect_sql_migrations SET name = 'ThreadSummaryTimeline' WHERE migration_id = 41; CREATE TABLE thread_summary_timeline_entries (entry_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL)");
    v.project(p);
    const t = (name: string, row: Record<string, Cell>, texts: ReadonlyArray<readonly [string, string, Record<string, Cell>?]>) => {
      v.thread(`thread:cutover:${name}`, p, { title: `${name} conversation`, branch: "main", ...row });
      texts.forEach(([role, text, over], i) => v.message(`message:cutover:${name}:${i + 1}`, `thread:cutover:${name}`, role, text, day(i + 1, 3), over));
    };
    const filler = "history detail ".repeat(800);
    t("active", { linked_pull_request_json: prJson(p, 9100) }, [["user", "First question"], ["assistant", "First answer", { attachments_json: '[{"type":"image","id":"att-1","name":"shot.png","mimeType":"image/png","sizeBytes":1234}]' }], ["user", "Follow-up question"], ["assistant", "Final answer"]]);
    t("archived", { archived_at: day(6) }, [["user", "q"], ["assistant", "a"]]);
    t("pinned", { pinned_at: day(3), pin_order_key: "a0" }, [["user", "q"], ["assistant", "a"]]);
    t("snoozed", { snoozed_at: day(8), snoozed_until: "2026-02-01T00:00:00.000Z" }, [["user", "q"], ["assistant", "one"], ["assistant", "two"]]);
    t("deleted", { deleted_at: day(9) }, [["user", "q"], ["assistant", "a"]]);
    t("interrupted", {}, [["user", "q"], ["assistant", "Partial answer", { is_streaming: 1 }]]);
    t("long", { worktree_path: "/tmp/workspace" }, [["user", `EARLIEST ${filler}`], ["assistant", `${filler} middle`], ["user", `${filler} middle`], ["assistant", `${filler} LATEST`]]);
  },
  steps: [
    { op: "pending" }, { op: "reconcile" }, { op: "reconcile" },
    ...["active", "archived", "pinned", "deleted", "interrupted", "long", "active"].map((n): Step => ({ op: "ensure", thread: `thread:cutover:${n}` })),
    { op: "sql", sql: "CREATE TRIGGER fail_snoozed BEFORE INSERT ON orchestration_events WHEN NEW.event_id = 'migration:v1:message:message:cutover:snoozed:2' BEGIN SELECT RAISE(ABORT, 'injected cutover hydration failure'); END" },
    { op: "ensure", thread: "thread:cutover:snoozed" }, { op: "pending" }, { op: "restart" }, { op: "pending" }, { op: "reconcile" },
    { op: "sql", sql: "DROP TRIGGER fail_snoozed" }, { op: "ensure", thread: "thread:cutover:snoozed" }, { op: "pending" }, ...again,
  ],
};

const fields: Case = {
  name: "fields", level: 54,
  seed: (v) => {
    const p = "project:f";
    v.project(p);
    let n = 0;
    const each = (column: string, values: ReadonlyArray<Cell>) => { for (const value of values) v.thread(`t:${column}:${n++}`, p, { [column]: value }); };
    each("title", ["", "   ", "\u00a0\n", " padded ", "Ünïcödé 🚀", 'quo"te\\ \u2028 \u0007', "x".repeat(5000)]);
    each("runtime_mode", ["approval-required", "auto-accept-edits", "auto", "full-access", "yolo", ""]);
    each("interaction_mode", ["plan", "default", "chat", ""]);
    each("settled_override", ["settled", "active", "1", "", null]);
    each("branch", ["", "  ", " main ", "\u00a0feature\u00a0", null]);
    each("worktree_path", ["", " /tmp/x ", null]);
    each("pin_order_key", ["", " a ", null]);
    each("active_order_key", ["", " a ", null]);
    each("model_selection_json", [
      null, "", "{", "null", "[]", "{}", '{"instanceId":"codex"}', '{"model":"gpt-5.4"}', '{"provider":"claudeAgent","model":"claude-opus-5-5"}', '{"provider":7,"model":"x"}', '{"instanceId":"","model":"x"}', '{"instanceId":" codex_2 ","model":" gpt "}',
      '{"instanceId":"bad instance!","model":"x"}', '{"instanceId":"codex","model":""}', '{"instanceId":"codex","model":"m","options":null}', '{"instanceId":"codex","model":"m","options":{"reasoningEffort":"high","fastMode":true}}',
      '{"instanceId":"codex","model":"m","options":[{"id":"reasoningEffort","value":"high"},{"id":"fastMode","value":false}]}', '{"instanceId":"codex","model":"m","options":[{"id":"x"}]}', '{"instanceId":"codex","model":"m","options":"high"}',
      '{"instanceId":"codex","model":"m","extra":1}', '{"instanceId":"codex","model":"a","model":"b"}',
    ]);
    v.thread("t:everything", p, { title: "All", branch: "b", worktree_path: "/w", archived_at: day(2), settled_override: "settled", settled_at: day(3), unsettled_at: day(4), snoozed_until: day(5), snoozed_at: day(6), pinned_at: day(7),
      auto_settle_disabled_at: day(8), pin_order_key: "p", active_order_key: "q", deleted_at: day(9), linked_pull_request_json: prJson(p, 5), branch_pull_request_json: prJson(p, 6) });
    v.thread("t:project-gone", "project:gone");
    v.thread("t:ünï 🚀", p);
  },
  steps: [...all, ...again],
};

const links: Case = {
  name: "pull-requests", level: 54,
  seed: (v) => {
    const p = "project:pr";
    v.project(p);
    const one = (id: string, row: Record<string, Cell>, linked: Cell = null, branch: Cell = null) => {
      v.thread(id, p, { linked_pull_request_json: linked, branch_pull_request_json: branch });
      if (Object.keys(row).length > 0) v.link(id, 10, row);
    };
    const stack = JSON.stringify({ id: "s1", number: 3, baseBranch: "main", layers: [{ number: 10, headBranch: "a", state: "open", isDraft: false }, { number: 11, headBranch: "b", state: "merged", isDraft: true }] });
    for (const source of ["manual", "created", "agent", "stack", "stack-dismissed", "other"]) one(`t:source:${source}`, { source });
    one("t:snapshot", { snapshot_json: snapshot() });
    one("t:snapshot:merged", { snapshot_json: snapshot({ state: "merged", mergedAt: day(3), closedAt: null, author: "x", unknown: 1 }) });
    one("t:snapshot:null", { snapshot_json: "null", stack_json: "null" });
    one("t:snapshot:shape", { snapshot_json: '{"state":"open"}' });
    one("t:snapshot:title", { snapshot_json: snapshot({ title: " padded " }) });
    one("t:stack", { stack_json: stack });
    one("t:stack:shape", { stack_json: '{"id":7}' });
    one("t:linked-at", { linked_at: "yesterday" });
    one("t:url", { url: "" });
    one("t:number", { number: -1 });
    one("t:legacy:same", {}, prJson(p, 10));
    one("t:legacy:duplicate", { source: "agent" }, prJson(p, 10));
    one("t:legacy:case", { source: "agent" }, prJson(p, 10, "PingDotGG/T3Code"));
    one("t:legacy:host", { source: "agent" }, prJson(p, 10, "pingdotgg/t3code", "www.github.com"));
    one("t:legacy:other", { source: "agent" }, prJson(p, 11));
    one("t:legacy:gitlab", {}, JSON.stringify({ projectId: p, repository: "group/sub/repo", number: 4, url: "https://gitlab.com/group/sub/repo/-/merge_requests/4" }));
    one("t:legacy:selfhosted", {}, JSON.stringify({ projectId: p, repository: "org/repo", number: 4, url: "https://git.example.com:8443/org/repo/pull/4" }));
    one("t:legacy:azure", {}, JSON.stringify({ projectId: p, repository: "org/proj/repo", number: 4, url: "https://dev.azure.com/org/proj/_git/repo/pullrequest/4" }));
    one("t:legacy:bitbucket", {}, JSON.stringify({ projectId: p, repository: "org/repo", number: 4, url: "https://bitbucket.org/org/repo/pull-requests/4" }));
    one("t:legacy:nourl", {}, JSON.stringify({ projectId: p, repository: "org/repo", number: 4, url: "not a url" }));
    one("t:legacy:padded", {}, JSON.stringify({ projectId: ` ${p} `, repository: " pingdotgg/t3code ", number: 12, url: " https://github.com/pingdotgg/t3code/pull/12 " }));
    for (const [i, bad] of ["", "{", "null", "[]", "{}", '{"projectId":"p","repository":"","number":1,"url":"u"}', '{"projectId":"p","repository":"r","number":0,"url":"u"}', '{"projectId":"p","repository":"r","number":1.5,"url":"u"}', '{"projectId":"p","repository":"r","number":"1","url":"u"}'].entries())
      one(`t:bad:${i}`, {}, bad, bad);
    one("t:branch", {}, null, prJson(p, 77));
    v.thread("t:many", p, { linked_pull_request_json: prJson(p, 9000) });
    for (const n of [30, 9, 200]) v.link("t:many", n, { linked_at: day(n % 7 + 1), snapshot_json: n === 9 ? snapshot({ isDraft: true, updatedAt: null }) : null });
    v.link("t:many", 9, { host: "gitlab.com", repository: "a/b", url: "https://gitlab.com/a/b/-/merge_requests/9" });
  },
  steps: [...all, ...again],
};

const badLink: Case = {
  name: "pull-request-json-broken", level: 54,
  seed: (v) => { v.project("p"); v.thread("t:a", "p"); v.thread("t:b", "p", { created_at: day(2) }); v.link("t:b", 1, { snapshot_json: "{" }); },
  steps: [{ op: "pending" }, { op: "reconcile" }, { op: "pending" }, { op: "sql", sql: "UPDATE projection_thread_pull_requests SET snapshot_json = NULL" }, ...all],
};

const messages: Case = {
  name: "messages", level: 54,
  seed: (v) => {
    const p = "project:msg";
    v.project(p);
    const attach = (...items: unknown[]) => JSON.stringify(items);
    const image = { type: "image", id: "att-1", name: "shot.png", mimeType: "image/png", sizeBytes: 1234 };
    const file = { type: "file", id: "att-2", name: "notes.pdf", mimeType: "application/pdf", sizeBytes: 99 };
    v.thread("t:kinds", p);
    const rows: ReadonlyArray<readonly [string, Record<string, Cell>]> = [
      ["user", { attachments_json: null }], ["user", { attachments_json: attach(image) }], ["user", { attachments_json: attach(image, file) }], ["user", { attachments_json: attach(image, { type: "nope" }) }],
      ["user", { attachments_json: "{" }], ["user", { attachments_json: "{}" }], ["user", { attachments_json: "" }], ["user", { attachments_json: attach({ ...image, id: "" }) }], ["user", { attachments_json: attach({ ...image, sizeBytes: -1 }) }],
      ["user", { attachments_json: attach({ ...image, name: " padded.png ", extra: true }) }], ["assistant", { attachments_json: attach(image) }], ["assistant", { is_streaming: 1 }], ["user", { is_streaming: 1 }], ["assistant", { is_streaming: 2 }],
      ["user", { context_json: context }], ["user", { context_json: "" }], ["user", { context_json: "[]" }], ["user", { context_json: '{"version":1,"records":[]}' }], ["user", { context_json: '{"version":1,"records":[{"kind":"future","version":1,"contextId":"c","label":"L","payload":{"a":[1,2.5]}},{"kind":"skill"}]}' }],
      ["user", { context_json: '{"version":1,"records":[{"version":1,"contextId":"a","kind":"skill","label":"x","name":"x"},{"version":1,"contextId":"a","kind":"skill","label":"y","name":"y"}]}' }], ["assistant", { context_json: context }],
      ["system", {}], ["tool", {}], ["user", { updated_at: day(20) }], ["user", { turn_id: "turn-1" }],
    ];
    rows.forEach(([role, over], i) => v.message(`m:kind:${String(i).padStart(2, "0")}`, "t:kinds", role, `Text ${i}`, day(1, 1), { created_at: new Date(Date.UTC(2026, 0, 2, 0, i)).toISOString(), ...over }));
    v.thread("t:texts", p);
    ["", " ", "line\r\nline\ttab", 'quo"te \\ / </script>', "\u2028\u2029\u007f\u0001", "🚀 é ﷽ 漢字", "a".repeat(200_000), "[T3 attachment] x", "/compact"].forEach((text, i) => v.message(`m:text:${i}`, "t:texts", i % 2 ? "assistant" : "user", text, day(i + 1)));
    v.thread("t:ties", p);
    for (const id of ["b", "a", "C", "é", "10", "9"]) v.message(`m:tie:${id}`, "t:ties", id === "a" ? "user" : "assistant", id, day(3));
    v.thread("t:assistant-only", p); v.message("m:ao:1", "t:assistant-only", "assistant", "one", day(1)); v.message("m:ao:2", "t:assistant-only", "assistant", "two", day(2));
    v.thread("t:user-only", p); v.message("m:uo:1", "t:user-only", "user", "one", day(1)); v.message("m:uo:2", "t:user-only", "user", "two", day(2));
    v.thread("t:system-only", p); v.message("m:so:1", "t:system-only", "system", "one", day(1));
    v.thread("t:empty", p);
    v.thread("t:old-user", p);
    for (let i = 0; i < 12; i++) v.message(`m:ou:${i}`, "t:old-user", i === 2 ? "user" : "assistant", `n${i}`, day(i + 1));
    v.message("m:orphan", "t:not-there", "user", "orphan", day(1));
    v.thread("t:long", p);
    for (let i = 0; i < 131; i++) v.message(`m:long:${i}`, "t:long", i % 3 ? "assistant" : "user", `Long ${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i * 7)).toISOString());
  },
  steps: [...all, ...again],
};

const batches: Case = {
  name: "batch-failure", level: 54,
  seed: (v) => { v.project("p"); v.thread("t", "p"); for (let i = 0; i < 160; i++) v.message(`m${String(i).padStart(3, "0")}`, "t", i % 2 ? "assistant" : "user", `Text ${i}`, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()); },
  steps: [
    { op: "reconcile" },
    { op: "sql", sql: "CREATE TRIGGER broken BEFORE INSERT ON orchestration_events WHEN NEW.event_id = 'migration:v1:turn-item:m120' BEGIN SELECT RAISE(ABORT, 'injected'); END" },
    { op: "ensure", thread: "t" }, { op: "importPending" }, { op: "sql", sql: "DROP TRIGGER broken" },
    // A message V1 still had when the shells came in, gone or added before the transcript does.
    { op: "sql", sql: "DELETE FROM projection_thread_messages WHERE message_id = 'm130'" },
    { op: "sql", sql: "INSERT INTO projection_thread_messages (message_id, thread_id, role, text, is_streaming, created_at, updated_at) VALUES ('m0005', 't', 'user', 'Late', 0, '2026-01-01T00:00:30.000Z', '2026-01-01T00:00:30.000Z')" },
    { op: "importPending" }, ...again,
  ],
};

const shellFailure: Case = {
  name: "shell-failure", level: 54,
  seed: (v) => { v.project("p"); for (const [i, id] of ["a", "b", "c"].entries()) { v.thread(`t:${id}`, "p", { created_at: day(i + 1) }); v.message(`m:${id}`, `t:${id}`, "user", id, day(i + 1)); } },
  steps: [
    { op: "sql", sql: "CREATE TRIGGER broken BEFORE INSERT ON orchestration_events WHEN NEW.event_id = 'migration:v1:thread:t:b:shell' BEGIN SELECT RAISE(ABORT, 'injected'); END" },
    { op: "pending" }, { op: "reconcile" }, { op: "pending" }, { op: "importPending" }, { op: "restart" }, { op: "sql", sql: "DROP TRIGGER broken" }, ...all, ...again,
  ],
};

const tableGone: Case = {
  name: "messages-unreadable", level: 54,
  seed: (v) => { v.project("p"); v.thread("t:a", "p"); v.message("m1", "t:a", "user", "one", day(1)); v.message("m2", "t:a", "user", "two", day(2)); v.thread("t:b", "p"); },
  steps: [
    { op: "reconcile" }, { op: "sql", sql: "ALTER TABLE projection_thread_messages RENAME TO projection_thread_messages_unavailable" },
    { op: "ensure", thread: "t:a" }, { op: "importPending" }, { op: "reconcile" },
    { op: "sql", sql: "ALTER TABLE projection_thread_messages_unavailable RENAME TO projection_thread_messages" }, { op: "ensure", thread: "t:a" }, ...again,
  ],
};

const mixed: Case = {
  name: "threads-v2-has", level: 54,
  seed: (v) => { v.project("p"); for (const id of ["t:v2", "t:gone", "t:v1"]) { v.thread(id, "p"); v.message(`m:${id}:1`, id, "user", "one", day(1)); v.message(`m:${id}:2`, id, "assistant", "two", day(2)); v.message(`m:${id}:3`, id, "assistant", "three", day(3)); } },
  steps: [
    threadEvent("event:v2", "thread.created", thread("t:v2", "p")), { op: "pending" }, { op: "reconcile" }, { op: "pending" }, { op: "ensure", thread: "t:v2" },
    { op: "sql", sql: "DELETE FROM projection_threads WHERE thread_id = 't:gone'" }, { op: "sql", sql: "DELETE FROM projection_thread_messages WHERE thread_id = 't:gone'" },
    { op: "importPending" }, { op: "pending" },
    // Maintenance prunes events the projections cover; the import record alone must keep the thread from coming back.
    { op: "sql", sql: "UPDATE orchestration_v2_legacy_imports SET transcript_imported_at = NULL WHERE thread_id = 't:v1'" }, { op: "restart" }, { op: "pending" }, { op: "ensure", thread: "t:v1" }, ...again,
  ],
};

/** Everything V1 kept that the importer leaves behind. */
const leftovers: Case = {
  name: "activities-turns-checkpoints", level: 54,
  seed: (v) => {
    v.project("p");
    v.thread("t", "p", { latest_turn_id: "turn-1" });
    v.message("m1", "t", "user", "Change it", day(1), { turn_id: "turn-1" });
    v.message("m2", "t", "assistant", "Changed", day(2), { turn_id: "turn-1" });
    v.insert("projection_thread_activities", { activity_id: "a1", thread_id: "t", turn_id: "turn-1", tone: "tool", kind: "tool.completed", summary: "Ran a command", payload_json: '{"command":"ls"}', created_at: day(1) });
    v.insert("projection_turns", { thread_id: "t", turn_id: "turn-1", pending_message_id: null, assistant_message_id: "m2", state: "completed", requested_at: day(1), started_at: day(1), completed_at: day(2), checkpoint_turn_count: 1,
      checkpoint_ref: "refs/t3/checkpoints/x/turn/1", checkpoint_status: "ready", checkpoint_files_json: '[{"path":"a.ts","kind":"modified","additions":1,"deletions":0}]' });
    v.insert("checkpoint_diff_blobs", { thread_id: "t", from_turn_count: 0, to_turn_count: 1, diff: "diff --git a/a.ts b/a.ts\n", created_at: day(2) });
    v.insert("projection_thread_sessions", { thread_id: "t", status: "ready", provider_name: "codex", updated_at: day(2) });
    v.insert("projection_thread_proposed_plans", { plan_id: "plan-1", thread_id: "t", turn_id: "turn-1", plan_markdown: "# Plan", created_at: day(1), updated_at: day(1) });
    v.insert("orchestration_events", { event_id: "v1-1", aggregate_kind: "thread", stream_id: "t", stream_version: 0, event_type: "thread.created", occurred_at: day(1), actor_kind: "client", payload_json: '{"threadId":"t"}', metadata_json: "{}" });
    v.insert("orchestration_events", { event_id: "v1-2", aggregate_kind: "thread", stream_id: "t", stream_version: 1, event_type: "thread.message-sent", occurred_at: day(1), actor_kind: "client", payload_json: '{"threadId":"t","messageId":"m1"}', metadata_json: "{}" });
    v.insert("provider_session_runtime", { thread_id: "t", provider_name: "codex", adapter_key: "codex", status: "stopped", last_seen_at: day(2), resume_cursor_json: '{"threadId":"native"}' });
  },
  steps: [...all, ...again],
};

const ids = (name: string, seed: (v: V1) => void): Case => ({ name, level: 54, seed: (v) => { v.project("p"); seed(v); }, steps: [...all, ...again] });
const oddIds: Case[] = [
  ids("padded-thread-id", (v) => { v.thread(" t ", "p"); v.message("m1", " t ", "user", "one", day(1)); v.message("m2", " t ", "user", "two", day(2)); }),
  ids("padded-message-id", (v) => { v.thread("t", "p"); v.message(" m1 ", "t", "user", "one", day(1)); v.message(" m2 ", "t", "user", "two", day(2)); }),
  ids("blank-thread-id", (v) => { v.thread("a", "p"); v.thread(" ", "p", { created_at: day(2) }); }),
  ids("blank-message-id", (v) => { v.thread("t", "p"); v.message(" ", "t", "user", "one", day(1)); v.message("m2", "t", "user", "two", day(2)); v.message("m3", "t", "user", "three", day(3)); }),
  ids("blank-latest-message-id", (v) => { v.thread("t", "p"); v.message("m1", "t", "user", "one", day(1)); v.message(" ", "t", "user", "two", day(2)); }),
  ids("blank-project-id", (v) => { v.thread("t", ""); }),
];

/** Threads with every column drawn from a pool of good and bad values. */
const random = (seed: number): Case => ({
  name: `random-${seed}`, level: 54,
  seed: (v) => {
    let state = seed * 2654435761 >>> 0;
    const next = () => { state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return (state ^ (state >>> 13)) >>> 0; };
    const pick = <T>(xs: ReadonlyArray<T>): T => xs[next() % xs.length]!;
    const time = (): Cell => pick<Cell>([null, null, day(next() % 28 + 1, next() % 24), day(next() % 28 + 1), malformed, pick(TIMES)]);
    const when = (): Cell => time() ?? day(next() % 28 + 1);
    const pr = (): Cell => pick<Cell>([null, prJson("p", next() % 5 + 1), prJson("p", next() % 5 + 1, "Org/Repo", "gitlab.com"), "{", "{}"]);
    v.project("p"); v.project("q");
    for (let t = 0; t < 40; t++) {
      const id = `t:${seed}:${t}`;
      v.thread(id, pick(["p", "q"]), {
        title: pick(["A", " B ", "", "C\nD", "é🚀"]), model_selection_json: pick([null, "{", '{"instanceId":"codex","model":"m"}', '{"provider":"cursor","model":"m","options":{"a":"b"}}']), runtime_mode: pick(["auto", "full-access", "approval-required", "?"]),
        interaction_mode: pick(["plan", "default", "?"]), branch: pick([null, "", " x "]), worktree_path: pick([null, "", " /w "]), created_at: when(), updated_at: when(), archived_at: time(), settled_override: pick([null, "settled", "active", "0"]),
        settled_at: time(), unsettled_at: time(), snoozed_until: time(), snoozed_at: time(), pinned_at: time(), auto_settle_disabled_at: time(), pin_order_key: pick([null, "", "k"]), active_order_key: pick([null, " ", "z"]), deleted_at: pick([null, null, null, day(9), malformed]),
        linked_pull_request_json: pr(), branch_pull_request_json: pr(),
      });
      for (let i = next() % 4; i > 0; i--) try { v.link(id, next() % 5 + 1, { source: pick(["manual", "agent", "stack"]), snapshot_json: pick([null, snapshot(), "null"]), host: pick(["github.com", "gitlab.com"]) }); } catch { /* the same link again */ }
      for (let i = next() % 9; i > 0; i--) v.message(`m:${seed}:${t}:${i}`, id, pick(["user", "assistant", "assistant", "system"]), pick(["hi", "", "long ".repeat(50), "ü"]), when() as string, { updated_at: when(), is_streaming: next() % 2, attachments_json: pick([null, "[]", "{"]), context_json: pick([null, context, "{"]) });
    }
  },
  steps: [...all, removeKeys(`t:${seed}:1`, "pinnedAt"), removeKeys(`t:${seed}:2`, "linkedPullRequest", "pullRequests"), removeKeys(`t:${seed}:3`, "pullRequests"), ...again],
});

export const CASES: ReadonlyArray<Case> = [
  importerTest, repairTest, repairs, badTimes, background, cutover, fields, links, badLink, messages, batches, shellFailure, tableGone, mixed, leftovers, ...oddIds,
  ...Array.from({ length: Number(process.env["LEGACY_RANDOM"] ?? 12) }, (_, i) => random(i + 1)),
];
