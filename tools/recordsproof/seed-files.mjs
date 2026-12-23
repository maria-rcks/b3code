// node seed-files.mjs <database> <new database>: a copy where every thread has one tool result, in each
// shape providers wrap them, so `run.sh` compares which files a deletion may remove.
import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
const [from, to] = process.argv.slice(2);
fs.copyFileSync(from, to);
const db = new DatabaseSync(to);
const thread = db.prepare("SELECT * FROM orchestration_v2_projection_threads LIMIT 1").get();
for (const name of ["messages", "turn_items", "runs", "subagents", "context_transfers", "threads"]) db.exec(`DELETE FROM orchestration_v2_projection_${name}`);
const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
const page = (id) => ({ htmlRender: { attachmentId: id, title: "Page", height: 300 } });
const app = (id, more = {}) => ({ t3McpApp: { attachmentId: id, server: "acme tools", tool: "chart.view", resourceUri: "ui://chart", ...more } });
const text = (v) => [{ type: "text", text: JSON.stringify(v) }];
const html = "mcp__t3-code__html_render", stop = "mcp__t3-code__preview_recording_stop";
// `ID` is a file of the thread itself.
const items = [
  [html, page("ID")], [html, text(page("ID"))], [html, { content: text(page("ID")) }], [html, { structuredContent: page("ID"), content: [] }], [html, JSON.stringify({ content: text(page("ID")) })],
  [html, { ...page("ID"), isError: true }], [html, { content: text(page("ID")), is_error: true }], [html, { ...page("ID"), error: "no" }], [html, { _tag: "OrchestratorMcpFailure", ...page("ID") }],
  [html, page(`other-${uuid}`)], [html, page("not an id")], [html, page("")], [html, { htmlRender: { attachmentId: "ID", title: "Page" } }], [html, { htmlRender: { attachmentId: "ID", height: 3 } }],
  [html, { note: { attachmentId: "ID" }, htmlRender: null }], [html, { text: "htmlRender attachmentId ID" }], [html, "htmlRender \"attachmentId\":\"ID\" broken {"],
  [html, { output: `exit 0\nCommand output:\n${JSON.stringify(page("ID"))}` }], [html, { output: `exit 0\n${JSON.stringify(page("ID"))}` }], [html, [{ text: { text: JSON.stringify(page("ID")) } }]],
  [html, Array.from({ length: 33 }, () => ({ text: JSON.stringify(page("ID")) }))], [html, page("ID"), "x".repeat(20000)], [html, JSON.stringify({ ...page("ID"), pad: "x".repeat(20000) })],
  ["html_render", page("ID")], ["t3-code.html_render", page("ID")], ["t3-code · html_render", page("ID")], ["t3_code/html_render completed", page("ID")], ["execute", page("ID")], ["mcp__acme__html_render", page("ID")],
  ["my_html_render", page("ID")], ["mcp__t3_code_direct__html_render", page("ID")], ["T3-Code:html_render", page("ID")], ["t3-code-abc_12_html_render", page("ID")], ["mcp_t3-code_html_render", page("ID")], ["Bash", page("ID")],
  [html, page("ID-html")], [html, page("ID-toolongextension")], [html, page("LOUD")],
  ["acme tools.chart.view", app("ID")], ["mcp__acme_tools__chart_view", app("ID")], ["acme.chart", app("ID")], ["acme tools.chart.view", app("ID", { resourceUri: "https://x" })], ["acme tools.chart.view", { ...app("ID"), isError: true }],
  ["acme tools.chart.view", app("ID", { tool: "" })], ["mcp__claude_ai_Chart__view", app("ID", { server: "claude.ai Chart", tool: "view" })],
  [stop, { id: "ID" }], [stop, { content: text({ id: "ID" }) }], [stop, { id: "ID", isError: true }], [stop, { recording: { id: "ID" } }], ["preview_recording_stop", { id: "ID", path: "/x/y.webm" }], [stop, { id: `other-${uuid}` }],
];
const insert = (table, row) => db.prepare(`INSERT INTO orchestration_v2_projection_${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
items.forEach(([toolName, output], i) => {
  const id = `files-${String(i).padStart(2, "0")}`, own = `${id}-${uuid}`;
  const payload = JSON.parse(thread.payload_json);
  insert("threads", { ...thread, thread_id: id, payload_json: JSON.stringify({ ...payload, id, forkedFrom: null, lineage: { ...payload.lineage, rootThreadId: id, parentThreadId: null } }) });
  const json = JSON.stringify({ id: `item-${i}`, type: "dynamic_tool", toolName, output }).replaceAll("ID", own).replaceAll("LOUD", own.toUpperCase());
  insert("turn_items", { turn_item_id: `item-${i}`, thread_id: id, ordinal: 1, type: "dynamic_tool", status: "completed", updated_at: thread.updated_at, payload_json: json });
});
console.log(`${items.length} threads`);
db.close();
