#!/usr/bin/env node
// A scripted ACP agent. What a prompt asks for decides what it does: PERMIT asks to run a command,
// HANG answers only a cancel, CRASH exits in the middle of a reply. Anything else is answered at once
// with how many prompts its session has seen, which survives a restart through session/load.
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

if (process.argv.includes("--version")) { console.log("scripted-acp 1.0.0"); process.exit(0); }
// The commands a status check runs: `kiro-cli whoami` and `chat --list-models`, `fx status` and `fx models`.
const answers = {
  whoami: { accountType: "Social", email: "harness@example.test" },
  chat: { models: [{ model_id: "auto", model_name: "Auto" }, { model_id: "claude-sonnet-5", model_name: "Claude Sonnet 5" }], default_model: "auto" },
  status: { auth: "fx login", model: "scripted", modes: [{ id: "ask" }, { id: "full-access" }] },
  models: { ids: ["scripted"] },
};
if (process.argv[2] in answers) { console.log(JSON.stringify(answers[process.argv[2]])); process.exit(0); }
const store = path.join(process.cwd(), "..", "acp-agent-state.json");
const state = () => { try { return JSON.parse(fs.readFileSync(store, "utf8")); } catch { return { next: 1, sessions: {} }; } };
const save = (s) => fs.writeFileSync(store, JSON.stringify(s));
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const servers = new Map();
const call = (method, params) => new Promise((resolve) => {
  const request = nextId++;
  asked.set(request, (result, error) => resolve(result ?? { error }));
  send({ id: request, method, params });
});
const say = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
// The name the script runs under picks the agent it stands in for.
const self = path.basename(process.argv[1]);
const hanging = new Map();
const asked = new Map();
let nextId = 1;
let loaded = false;
// fx runs `fx acp` and writes the session's mode; Kiro's arguments are longer.
const options = process.argv.length === 3
  ? [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "ask", options: ["ask", "auto", "full-access"].map((value) => ({ value, name: value })) }]
  : undefined;

