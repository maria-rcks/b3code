// MCP app requests and an agent's own MCP sign-in: the TypeScript server's answers against the
// candidate's on copies of one database, then the notes each stored.
//   node reads/apps.ts [--candidate blood]
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { session } from "../lib/client.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({ options: { reference: { type: "string", default: "ts-src" }, candidate: { type: "string", default: "blood" } } });
const AT = "2026-01-02T03:04:05.000Z";
const app = { attachmentId: "app-00000000-0000-4000-8000-000000000000-html", server: "weather", tool: "get_weather", resourceUri: "ui://weather/x" };

const seed = (file: string) => {
  const db = new DatabaseSync(file);
  const thread = (id: string, parent?: string) => {
    const json = { createdBy: "user", creationSource: "web", id, projectId: "p", title: id, providerInstanceId: "claudeAgent", modelSelection: { instanceId: "claudeAgent", model: "m" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: "/w", activeProviderThreadId: null, lineage: { parentThreadId: parent ?? null, relationshipToParent: parent ? "fork" : null, rootThreadId: parent ? "t" : id }, forkedFrom: null, createdAt: AT, updatedAt: AT, archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null };
    db.prepare("INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES (?, 'p', ?, 'claudeAgent', 'claudeAgent', 'full-access', 'default', ?, ?, ?)").run(id, id, AT, AT, JSON.stringify(json));
  };
  thread("t");
  thread("fork", "t");
  thread("fork-2", "fork");
  thread("unrelated");
  const provider = (id: string, sessionId: string | null) =>
    db.prepare("INSERT INTO orchestration_v2_projection_provider_threads (provider_thread_id, thread_id, provider, provider_session_id, status, updated_at, payload_json) VALUES (?, 't', 'claudeAgent', ?, 'idle', ?, ?)").run(id, sessionId, AT, JSON.stringify({ id, driver: "claudeAgent", providerInstanceId: "claudeAgent", providerSessionId: sessionId, appThreadId: "t", ownerNodeId: null, nativeThreadRef: null, nativeConversationHeadRef: null, status: "idle", firstRunOrdinal: null, lastRunOrdinal: null, handoffIds: [], forkedFrom: null, pendingBackgroundTasks: [], createdAt: AT, updatedAt: AT }));
  provider("pt", "gone");
  provider("never-opened", null);
  let ordinal = 0;
  const item = (id: string, over: object) => {
    const json: any = { id, threadId: "t", runId: null, nodeId: null, providerThreadId: "pt", providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: ++ordinal, status: "completed", title: null, startedAt: null, completedAt: null, updatedAt: AT, type: "dynamic_tool", toolName: "weather.get_weather", input: {}, output: { t3McpApp: app }, ...over };
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json) VALUES (?, 't', ?, ?, 'completed', ?, ?)").run(id, json.ordinal, json.type, AT, JSON.stringify(json));
  };
  item("app", {});
  item("claude-name", { toolName: "mcp__weather__get_weather" });
  item("wrapped", { output: { content: [{ type: "text", text: JSON.stringify({ t3McpApp: app }) }] } });
  item("other-server", { toolName: "maps.get_weather" });
  item("bad-uri", { output: { t3McpApp: { ...app, resourceUri: "https://x" } } });
  item("no-app", { output: "text" });
  item("no-provider-thread", { providerThreadId: null });
  item("never-opened", { providerThreadId: "never-opened" });
  item("unknown-provider-thread", { providerThreadId: "nope" });
  item("command", { type: "command_execution", input: "ls", output: "x" });
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
};

const first = await start(target(args.reference), 9);
await first.stop();
seed(path.join(first.baseDir, "userdata/statev2.sqlite"));
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
fs.cpSync(first.root, copy, { recursive: true });
const servers = [await start(target(args.reference), 9, { root: first.root }), await start(target(args.candidate), 9, { root: copy })];
const clients = await Promise.all(servers.map(session));

const items = ["app", "claude-name", "wrapped", "other-server", "bad-uri", "no-app", "no-provider-thread", "never-opened", "unknown-provider-thread", "command", "nope"];
const text = (value: unknown) => [{ type: "text", text: value }];
const cases: Array<[string, object]> = [];
for (const itemId of items) {
  const at = { threadId: "t", itemId };
  cases.push(["mcpApps.toolInfo", { ...at, name: "x" }], ["mcpApps.callTool", { ...at, name: "x", arguments: { a: 1 } }], ["mcpApps.readResource", { ...at, uri: "ui://x" }], ["mcpApps.updateModelContext", { ...at, conversationThreadId: "t", content: text(`note of ${itemId}`) }]);
}
const at = { threadId: "t", itemId: "app" };
for (const over of [
  { conversationThreadId: "fork", content: text("from the fork") }, { conversationThreadId: "fork-2", content: [...text("two"), ...text(" lines ")], structuredContent: { b: [1, { c: "é" }], a: null } },
  { conversationThreadId: "unrelated", content: text("x") }, { conversationThreadId: "missing", content: text("x") }, { conversationThreadId: "t", content: [{ type: "image", data: "x" }] },
  { conversationThreadId: "t", content: ["text"] }, { conversationThreadId: "t", content: [{ type: "text", text: 5 }] }, { conversationThreadId: "t", content: text("表".repeat(5461)) }, { conversationThreadId: "t", content: text("表".repeat(5462)) },
]) cases.push(["mcpApps.updateModelContext", { ...at, ...over }]);
cases.push(["mcpApps.updateModelContext", { threadId: "t", itemId: "wrapped", conversationThreadId: "t", content: text(" \n") }], ["mcpApps.updateModelContext", { threadId: "t", itemId: "claude-name", conversationThreadId: "t" }]);
for (const threadId of ["t", "fork", "missing"]) for (const providerThreadId of ["pt", "never-opened", "nope"]) {
  const card = { threadId, providerThreadId, server: "logs" };
  cases.push(["provider.mcpSignIn.start", card], ["provider.mcpSignIn.complete", { ...card, callbackUrl: "http://127.0.0.1/cb?code=c" }]);
}

let same = 0;
let succeeded = 0;
let differ = 0;
/** Causes under a refusal are free text on both sides. */
const shown = (exit: any) => JSON.stringify(exit, (key, value) => (key === "cause" && !Array.isArray(value) ? "<cause>" : value));
for (const [method, payload] of cases) {
  const [a, b] = await Promise.all(clients.map(async ({ rpc }) => shown(await rpc.request(method, payload).done)));
  if (a === b) {
    same++;
    if (a!.includes('"Success"')) succeeded++;
  } else if (differ++ < 8) console.log(`${method} ${JSON.stringify(payload).slice(0, 200)}\n  ts    ${a!.slice(0, 400)}\n  blood ${b!.slice(0, 400)}`);
}
for (const { rpc } of clients) rpc.close();
const notes = servers.map((server) => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT thread_id, item_id, server, tool, text FROM mcp_app_model_context ORDER BY 1, 2").all();
  db.close();
  return rows;
});
if (JSON.stringify(notes[0]) !== JSON.stringify(notes[1])) {
  differ++;
  console.log(`stored notes\n  ts    ${JSON.stringify(notes[0]).slice(0, 600)}\n  blood ${JSON.stringify(notes[1]).slice(0, 600)}`);
}
console.log(`apps: ${same} the same (${succeeded} succeeded), ${differ} different; ${notes[0]!.length} notes stored`);
for (const server of servers) {
  await server.stop();
  removeRoot(server);
}
process.exit(differ === 0 ? 0 : 1);
