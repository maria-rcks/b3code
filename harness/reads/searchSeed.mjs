// node <this> <template.sqlite> <out.sqlite> <threads> <messages per thread> [seed], from apps/server of
// a T3 Code checkout: a database for search. Threads in every state search treats differently, messages in
// several scripts with links, quotes, code and webhook URLs, stopped and rolled-back turns, long threads
// with plans, questions, tools and forks. The template gives the schema.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const { readableSearchText } = await import(pathToFileURL(path.resolve("src/orchestration-v2/messageSearchIndex.ts")).href);

const [template, out, threads, perThread, first = "1"] = process.argv.slice(2);
let seed = Number(first);
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (list) => list[random(list.length)];
fs.rmSync(out, { force: true });
fs.copyFileSync(template, out);
const d = new DatabaseSync(out);
d.exec("PRAGMA foreign_keys=OFF; PRAGMA synchronous=OFF");
const created = JSON.parse(d.prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE json_extract(payload_json, '$.forkedFrom') IS NULL AND deleted_at IS NULL LIMIT 1").get().payload_json);
const event = d.prepare("SELECT * FROM orchestration_events WHERE aggregate_kind = 'thread' AND application_event_version = 2 AND event_type = 'thread.metadata-updated' LIMIT 1").get()
  ?? d.prepare("SELECT * FROM orchestration_events WHERE aggregate_kind = 'thread' AND application_event_version = 2 LIMIT 1").get();
for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'orchestration_v2_projection_%' OR name IN ('orchestration_events', 'projection_projects', 'orchestration_v2_effect_outbox')) AND name NOT LIKE '%metadata%'").all()) d.exec(`DELETE FROM ${name}`);

