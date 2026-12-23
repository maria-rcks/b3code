// A Responses API on loopback for a signed-out `codex`. `startFakeResponses(codexHome)` writes the
// config.toml that points Codex at it. The last user message says what the model does:
//   [[slow:N:MS]]    N paragraphs `para0`, `para1` ..., one every MS
//   [[edit-files]]   adds the file `bench` with a patch
//   RUN[command]     runs a command
//   BACKGROUND[command]  runs a command and answers before it ends
//   SLOWLY           streams the reply over a second or so
//   LIMIT            a usage limit, as HTTP 429
//   MCP[tool:JSON]   calls the MCP tool of that name, its JSON arguments base64url
// Anything else is echoed; a compaction request gets a summary.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastUser = (body) =>
  (body.input ?? [])
    .filter((i) => i.type === "message" && i.role === "user")
    .at(-1)
    ?.content?.map((c) => c.text ?? "")
    .join("") ?? "";

// Codex takes this out of the shell and shows it as a file change; models it does not know get no patch tool.
const PATCH = "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: bench\n+edited by the fake model\n*** End Patch\nEOF";

export const startFakeResponses = async (codexHome) => {
  const seen = [];
  let calls = 0;
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (d) => (raw += d));
    request.on("end", async () => {
      if (!request.url.includes("/responses")) return response.writeHead(404).end("{}");
      const body = JSON.parse(raw);
      seen.push({ url: request.url, body });
      const n = ++calls;
      const user = lastUser(body);
      if (user.includes("LIMIT")) {
        response.writeHead(429, { "content-type": "application/json" });
        return response.end(JSON.stringify({ error: { type: "usage_limit_reached", message: "limit", plan_type: "plus", resets_at: 1893456000 } }));
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type, fields) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      send("response.created", { response: { id: `resp_${n}` } });
      // Codex can add a note on its background commands after the output.
      const input = body.input ?? [];
      const answered = input.slice(input.findLastIndex((i) => i.type === "message" && i.role === "user") + 1).some((i) => i.type?.endsWith("_output"));
      const command = user.includes("[[edit-files]]") ? PATCH : /(?:RUN|BACKGROUND)\[(.+?)\]/.exec(user)?.[1];
      const wait = user.includes("BACKGROUND[") ? { yield_time_ms: 250 } : {};
      const output = [];
      const mcp = /MCP\[([\w]+):([\w-]+)\]/.exec(user);
      // Codex offers a server's tools as one namespace.
      const space = mcp && (body.tools ?? []).find((t) => t.tools?.some((inner) => inner.name === mcp[1]));
      if (!answered && mcp) {
        const flat = (body.tools ?? []).find((t) => t.name?.endsWith(`__${mcp[1]}`));
        output.push({ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, ...(space ? { namespace: space.name, name: mcp[1] } : { name: flat?.name ?? mcp[1] }), arguments: Buffer.from(mcp[2], "base64url").toString() });
      } else if (!answered && command) {
        const shell = (body.tools ?? []).map((t) => t.name).find((name) => ["exec_command", "shell_command", "shell"].includes(name)) ?? "shell_command";
        const args = shell === "exec_command" ? { cmd: command, ...wait } : shell === "shell" ? { command: ["bash", "-lc", command] } : { command };
        output.push({ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: shell, arguments: JSON.stringify(args) });
      } else {
        const slow = /\[\[slow:(\d+):(\d+)\]\]/.exec(user);
        const summary = /summar/i.test(JSON.stringify(body.input?.at(-1) ?? "")) || request.url.endsWith("/compact");
        const parts = slow
          ? Array.from({ length: Number(slow[1]) }, (_, i) => `para${i}\n\n`)
          : ((summary ? "SUMMARY of the talk" : `ECHO ${user.slice(0, 60)}`).match(/.{1,6}/gs) ?? []);
        const pause = slow ? Number(slow[2]) : user.includes("SLOWLY") ? 80 : 0;
        const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "in_progress", content: [] };
        send("response.output_item.added", { output_index: 0, item });
        for (const delta of parts) {
          if (response.destroyed) return;
          send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta });
          if (pause) await sleep(pause);
        }
        output.push({ ...item, status: "completed", content: [{ type: "output_text", text: parts.join(""), annotations: [] }] });
      }
      send("response.output_item.done", { output_index: 0, item: output[0] });
      send("response.completed", {
        response: { id: `resp_${n}`, output, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 120 } },
      });
      response.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(
    path.join(codexHome, "config.toml"),
    `model = "gpt-5.4"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "http://127.0.0.1:${server.address().port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`,
  );
  return {
    seen,
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};
