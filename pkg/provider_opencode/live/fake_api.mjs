// A model API for the live check: OpenAI-compatible chat completions that answer by the last user
// message. `node fake_api.mjs PORT`. No network, no keys.
import * as http from "node:http";

const port = Number(process.argv[2] ?? 9911);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join(""));

function plan(body) {
  const messages = body.messages ?? [];
  const last = messages.at(-1);
  const user = textOf(messages.findLast((message) => message.role === "user")?.content);
  const tools = (body.tools ?? []).map((tool) => tool.function.name);
  if (tools.length === 0) return { words: ["Live ", "title"] };
  if (last.role === "tool") {
    const said = textOf(last.content);
    return { words: ["The tool said: ", said.trim().slice(0, 60)] };
  }
  if (user.includes("RUN_COMMAND")) return { call: ["bash", { command: "echo from-the-shell", description: "Print a word" }] };
  if (user.includes("DELEGATE")) {
    return { call: ["task", { description: "Say child", prompt: "Reply CHILD", subagent_type: "general" }] };
  }
  if (user.includes("ASK_ME")) {
    return {
      call: ["question", { questions: [{ question: "Tea or coffee?", header: "Drink", options: [{ label: "Tea", description: "Hot" }, { label: "Coffee", description: "Hotter" }] }] }],
    };
  }
  if (user.includes("CHILD")) return { words: ["CHILD", "_OK"] };
  if (user.includes("SLOWLY")) return { words: Array.from({ length: 200 }, (_, index) => `word${index} `), every: 100 };
  if (user.includes("BREAK")) return { status: 429 };
  return { words: ["Hello ", "from ", "the ", "fake ", "model"], every: 30 };
}

http
  .createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const step = plan(body);
    if (process.env.FAKE_LOG) console.log(request.url, JSON.stringify(step).slice(0, 120));
    if (step.status) {
      response.writeHead(step.status, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: { message: "The fake quota is used up", type: "insufficient_quota", code: "insufficient_quota" } }));
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish = null, usage) =>
      response.write(`data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
    send({ role: "assistant", content: "" });
    if (step.call) {
      send({ tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: step.call[0], arguments: JSON.stringify(step.call[1]) } }] });
    }
    for (const word of step.words ?? []) {
      if (response.destroyed) return;
      send({ content: word });
      await wait(step.every ?? 5);
    }
    send({}, step.call ? "tool_calls" : "stop", { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, prompt_tokens_details: { cached_tokens: 40 } });
    response.end("data: [DONE]\n\n");
  })
  .listen(port, "127.0.0.1", () => console.log(`fake model API on ${port}`));