const SENTENCES = [
  "Fix the sidebar so pinned threads stay on top after a reload.", "The crash happens in JSONSchema validation when the payload is empty.",
  "Rust borrows here, so trust the checker and move the value.", "Drafts of the plan live in `docs/plans/fts.md`, see also index.ts and parser.tsx.",
  "We ship the résumé upload next week; the café Wi-Fi was down.", "Le résume du problème : la fenêtre est fermée trop tôt, déjà vu.",
  "日本語の検索が動かない。テストを書いてください。", "한국어 검색을 고쳐 주세요. 짧은 단어도 찾아야 합니다.", "线性代数考试的文件在哪里？请搜索一下。",
  "ОШИБКА: ошибка при запуске сервера, проверьте журнал.", "किताबें यहाँ हैं और शक्‍ति भी।", "ภาษาไทยไม่มีช่องว่างระหว่างคำ",
  "Commit 7cafe52bb8 broke it, 0d1e2f3 fixed it; cafe is a word.", "Don’t touch Julius’s branch, it's t3/fix-sidebar-crash.",
  "See [the search docs](https://example.com/docs/search \"Docs\") and ![shot](</tmp/a b.png>).", "Webhook: https://x.dev/api/hooks/ci/tok_SECRET-1 posts here.",
  "👩‍👩‍👧‍👦 family emoji 🇺🇸🇫🇷 flags ⚠️ warning 🦀 crab.", "| Name | Value |\n| --- | --- |\n| lakebed | perf |\n| sidebar | crash |",
  "```ts\nconst sidebar = createSidebar({ pinned: true });\n```", "> quoted text about fix\nsidebar on two lines", "1. first step\n2. second step with **bold sidebar** text",
  "Đà Nẵng and Łódź are cities; İstanbul too.", "camelCase HTTPServer fooBar t3code VS Code GitHub", "Run `/usr/local/bin/node server.js` then open /home/user/app/src/main.ts:42.",
  "[Assistant quote](t3-citation://v1/a/b/c?text=quoted%20sidebar&start=1&end=8&prefix=&suffix=&comment=look%20here)", "### Heading about lakebed perf\n\nBody text follows the heading.",
  "perf: lakebed is slow when the sidebar renders 300 rows of drafts", "a an the of to in it is by on at", "[@sidebar.tsx](t3-context://file/x) please look", "<details><summary>More sidebar</summary>\n\nHidden crash notes\n\n</details>",
];
const TITLES = ["Fix sidebar crash", "Sidebar polish", "JSONSchema validation", "VS Code extension", "Résumé upload", "日本語検索", "검색 고치기", "Lakebed perf", "Rust parser rewrite", "Add in thread search", "GitHub webhook", "The plan for gomod", "New thread", "Trust and drafts", "ОШИБКА запуска", "t3code release", "Investigate 7cafe52bb8"];
const PROJECTS = [["p-web", "Web app", "/work/web"], ["p-lakebed", "lakebed", "/work/lakebed"], ["p-ja", "日本語", "/work/ja"], ["p-gone", "Deleted sidebar", "/work/gone"]];
const now = Date.parse("2026-12-01T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const insert = (table, row) => {
  const keys = Object.keys(row);
  d.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...Object.values(row));
};
d.exec("BEGIN");
for (const [project_id, title, workspace_root] of PROJECTS) insert("projection_projects", { project_id, title, workspace_root, scripts_json: "[]", created_at: iso(now - 9e9), updated_at: iso(now - 9e9), deleted_at: project_id === "p-gone" ? iso(now) : null });
let sequence = 0;
const text = () => Array.from({ length: 1 + random(5) }, () => pick(SENTENCES)).join(pick(["\n\n", " ", "\n"]));
const link = (number, title, at) => ({ host: "github.com", repository: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, source: pick(["manual", "agent", "stack-dismissed"]), linkedAt: at, snapshot: title && { state: "open", title, headBranch: "x", baseBranch: "main", isDraft: false, updatedAt: at, syncedAt: at }, stack: null });
let previous;
for (let i = 0; i < Number(threads); i++) {
  const id = `thread-${String(i).padStart(4, "0")}`, at = now - random(120) * 864e5 - random(864e5), kind = i % 23;
  const project = PROJECTS[i % 29 === 0 ? 3 : random(3)][0], settled = random(3) === 0;
  const forked = kind === 11 && previous;
  const payload = {
    ...created, id, projectId: project, title: pick(TITLES) + (random(3) ? "" : ` ${i}`), createdBy: pick(["user", "user", "agent"]),
    branch: pick([null, "t3/fix-sidebar", "t3-abcd1234", "feature/lakebed-perf"]), worktreePath: null, pullRequests: undefined, linkedPullRequest: undefined, branchPullRequest: undefined,
    lineage: { parentThreadId: null, relationshipToParent: kind === 3 ? "subagent" : null, rootThreadId: id, ...(kind === 5 ? { sideChat: true } : {}) },
    forkedFrom: forked ? { type: "run", threadId: previous.id, runId: previous.run } : null,
    createdAt: iso(at), updatedAt: iso(at + 6e5), archivedAt: kind === 7 ? iso(at) : null, deletedAt: kind === 9 ? iso(at) : null,
    settledOverride: settled ? "settled" : null, settledAt: settled ? iso(at + 6e5) : null, activeProviderThreadId: null,
    ...(random(4) === 0 ? { pinnedAt: iso(at) } : {}),
    ...(random(3) === 0 ? { opens: { openedAt: at + 1e6, score: 1 + random(60) / 7, picks: random(2) ? [{ query: pick(["sidebar", "side", "perf", "search"]), at: now - random(9) * 864e5 }] : [] } } : {}),
    ...(random(4) === 0 ? { pullRequests: Array.from({ length: 1 + random(5) }, (_, k) => link(100 + i * 7 + k, random(4) ? pick(TITLES) : null, iso(at + k))) } : {}),
    ...(random(6) === 0 ? { branchPullRequest: { projectId: project, repository: "acme/app", number: 100 + i * 7, url: `https://github.com/acme/app/pull/${100 + i * 7}/files` } } : {}),
  };
  insert("orchestration_v2_projection_threads", { thread_id: id, project_id: project, title: payload.title, default_provider: "codex", runtime_mode: payload.runtimeMode, interaction_mode: payload.interactionMode, created_at: payload.createdAt, updated_at: payload.updatedAt, archived_at: payload.archivedAt, deleted_at: payload.deletedAt, payload_json: JSON.stringify(payload), provider_instance_id: "codex" });
  const runs = Math.max(1, Math.ceil(Number(perThread) / 2));
  let ordinal = 0;
  for (let r = 1; r <= runs; r++) {
    const run = `${id}:run:${r}`, when = at + r * 6e4, node = `${run}:root`;
    const status = r === runs ? "completed" : pick(["completed", "completed", "completed", "completed", "rolled_back", "cancelled"]);
    insert("orchestration_v2_projection_runs", { run_id: run, thread_id: id, ordinal: r, provider: "codex", status, requested_at: iso(when), completed_at: iso(when + 5e4), provider_instance_id: "codex",
      payload_json: JSON.stringify({ id: run, threadId: id, ordinal: r, providerInstanceId: "codex", modelSelection: created.modelSelection, providerThreadId: null, userMessageId: `${run}:user`, rootNodeId: node, activeAttemptId: null, status, queuePosition: null, requestedAt: iso(when), startedAt: random(5) ? iso(when) : null, completedAt: iso(when + 5e4), checkpointId: null, contextHandoffId: null }) });
    const item = (type, key, fields) => {
      ordinal += 100;
      const turn_item_id = `${run}:${key}`;
      insert("orchestration_v2_projection_turn_items", { turn_item_id, thread_id: id, run_id: run, node_id: node, ordinal, type, status: "completed", updated_at: iso(when),
        payload_json: JSON.stringify({ id: turn_item_id, threadId: id, runId: run, nodeId: node, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal, status: "completed", title: null, startedAt: iso(when), completedAt: iso(when), updatedAt: iso(when), type, ...fields }) });
    };
    const message = (key, role, body, fields = {}) => {
      const message_id = key.startsWith("async-answer:") ? key : `${run}:${key}`;
      insert("orchestration_v2_projection_messages", { message_id, thread_id: id, run_id: run, node_id: node, role, streaming: 0, created_at: iso(when + (role === "user" ? 0 : 3e4)), updated_at: iso(when), search_text: readableSearchText(body),
        payload_json: JSON.stringify({ createdBy: role === "user" ? "user" : "agent", creationSource: "web", id: message_id, threadId: id, runId: run, nodeId: node, role, text: body, attachments: [], streaming: false, createdAt: iso(when), updatedAt: iso(when), ...fields }) });
      return message_id;
    };
    const asked = text(), by = random(9) ? {} : { createdBy: "agent" };
    const inputIntent = status === "cancelled" && random(2) ? "queued_turn" : "turn_start";
    const user = message("user", "user", random(40) ? asked : "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]", by);
    if (random(7)) item("user_message", "item:user", { messageId: user, inputIntent, text: asked, attachments: [], createdBy: "user", creationSource: "web", ...by, ...(random(5) ? {} : { context: { version: 1, records: [] } }) });
    if (r % 6 === 0) item("command_execution", "item:command", { input: "ls sidebar", output: "crash" });
    if (r % 9 === 0) item("proposed_plan", "item:plan", { planId: `${run}:plan`, markdown: `# Plan for the sidebar\n\n## Summary\n\n${text()}\n\n- [ ] $fix the crash`, streaming: false });
    if (r % 11 === 0) {
      const request = `request-${run}`;
      item("user_input_request", "item:question", { requestId: request, questions: [], questionAnswer: { requestId: request, answers: {}, attachmentsByQuestionId: {} } });
      const answer = message(`async-answer:${request}`, "user", "sidebar answer in a card");
      item("user_message", "item:answer", { messageId: answer, inputIntent: "steer", text: "sidebar answer in a card", attachments: [], createdBy: "user", creationSource: "web" });
    }
    const empty = r % 13 === 0;
    if (empty && random(2)) item("dynamic_tool", "item:tool", { toolName: pick(["mcp__t3-code__html_render", "html_render", "other"]), input: {}, output: { content: [{ type: "text", text: JSON.stringify(random(4) ? { htmlRender: { attachmentId: "page-1", title: "Page", height: 200 } } : { nothing: true }) }] } });
    const said = empty ? " \n" : text();
    item("assistant_message", "item:assistant", { messageId: message("assistant", "assistant", said), text: said, streaming: false });
    if (r === runs) previous = { id, run };
  }
  insert("orchestration_events", { ...event, sequence: ++sequence, event_id: `event-${i}`, stream_id: id, command_id: null, occurred_at: iso(at), payload_json: JSON.stringify(payload), event_type: event.event_type, ...("correlation_id" in event ? { correlation_id: null } : {}), ...("stream_version" in event ? { stream_version: 1 } : {}) });
}
d.exec("COMMIT; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE)");
console.log(Object.fromEntries(["threads", "messages", "turn_items", "runs"].map((t) => [t, d.prepare(`SELECT COUNT(*) n FROM orchestration_v2_projection_${t}`).get().n])), "indexed", d.prepare("SELECT COUNT(*) n FROM orchestration_v2_message_search_docsize").get().n);
d.close();
