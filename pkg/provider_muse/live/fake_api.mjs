// A stand-in for Meta's model API (`GET /muse-code/models`, `POST /v1/responses` as a stream), for the
// live check only: `node fake_api.mjs PORT LOG`. It logs a line per request and picks its answer by a
// word in the last user message.
import * as fs from "node:fs";
import * as http from "node:http";

const [port, log] = [Number(process.argv[2]), process.argv[3]];
const note = (line) => fs.appendFileSync(log, `${JSON.stringify(line)}\n`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const COMMAND = "echo live-ok > live.txt && cat live.txt";

const textOf = (item) =>
  typeof item.content === "string"
    ? item.content
    : (item.content ?? []).map((part) => part.text ?? "").join("\n");

async function answer(request, role, send) {
  const users = request.input.filter((item) => item.role === "user").map(textOf);
  const asked = users.at(-1) ?? "";
  const lastUser = request.input.findLastIndex((item) => item.role === "user");
  const outputs = request.input.slice(lastUser + 1).filter((item) => item.type === "function_call_output");
  const id = `r${Date.now()}`;
  const usage = {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 40 },
    output_tokens: 20,
    output_tokens_details: { reasoning_tokens: 5 },
    total_tokens: 120,
  };
  const response = { id, object: "response", model: request.model, status: "in_progress", output: [] };
  send("response.created", { response });
  const finish = (item) => {
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { ...response, status: "completed", output: [item], usage } });
  };
  if (role === "main" && asked.includes("RUN_TOOL") && outputs.length === 0) {
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", namespace: "muse", name: "bash" };
    const args = JSON.stringify({ command: COMMAND });
    send("response.output_item.added", { output_index: 0, item: { ...call, arguments: "", status: "in_progress" } });
    send("response.function_call_arguments.delta", { output_index: 0, item_id: "fc_1", delta: args });
    send("response.function_call_arguments.done", { output_index: 0, item_id: "fc_1", arguments: args });
    finish({ ...call, arguments: args, status: "completed" });
    return;
  }
  let words = "ok";
  if (role === "main") {
    if (asked.includes("SAY_ALPHA")) words = "Alpha from the fake model.";
    if (asked.includes("RUN_TOOL")) words = `The tool said ${/live-ok/.exec(JSON.stringify(outputs))?.[0] ?? "nothing"}.`;
    if (asked.includes("NAME_IT")) words = 'Here it is: {"title": "A live title"}';
    if (asked.includes("SLOW")) words = "tick ".repeat(300);
    if (asked.includes("RESUMED"))
      words = users.some((said) => said.includes("SAY_ALPHA")) ? "You first said SAY_ALPHA." : "I remember nothing.";
  }
  const item = { type: "message", id: `msg_${id}`, role: "assistant", status: "in_progress", content: [] };
  send("response.output_item.added", { output_index: 0, item });
  send("response.content_part.added", { output_index: 0, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
  for (const delta of words.match(/\S+\s*/g) ?? []) {
    if (!send("response.output_text.delta", { output_index: 0, item_id: item.id, content_index: 0, delta })) return;
    await wait(60);
  }
  send("response.output_text.done", { output_index: 0, item_id: item.id, content_index: 0, text: words });
  finish({ ...item, status: "completed", content: [{ type: "output_text", text: words, annotations: [] }] });
}

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const role = req.headers["x-tbh-agent-role"] ?? "";
      if (req.method === "POST" && req.url.endsWith("/responses")) {
        const request = JSON.parse(body);
        const last = request.input.findLast((item) => item.role === "user");
        note({ url: req.url, role, model: request.model, effort: request.reasoning?.effort, asked: textOf(last ?? {}).slice(-80) });
        res.writeHead(200, { "content-type": "text/event-stream" });
        let sequence = 0;
        await answer(request, role, (type, fields) => {
          if (res.destroyed) return false;
          res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...fields })}\n\n`);
          return true;
        });
        res.end();
        return;
      }
      note({ method: req.method, url: req.url });
      const models = req.url.endsWith("/models");
      res.writeHead(models ? 200 : 404, { "content-type": "application/json" });
      res.end(models ? '{"data":[{"id":"muse-wonder-1.0"}]}' : '{"error":{"message":"not found"}}');
    });
  })
  .listen(port, "127.0.0.1", () => note({ listening: port }));
