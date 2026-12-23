// Fake Anthropic Messages API: answers each case with a StructuredOutput call and logs the requests.
import http from "node:http";
import fs from "node:fs";

const [dir] = process.argv.slice(2);
const cases = JSON.parse(fs.readFileSync(`${dir}/cases.json`, "utf8"));
const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 10, data: [] }));
    }
    const b = JSON.parse(body);
    const name = fs.readFileSync(`${dir}/case`, "utf8");
    fs.appendFileSync(`${dir}/api.jsonl`, JSON.stringify({ case: name, url: req.url, body: b }) + "\n");
    const reply = cases.find((c) => c.name === name).reply;
    if (typeof reply === "string") {
      const [, status, message] = reply.split(":");
      res.writeHead(Number(status), { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
    }
    const last = b.messages.at(-1);
    const done = Array.isArray(last.content) && last.content.some((x) => x.type === "tool_result");
    const wanted = !done && b.tools?.some((t) => t.name === "StructuredOutput");
    const block = wanted ? { type: "tool_use", id: "toolu_1", name: "StructuredOutput", input: {} } : { type: "text", text: "" };
    const delta = wanted ? { type: "input_json_delta", partial_json: JSON.stringify(reply) } : { type: "text_delta", text: "Done." };
    const stop = wanted ? "tool_use" : "end_turn";
    const message = { id: "msg_1", type: "message", role: "assistant", model: b.model, content: [], stop_reason: null, stop_sequence: null, usage };
    if (!b.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ...message, stop_reason: stop, content: [wanted ? { ...block, input: reply } : { type: "text", text: "Done." }] }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const sse = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    sse("message_start", { message });
    sse("content_block_start", { index: 0, content_block: block });
    sse("content_block_delta", { index: 0, delta });
    sse("content_block_stop", { index: 0 });
    sse("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage });
    sse("message_stop", {});
    res.end();
  });
});
server.listen(0, "127.0.0.1", () => fs.writeFileSync(`${dir}/port`, String(server.address().port)));
