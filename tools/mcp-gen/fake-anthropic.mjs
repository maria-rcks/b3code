// A Messages API that makes the agent call the given tools one after another, then answers. What it
// saw (tool names offered, tool results) is in `seen`.
import * as http from "node:http";

export const serve = (calls) =>
  new Promise((resolve) => {
    const seen = { offered: [], results: [] };
    const server = http.createServer((request, response) => {
      const json = (status, body) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      let raw = "";
      request.on("data", (c) => (raw += c));
      request.on("end", () => {
        if (request.url.includes("count_tokens")) return json(200, { input_tokens: 100 });
        if (!request.url.startsWith("/v1/messages")) return json(404, { type: "error", error: { type: "not_found_error" } });
        const body = JSON.parse(raw || "{}");
        const names = (body.tools ?? []).map((t) => t.name);
        const agent = names.some((n) => n.startsWith("mcp__"));
        const base = { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: body.model, stop_sequence: null };
        const results = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
        if (agent) {
          seen.offered = names.filter((n) => n.startsWith("mcp__"));
          seen.results = results.map((r) => ({ error: r.is_error === true, text: typeof r.content === "string" ? r.content : r.content.map((c) => c.text ?? c.type).join("") }));
        }
        const next = agent ? calls[results.length] : undefined;
        const block = next
          ? { type: "tool_use", id: `toolu_${results.length + 1}`, name: next[0], input: next[1] }
          : { type: "text", text: "done" };
        const stop = next ? "tool_use" : "end_turn";
        if (body.stream !== true) return json(200, { ...base, content: [block], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 2 } });
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send("message_start", { message: { ...base, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
        send("content_block_start", { index: 0, content_block: next ? { ...block, input: {} } : { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: next ? { type: "input_json_delta", partial_json: JSON.stringify(next[1]) } : { type: "text_delta", text: "done" } });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } });
        send("message_stop", {});
        response.end();
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}`, seen }));
  });