const prompt = (id, { sessionId, prompt: blocks }) => {
  const all = blocks.map((b) => b.text ?? "").join("\n");
  const text = /<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(all)?.[1] ?? blocks[0]?.text ?? "";
  const s = state();
  const count = (s.sessions[sessionId] = (s.sessions[sessionId] ?? 0) + 1);
  save(s);
  if (all.includes("needsRefinement")) {
    say(sessionId, JSON.stringify({ title: "Titled by the ACP agent", needsRefinement: false }));
    send({ id, result: { stopReason: "end_turn" } });
  } else if (text.includes("TOOLS")) {
    // T3's server reached over ACP itself, then a tool row without the result.
    (async () => {
      const server = servers.get(sessionId)?.find((s) => s.type === "acp");
      if (server === undefined) return say(sessionId, "no MCP over ACP server");
      const { connectionId } = await call("mcp/connect", { serverId: server.serverId });
      const mcp = (method, params) => call("mcp/message", { connectionId, method, params });
      const hello = await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "scripted", version: "1" } });
      if (hello.error) throw new Error(`initialize: ${JSON.stringify(hello.error)}`);
      send({ method: "mcp/message", params: { connectionId, method: "notifications/initialized" } });
      const listed = await mcp("tools/list", {});
      const { tools } = listed.tools ? listed : (() => { throw new Error(JSON.stringify(listed)); })();
      const args = { message: "from the agent" };
      await mcp("tools/call", { name: "send_to_user", arguments: args });
      const rawInput = { ServerName: "t3-code", ToolName: "send_to_user", Arguments: args };
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: "mcp-1", title: "send_to_user", kind: "other", status: "pending", rawInput });
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "mcp-1", status: "completed" });
      await call("mcp/disconnect", { connectionId });
      say(sessionId, `tools listed: ${tools.some((t) => t.name === "send_to_user")}`);
    })().catch((error) => say(sessionId, String(error))).finally(() => send({ id, result: { stopReason: "end_turn" } }));
  } else if (text.includes("LATER")) {
    // A background process of the agent exits after the prompt ended.
    say(sessionId, "started");
    send({ id, result: { stopReason: "end_turn" } });
    setTimeout(() => say(sessionId, "woke later"), 1000);
  } else if (text.includes("RETRY")) {
    send({ method: "_session/retrying", params: { sessionId, category: "rate_limited", detail: "slow down" } });
    setTimeout(() => {
      if (text.includes("GIVEUP")) return send({ id, error: { code: -31001, message: "still limited" } });
      say(sessionId, "through");
      send({ id, result: { stopReason: "end_turn" } });
    }, 300);
  } else if (text.includes("DELEGATE")) {
    // Copilot's background agent: the tool call settles at launch, its end arrives later.
    const toolCall = { toolCallId: "task-1", title: "Explore", kind: "other", rawInput: { agent_type: "explore", prompt: "look around", description: "Explore", mode: "background" } };
    // Copilot also reports when its own foreground work starts and rests.
    const event = (type, data = {}) => send({ method: "github.com/copilot/sessionEvent", params: { sessionId, type, data } });
    event("assistant.turn_start");
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall, status: "pending" });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "task-1", status: "completed" });
    say(sessionId, "delegated");
    event("assistant.idle");
    send({ id, result: { stopReason: "end_turn" } });
    setTimeout(() => {
      event("subagent.completed", { toolCallId: "task-1" });
      event("assistant.turn_start");
      say(sessionId, "the agent is done");
      event("assistant.idle");
    }, 1000);
  } else if (text.includes("LIMIT")) {
    // Kimi answers a failed turn with `end_turn` and writes what happened to its log.
    const dir = path.join(process.env.KIMI_CODE_HOME, "sessions", "w", sessionId, "agents", "main");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "wire.jsonl"), `${JSON.stringify({ type: "turn.ended", agentId: "main", reason: "failed", error: { code: "provider.rate_limit", message: "kimi limit" } })}\n`);
    send({ id, result: { stopReason: "end_turn" } });
  } else if (text.includes("CRASH")) {
    say(sessionId, "about to crash");
    setTimeout(() => process.exit(3), 100);
  } else if (text.includes("HANG")) {
    say(sessionId, "working");
    hanging.set(sessionId, id);
  } else if (text.includes("PERMIT")) {
    const toolCall = { toolCallId: `tool-${count}`, title: "Run `touch permitted`", kind: "execute", status: "pending", rawInput: { command: "touch permitted" } };
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
    const request = nextId++;
    asked.set(request, (answer) => {
      const chosen = answer?.outcome?.optionId ?? answer?.outcome?.outcome;
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: chosen === "once" ? "completed" : "failed", rawOutput: { exitCode: 0 } });
      say(sessionId, `permission answered ${chosen}`);
      send({ id, result: { stopReason: "end_turn" } });
    });
    send({ id: request, method: "session/request_permission", params: { sessionId, toolCall, options: [{ optionId: "once", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Deny", kind: "reject_once" }] } });
  } else {
    say(sessionId, `reply ${count}${loaded ? " after load" : ""}: ${text}`);
    send({ id, result: { stopReason: "end_turn" } });
  }
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === undefined) return asked.get(id)?.(result, error);
  if (method === "initialize")
    return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }, authMethods: [], ...(self === "mcp-acp" ? { agentCapabilities: { loadSession: true, mcpCapabilities: { acp: true } } } : {}), ...(self === "hermes-acp" ? { agentInfo: { name: "hermes-agent", version: "1.0.0" } } : {}) } });
  if (method === "_kiro/config/template")
    return send({ id, result: { configOptions: [{ id: "mode", type: "select", currentValue: "one", options: ["one", "two"].map((value) => ({ value, name: value })) }] } });
  if (method === "session/new") {
    const s = state();
    const sessionId = `scripted-${s.next++}`;
    save(s);
    servers.set(sessionId, params.mcpServers);
    return send({ id, result: { sessionId, ...(options ? { configOptions: options } : {}) } });
  }
  if (method === "session/load") {
    if (!(params.sessionId in state().sessions)) return send({ id, error: { code: -32602, message: "unknown session" } });
    loaded = true;
    return send({ id, result: options ? { configOptions: options } : {} });
  }
  if (method === "session/set_config_option") return send({ id, result: { configOptions: (options ?? []).map((o) => ({ ...o, currentValue: params.value })) } });
  if (method === "session/prompt") return prompt(id, params);
  if (method === "session/cancel") {
    const waiting = hanging.get(params.sessionId);
    if (waiting !== undefined) send({ id: waiting, result: { stopReason: "cancelled" } });
    hanging.delete(params.sessionId);
    return;
  }
  if (id !== undefined) send({ id, result: {} });
}).on("close", () => process.exit(0));
