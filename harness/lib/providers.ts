// What a real agent CLI needs to run a script without an account: its config in the server's HOME, the
// server's settings, a model and a fake chat-completions API. PROVIDER names one of `PROVIDERS`.
//   [[slow:N:MS]]     N paragraphs `para0`, `para1` ..., one every MS
//   [[edit-files]]    writes the file `bench/<n>.md` with the agent's own tool, then answers
//   RUN[command]      runs a command, then answers
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import { SERVER_DIR } from "./server.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (content: any): string =>
  typeof content === "string" ? content : (content ?? []).map((part: any) => part.text ?? "").join("");

/** The Responses API as Muse speaks it. */
const responses = async (body: any, n: number, response: http.ServerResponse, role: string) => {
  const input: any[] = body.input ?? [];
  const at = input.findLastIndex((item) => item.role === "user");
  const user = textOf(input[at]?.content);
  const answered = input.slice(at + 1).some((item) => item.type === "function_call_output");
  const command = user.includes("[[edit-files]]") ? "mkdir -p bench && echo edited > bench/file.md" : /RUN\[(.+?)\]/.exec(user)?.[1];
  response.writeHead(200, { "content-type": "text/event-stream" });
  let sequence = 0;
  const send = (type: string, fields: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...fields })}\n\n`);
  const made = { id: `r${n}`, object: "response", model: body.model, status: "in_progress", output: [] as object[] };
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 120 };
  send("response.created", { response: made });
  const finish = (item: object) => {
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { ...made, status: "completed", output: [item], usage } });
    response.end();
  };
  // After each turn Muse asks a side agent whether to remind the main one of its goal.
  const reminder = role.startsWith("reminder");
  if (reminder || (command && !answered)) {
    const called = { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, namespace: "muse", name: reminder ? "submit_reminder_decision" : "bash" };
    const args = JSON.stringify(reminder ? { decision: "none", reason: "nothing to add" } : { command });
    send("response.output_item.added", { output_index: 0, item: { ...called, arguments: "", status: "in_progress" } });
    send("response.function_call_arguments.delta", { output_index: 0, item_id: called.id, delta: args });
    send("response.function_call_arguments.done", { output_index: 0, item_id: called.id, arguments: args });
    return finish({ ...called, arguments: args, status: "completed" });
  }
  const slow = answered ? null : /\[\[slow:(\d+):(\d+)\]\]/.exec(user);
  const parts = slow ? Array.from({ length: Number(slow[1]) }, (_, i) => `para${i}\n\n`) : Array.from({ length: 20 }, (_, i) => `${i ? " " : ""}word${i}`);
  const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "in_progress", content: [] as object[] };
  send("response.output_item.added", { output_index: 0, item });
  send("response.content_part.added", { output_index: 0, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
  for (const [i, delta] of parts.entries()) {
    if (i > 0) await sleep(slow ? Number(slow[2]) : 5);
    if (response.destroyed) return;
    send("response.output_text.delta", { output_index: 0, item_id: item.id, content_index: 0, delta });
  }
  const text = parts.join("");
  send("response.output_text.done", { output_index: 0, item_id: item.id, content_index: 0, text });
  finish({ ...item, status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
};

export const startFakeChat = async () => {
  let calls = 0;
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", async () => {
      if (process.env.API_LOG) console.log(new Date().toISOString().slice(14, 23), request.method, request.url, request.headers["x-tbh-agent-role"] ?? "", raw.length, textOf(JSON.parse(raw || "{}").input?.at?.(-1)?.content).slice(-120).replaceAll("\n", " "));
      if (request.method === "POST" && request.url!.endsWith("/responses")) return responses(JSON.parse(raw), ++calls, response, String(request.headers["x-tbh-agent-role"] ?? ""));
      if (!request.url!.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(JSON.stringify({ data: request.url!.includes("muse") ? [{ id: "muse-wonder-1.0" }] : [] }));
      }
      const body = JSON.parse(raw);
      const n = ++calls;
      const messages: any[] = body.messages ?? [];
      const at = messages.findLastIndex((m) => m.role === "user");
      const user = textOf(messages[at]?.content);
      const answered = messages.slice(at + 1).some((m) => m.role === "tool");
      const tools: any[] = (body.tools ?? []).map((t: any) => t.function);
      const tool = (...names: string[]) => tools.find((t) => names.includes(t.name));
      const shell = tool("bash", "shell");
      const args = (t: any, values: Record<string, string>) =>
        Object.fromEntries(Object.keys(t.parameters?.properties ?? {}).flatMap((key) => (key in values ? [[key, values[key]]] : [])));
      const command = /RUN\[(.+?)\]/.exec(user)?.[1];
      let called: { name: string; args: object } | undefined;
      if (!answered && user.includes("[[edit-files]]") && tool("write")) {
        const file = `bench/${n}.md`;
        called = { name: "write", args: args(tool("write"), { filePath: file, path: file, content: "edited by the fake model\n" }) };
      } else if (!answered && command && shell) called = { name: shell.name, args: args(shell, { command, description: "run it" }) };
      const slow = called || answered ? null : /\[\[slow:(\d+):(\d+)\]\]/.exec(user);
      const parts = slow ? Array.from({ length: Number(slow[1]) }, (_, i) => `para${i}\n\n`) : Array.from({ length: 20 }, (_, i) => `${i ? " " : ""}word${i}`);
      const usage = { prompt_tokens: 100, completion_tokens: parts.length, total_tokens: 100 + parts.length };
      if (body.stream !== true) {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(JSON.stringify({ id: `c${n}`, object: "chat.completion", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Fake reply" } }], usage }));
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: object, finish: string | null = null, more: object = {}) =>
        response.write(`data: ${JSON.stringify({ id: `c${n}`, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`);
      send({ role: "assistant", content: "" });
      if (called) send({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: called.name, arguments: JSON.stringify(called.args) } }] });
      else
        for (const [i, content] of parts.entries()) {
          if (i > 0) await sleep(slow ? Number(slow[2]) : 5);
          if (response.destroyed) return;
          send({ content });
        }
      send({}, called ? "tool_calls" : "stop", { usage });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as { port: number }).port,
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};

export interface Provider {
  modelSelection: { instanceId: string; model: string };
  settings: object;
  /** Writes the CLI's config. */
  prepare: (home: string, project: string, port: number) => void;
}

const write = (file: string, value: object) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const instances = (id: string, driver: string, config: object) => ({ providerInstances: { [id]: { driver, enabled: true, config } } });

/** Installed by hand on the VM: `npm i @opencode/cli@2` in ~/clis/oc2, Muse's Linux binary as ~/clis/muse/muse. */
const CLIS = process.env.CLIS ?? path.join(os.homedir(), "clis");

export const PROVIDERS: Record<string, Provider> = {
  opencode2: {
    modelSelection: { instanceId: "opencode", model: "fake/fake-1" },
    settings: instances("opencode", "opencode", { enabled: true, binaryPath: path.join(CLIS, "oc2/node_modules/.bin/opencode") }),
    prepare: (home, project, port) => PROVIDERS.opencode!.prepare(home, project, port),
  },
  muse: {
    modelSelection: { instanceId: "muse", model: "muse-wonder-1.0" },
    settings: instances("muse", "muse", { enabled: true, binaryPath: "~/muse" }),
    // The server starts `muse serve ...`; the wrapper adds the fake API and the model.
    prepare: (home, _project, port) => {
      const muse = path.join(CLIS, "muse/muse");
      fs.writeFileSync(
        path.join(home, "muse"),
        `#!/bin/sh\n[ "$1" = serve ] || exec "${muse}" "$@"\nshift\nexport META_API_KEY=fake-key-for-the-fake-api\nexec "${muse}" serve --model muse-wonder-1.0 -c 'endpoint_transport.base_url="http://127.0.0.1:${port}/v1"' "$@"\n`,
        { mode: 0o755 },
      );
    },
  },
  opencode: {
    modelSelection: { instanceId: "opencode", model: "fake/fake-1" },
    settings: instances("opencode", "opencode", { enabled: true, binaryPath: "opencode" }),
    prepare: (home, _project, port) =>
      write(path.join(home, ".config/opencode/opencode.json"), {
        autoupdate: false,
        share: "disabled",
        model: "fake/fake-1",
        small_model: "fake/fake-1",
        provider: {
          fake: {
            npm: "@ai-sdk/openai-compatible",
            name: "Fake",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "none" },
            models: { "fake-1": { name: "Fake 1", tool_call: true, limit: { context: 100000, output: 4096 } } },
          },
        },
      }),
  },
  pi: {
    modelSelection: { instanceId: "pi", model: "fake/model-one" },
    settings: instances("pi", "pi", { enabled: true, binaryPath: "pi" }),
    prepare: (home, _project, port) => {
      const model = { id: "model-one", name: "Model One", reasoning: false, contextWindow: 100000, maxTokens: 4000 };
      write(path.join(home, ".pi/agent/models.json"), { providers: { fake: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "none", models: [model] } } });
      write(path.join(home, ".pi/agent/settings.json"), { defaultProvider: "fake", defaultModel: "model-one" });
    },
  },
  replay: {
    modelSelection: { instanceId: "devReplay", model: "showcase" },
    settings: instances("devReplay", "acpRegistry", { source: "local", commandPath: process.execPath, commandArgs: [path.join(SERVER_DIR, "scripts/dev-replay-agent.ts")] }),
    prepare: () => {},
  },
};
