// A fake Messages API in its own process, so its timers never share an event loop with the client.
// Reply shape is picked by markers in the prompt:
//   [[edit-files]]      a short reply ending in a Write tool call, then a short answer
//   [[slow:N:M]]        N one-word paragraphs, one every M ms
//   [[tokens:N]]        the reply reports N input tokens, written to a five-minute prompt cache
//   [[limit:SECONDS]]   refused at a usage limit that ends so long from now; only the first request
//   [[tool:NAME:JSON]]  a short reply ending in that tool call (base64url JSON input), then a short answer
//   [[job:JSON]]        a structured-output job (title, branch name) answers with this object
// GET /_log?from=K returns request records; /_stats reports this process's own loop delay and CPU.
import * as http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";

import { now, sleep } from "./clock.ts";

interface Entry {
  i: number;
  at: number;
  agent: boolean;
  marker: string | undefined;
  toolResult: boolean;
  /** What the model was told since it last spoke, for runs that compare prompts. */
  prompt?: string;
  endedAt?: number;
  /** The rest of what shapes an answer, kept when FAKE_KEEP_REQUESTS is set. */
  request?: string;
  /** When each word of a slow reply was written. */
  words?: number[];
}

const log: Entry[] = [];
const refused = new Set<string>();
const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://x");
  const json = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/_log") return json(200, log.slice(Number(url.searchParams.get("from") ?? 0)));
  if (url.pathname === "/_stats") {
    const usage = process.cpuUsage();
    return json(200, {
      cpuMs: (usage.user + usage.system) / 1000,
      loopDelayP99Ms: Math.max(0, delay.percentile(99) / 1e6 - 10),
    });
  }
  if (url.pathname.includes("count_tokens")) return json(200, { input_tokens: 100 });
  if (!url.pathname.startsWith("/v1/messages"))
    return json(404, { type: "error", error: { type: "not_found_error" } });
  const chunks: Buffer[] = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => void reply(Buffer.concat(chunks).toString(), response, json));
});

const reply = async (
  raw: string,
  response: http.ServerResponse,
  json: (status: number, body: unknown) => void,
) => {
  const body = JSON.parse(raw || "{}");
  const last = body.messages?.findLast((m: any) => m.role === "user")?.content;
  const entry: Entry = {
    i: log.length,
    at: now(),
    // Title and branch-name jobs carry only their structured-output tool; the agent carries many.
    agent: body.stream === true && (body.tools?.length ?? 0) > 1,
    // A follow-up carries the thread's earlier prompts too, so the newest marker is the turn's.
    marker: [...raw.matchAll(/bench-run-\d+/g)].at(-1)?.[0],
    toolResult: Array.isArray(last) && last.some((block: any) => block?.type === "tool_result"),
  };
  log.push(entry);
  const model = body.model ?? "claude-haiku-4-5";
  const id = `msg_bench_${log.length}`;
  const message = {
    id,
    type: "message",
    role: "assistant",
    model,
    stop_sequence: null,
  };
  if (body.stream !== true) {
    return json(200, {
      ...message,
      content: [{ type: "text", text: "Bench reply" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 2 },
    });
  }
  // Markers count only in the newest user message, so earlier turns cannot change this reply.
  // Everything since the model last spoke: the CLI may follow the prompt with messages of its own.
  const messages: any[] = body.messages ?? [];
  const spoke = messages.map((m) => m.role).lastIndexOf("assistant");
  const newest = JSON.stringify(messages.slice(spoke + 1));
  if (entry.agent && !entry.toolResult) {
    entry.prompt = newest;
    if (process.env.FAKE_KEEP_REQUESTS) entry.request = JSON.stringify({ model: body.model, system: body.system, messages, tools: body.tools });
  }
  const limit = /\[\[limit:(\d+)\]\]/.exec(newest);
  if (limit && entry.agent && !refused.has(limit[0])) {
    refused.add(limit[0]);
    // As a gateway words it: without a subscription the reset time is only in the text.
    response.writeHead(429, { "content-type": "application/json", "x-should-retry": "false" });
    const message = `All credentials for model ${body.model} are cooling down (reset after ${limit[1]}s)`;
    response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } }));
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (name: string, data: object) =>
    response.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`);
  const slow = [...newest.matchAll(/\[\[slow:(\d+):(\d+)\]\]/g)].at(-1);
  const cwd = /Primary working directory: ([^\\"\n]+)/.exec(raw)?.[1]?.trim();
  const edit = entry.agent && newest.includes("[[edit-files]]") && !entry.toolResult && cwd !== undefined;
  let tool = entry.agent && !entry.toolResult ? /\[\[tool:([\w-]+):([\w-]+)\]\]/.exec(newest) : null;
  const job = !entry.agent && !entry.toolResult && (body.tools ?? []).some((t: any) => t.name === "StructuredOutput") ? /\[\[job:([\w-]+)\]\]/.exec(newest) : null;
  if (job) {
    tool = ["", "StructuredOutput", job[1]!] as unknown as RegExpExecArray;
    // Jobs keep what they were asked, so two servers' prompts can be compared.
    entry.prompt = newest;
  }
  const tokens = Number(/\[\[tokens:(\d+)\]\]/.exec(newest)?.[1] ?? 0);
  const words = slow ? Number(slow[1]) : edit ? 150 : 40;
  const gap = slow ? Number(slow[2]) : edit ? 10 : 5;
  send("message_start", {
    message: { ...message, content: [], stop_reason: null, usage: tokens > 0 ? { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: tokens, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: tokens, ephemeral_1h_input_tokens: 0 } } : { input_tokens: 100, output_tokens: 1 } },
  });
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  if (slow) entry.words = [];
  for (let word = 0; word < words; word++) {
    // A slow reply's first word goes out at once, so first-word latency has no built-in delay.
    if (!slow || word > 0) await sleep(gap);
    if (response.destroyed) return;
    entry.words?.push(now());
    send("content_block_delta", {
      index: 0,
      // Slow replies are one paragraph per word: paragraph streaming delivers each as it ends.
      delta: { type: "text_delta", text: slow ? `para${word}\n\n` : `${word ? " " : ""}word${word}` },
    });
  }
  send("content_block_stop", { index: 0 });
  if (edit) {
    send("content_block_start", {
      index: 1,
      content_block: { type: "tool_use", id: `toolu_bench_${log.length}`, name: "Write", input: {} },
    });
    send("content_block_delta", {
      index: 1,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify({
          file_path: `${cwd}/bench/${entry.marker ?? `turn-${log.length}`}.md`,
          content: Array.from({ length: 40 }, (_, line) => `line ${line} of ${id}`).join("\n"),
        }),
      },
    });
    send("content_block_stop", { index: 1 });
  }
  if (tool) {
    send("content_block_start", { index: 1, content_block: { type: "tool_use", id: `toolu_bench_${log.length}`, name: tool[1], input: {} } });
    send("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: Buffer.from(tool[2]!, "base64url").toString() } });
    send("content_block_stop", { index: 1 });
  }
  send("message_delta", {
    delta: { stop_reason: edit || tool ? "tool_use" : "end_turn", stop_sequence: null },
    usage: { output_tokens: words },
  });
  entry.endedAt = now();
  send("message_stop", {});
  response.end();
};

server.listen(0, "127.0.0.1", () => {
  console.log((server.address() as { port: number }).port);
});
