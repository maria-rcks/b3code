// What a real agent CLI needs to run a script without an account: its config in the server's HOME, the
// server's settings, a model and a fake chat-completions API. PROVIDER names one of `PROVIDERS`.
//   [[slow:N:MS]]     N paragraphs `para0`, `para1` ..., one every MS
//   [[edit-files]]    writes the file `bench/<n>.md` with the agent's own tool, then answers
//   RUN[command]      runs a command, then answers
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import { SERVER_DIR } from "./server.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (content: any): string =>
  typeof content === "string" ? content : (content ?? []).map((part: any) => part.text ?? "").join("");

export const startFakeChat = async () => {
  let calls = 0;
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", async () => {
      if (!request.url!.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(JSON.stringify({ data: [] }));
      }
      const body = JSON.parse(raw);
      const n = ++calls;
      const messages: any[] = body.messages ?? [];
      const at = messages.findLastIndex((m) => m.role === "user");
      const user = textOf(messages[at]?.content);
      const answered = messages.slice(at + 1).some((m) => m.role === "tool");
      const tools: any[] = (body.tools ?? []).map((t: any) => t.function);
      const tool = (name: string) => tools.find((t) => t.name === name);
      const args = (t: any, values: Record<string, string>) =>
        Object.fromEntries(Object.keys(t.parameters?.properties ?? {}).flatMap((key) => (key in values ? [[key, values[key]]] : [])));
      const command = /RUN\[(.+?)\]/.exec(user)?.[1];
      let called: { name: string; args: object } | undefined;
      if (!answered && user.includes("[[edit-files]]") && tool("write")) {
        const file = `bench/${n}.md`;
        called = { name: "write", args: args(tool("write"), { filePath: file, path: file, content: "edited by the fake model\n" }) };
      } else if (!answered && command && tool("bash")) called = { name: "bash", args: args(tool("bash"), { command, description: "run it" }) };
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

export const PROVIDERS: Record<string, Provider> = {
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
