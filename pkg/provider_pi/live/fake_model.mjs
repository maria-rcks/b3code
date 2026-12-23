// A small OpenAI-compatible chat API and a T3-like MCP server, to run a real `pi` without a login.
// node fake_model.mjs PORT TOKEN   (one JSON line per request on stdout)
import * as http from "node:http";

const [port, token] = process.argv.slice(2);
const log = (line) => console.log(JSON.stringify(line));
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((b) => b.text ?? "").join(""));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function plan(body) {
  const messages = body.messages ?? [];
  const last = messages.at(-1);
  const users = messages.filter((m) => m.role === "user").map((m) => textOf(m.content));
  const prompt = users.at(-1) ?? "";
  if (last?.role === "tool") return { text: `tool said: ${textOf(last.content).trim().slice(0, 80)}` };
  if (/summar/i.test(textOf(messages[0]?.content)) && !(body.tools ?? []).length) return { text: "## Goal\nfake summary of the conversation" };
  if (prompt.includes("RUN_TOOL")) return { tool: "bash", args: { command: "echo tool-ran-$((40+2))" } };
  if (prompt.includes("RUN_MCP")) return { tool: "mcp__t3-code__task_status", args: { taskId: "task-7" } };
  if (prompt.includes("SLOW")) return { text: "slow ".repeat(200), delay: 100 };
  if (prompt.includes("COUNT")) return { text: `I have seen ${users.length} user messages: ${users.map((u) => u.split("\n")[0].slice(0, 24)).join(" | ")}` };
  return { text: "alpha beta gamma" };
}

async function chat(req, res, body) {
  const p = plan(body);
  log({ chat: body.model, messages: body.messages.length, effort: body.reasoning_effort ?? null, reply: p.tool ?? p.text.slice(0, 40) });
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  let open = true;
  res.on("close", () => (open = false));
  if (p.tool) {
    send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: p.tool, arguments: JSON.stringify(p.args) } }] });
    send({}, "tool_calls");
  } else {
    for (const word of p.text.match(/\S+\s*/g) ?? []) {
      if (!open) return log({ aborted: true });
      send({ role: "assistant", content: word });
      await sleep(p.delay ?? 30);
    }
    send({}, "stop");
  }
  res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 1000 + body.messages.length, completion_tokens: 12, total_tokens: 1012 + body.messages.length } })}\n\n`);
  res.end("data: [DONE]\n\n");
}

function mcp(req, res, body) {
  const allowed = req.headers.authorization === `Bearer ${token}`;
  log({ mcp: body.method, authorized: allowed });
  if (!allowed) return res.writeHead(401).end();
  const reply = (result) => res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  if (body.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
  if (body.method === "tools/list")
    return reply({ tools: [{ name: "task_status", description: "Status of a task", inputSchema: { type: "object", properties: { taskId: { type: "string" } } }, annotations: { readOnlyHint: true } }] });
  if (body.method === "tools/call") return reply({ content: [{ type: "text", text: `${body.params.arguments.taskId} is running` }], structuredContent: { state: "running" } });
  res.writeHead(202).end();
}

http
  .createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === "/mcp") return mcp(req, res, body);
    if (req.url?.endsWith("/chat/completions")) return chat(req, res, body);
    log({ other: req.url });
    res.writeHead(404).end("{}");
  })
  .listen(Number(port), "127.0.0.1", () => log({ listening: Number(port) }));
