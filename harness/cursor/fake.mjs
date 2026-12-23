// A loopback fake of the parts of Cursor's backend that the SDK's local agent uses: sign-in, the
// model catalog, and `agent.v1.AgentService` over RunSSE and BidiAppend. It plays the model: a word
// in the prompt says what the turn does, and tool calls are sent to the SDK to carry out.
//
//   STREAM          the reply arrives in three parts, 400 ms apart
//   SHELL[cmd]      runs `cmd` with the shell tool and replies with its output
//   BACKGROUND[cmd] starts `cmd` as a background shell and ends the turn
//   MCP[server:tool] calls a tool of an MCP server and replies with what it answered
//   HANG            says "working" and never ends
//
//   node fake.mjs PORT      then run the SDK with CURSOR_BACKEND_URL=http://127.0.0.1:PORT
// `GET /_log` returns every run request it saw.
import http from "node:http";

const varint = (n) => { const out = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; out.push(b); } while (v); return Buffer.from(out); };
const bytes = (no, value) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(value); return Buffer.concat([varint((no << 3) | 2), varint(b.length), b]); };
const int = (no, value) => Buffer.concat([varint(no << 3), varint(value)]);
const msg = (...parts) => Buffer.concat(parts);
const frame = (message, flags = 0) => { const head = Buffer.alloc(5); head[0] = flags; head.writeUInt32BE(message.length, 1); return Buffer.concat([head, message]); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every field of a protobuf message as `[number, wire type, value]`. */
const fields = (buf) => {
  const out = [];
  let at = 0;
  const read = () => { let v = 0n, s = 0n; for (;;) { const b = buf[at++]; v |= BigInt(b & 127) << s; if (b < 128) return Number(v); s += 7n; } };
  while (buf && at < buf.length) {
    const tag = read();
    const wire = tag & 7;
    if (wire === 0) out.push([tag >> 3, wire, read()]);
    else if (wire === 1) { out.push([tag >> 3, wire, buf.subarray(at, at + 8)]); at += 8; }
    else if (wire === 5) { out.push([tag >> 3, wire, buf.subarray(at, at + 4)]); at += 4; }
    else { const len = read(); out.push([tag >> 3, wire, buf.subarray(at, at + len)]); at += len; }
  }
  return out;
};
const field = (buf, no) => fields(buf).find((f) => f[0] === no)?.[2];
const path = (buf, ...nos) => nos.reduce((b, no) => (b === undefined ? undefined : field(b, no)), buf);
const text = (buf, ...nos) => path(buf, ...nos)?.toString() ?? "";

const log = [];
/** Turns each conversation has had, so a resumed agent is told apart from a new one. */
const turnsOf = new Map();
/** One per request id: what the SDK appended and who waits for it. */
const streams = new Map();
const stream = (id) => {
  if (!streams.has(id)) streams.set(id, { queue: [], waiting: undefined, early: new Map(), seqno: 0 });
  return streams.get(id);
};
// Appends are separate requests, so they are put back into `append_seqno` order.
const push = (id, seqno, message) => {
  const s = stream(id);
  s.early.set(seqno, message);
  for (; s.early.has(s.seqno); s.seqno++) {
    const next = s.early.get(s.seqno);
    s.early.delete(s.seqno);
    if (s.waiting) { const w = s.waiting; s.waiting = undefined; w(next); } else s.queue.push(next);
  }
};
const next = (s) => (s.queue.length ? Promise.resolve(s.queue.shift()) : new Promise((resolve) => (s.waiting = resolve)));

let execs = 0;
const run = async (id, response) => {
  response.writeHead(200, { "content-type": "application/connect+proto" });
  const s = stream(id);
  const send = (server) => response.write(frame(server));
  const update = (no, body) => send(bytes(1, bytes(no, body)));
  const say = (part) => update(1, bytes(1, part));
  let request;
  while (!(request = field(await next(s), 1)));
  const prompt = text(request, 2, 1, 1, 1);
  // With its own instructions T3 wraps what the user wrote, and a turn the SDK did not keep comes back
  // in front of the new message.
  const fresh = prompt.split("The new message, which may continue or change that request:").at(-1);
  const asked = (/<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(fresh)?.[1] ?? fresh.replace(/<(\w+)>[\s\S]*?<\/\1>/g, "")).trim();
  const conversation = text(request, 5);
  const turn = (turnsOf.get(conversation) ?? 0) + 1;
  turnsOf.set(conversation, turn);
  log.push({ conversation, turn, prompt, action: fields(field(request, 2)).map((f) => f[0]), model: text(request, 3, 1), stateBytes: field(request, 1)?.length ?? 0 });

  const end = async (reply) => {
    for (const part of reply) { say(part); await sleep(asked.includes("STREAM") ? 400 : 5); }
    // conversation_checkpoint_update { token_details { used_tokens, max_tokens } }
    send(bytes(3, bytes(5, msg(int(1, 1200 * turn), int(2, 200000)))));
    update(14, msg(int(1, 100), int(2, 7), int(3, 40), int(4, 0)));
    await sleep(20);
    response.end(frame(Buffer.from("{}"), 2));
  };
  /** Sends one `ExecServerMessage` and collects the client's answers until its stream closes. */
  const exec = async (no, args, callId) => {
    const execId = ++execs;
    // The SDK holds a tool's request until a checkpoint names its call (`pending_tool_calls`).
    send(bytes(3, bytes(4, JSON.stringify({ role: "assistant", content: [{ type: "tool-call", toolCallId: callId, toolName: "Tool", args: {} }] }))));
    send(bytes(2, msg(int(1, execId), bytes(15, `exec-${execId}`), bytes(no, args))));
    const answers = [];
    for (;;) {
      const client = await next(s);
      const result = field(client, 2);
      if (result && field(result, 1) === execId) {
        answers.push(result);
        if (no !== 14) return answers;
      }
      const control = field(client, 5);
      if (control && (path(control, 1, 1) === execId || path(control, 2, 1) === execId)) return answers;
    }
  };

  // A title or another generated text: no tools, and the answer the schema asks for.
  if (/^Generate a title|thread titles?/i.test(prompt)) return end([JSON.stringify({ title: "Named by the fake", needsRefinement: false })]);
  update(4, bytes(1, "Thinking."));
  update(5, int(1, 3));

  // A turn the SDK did not keep comes back in front of the next prompt, so a word counts at the end.
  const shell = /SHELL\[([^\]]+)\]\s*$/.exec(asked);
  const background = /BACKGROUND\[([^\]]+)\]\s*$/.exec(asked);
  const mcp = /MCP\[([\w-]+):([\w-]+)\]\s*$/.exec(asked);
  if (/HANG here\s*$/.test(asked)) return void say("working");
  if (shell) {
    const callId = `call-${turn}-${execs + 1}`;
    const args = msg(bytes(1, shell[1]), bytes(2, ""), int(3, 30000), bytes(4, callId), bytes(21, conversation));
    update(2, msg(bytes(1, callId), bytes(2, bytes(1, bytes(1, args))), bytes(3, "model-call")));
    const answers = await exec(14, args, callId);
    let stdout = "", code = -1, rejected = "";
    for (const answer of answers) {
      const event = field(answer, 14);
      if (!event) continue;
      stdout += text(event, 1, 1);
      if (field(event, 3) !== undefined) code = path(event, 3, 1) ?? 0;
      for (const no of [5, 6, 9]) if (field(event, no) !== undefined) rejected = `refused(${no})`;
    }
    const success = msg(bytes(1, shell[1]), bytes(2, ""), int(3, Math.max(code, 0)), bytes(5, stdout));
    update(3, msg(bytes(1, callId), bytes(2, bytes(1, msg(bytes(1, args), bytes(2, bytes(code === 0 ? 1 : 2, success))))), bytes(3, "model-call")));
    return end([rejected || `shell ${code}: ${stdout.trim()}`]);
  }
  if (background) {
    const callId = `call-${turn}-bg`;
    const args = msg(bytes(1, background[1]), bytes(2, ""), int(3, 0), bytes(4, callId), int(11, 1));
    update(2, msg(bytes(1, callId), bytes(2, bytes(1, bytes(1, args))), bytes(3, "model-call")));
    const [answer] = await exec(16, msg(bytes(1, background[1]), bytes(2, ""), bytes(3, callId), bytes(13, conversation)), callId);
    const started = path(answer, 16, 1);
    const shellId = field(started, 1) ?? 0;
    const success = msg(bytes(1, background[1]), bytes(2, ""), bytes(5, ""), int(9, shellId));
    update(3, msg(bytes(1, callId), bytes(2, bytes(1, msg(bytes(1, args), bytes(2, msg(bytes(1, success), int(102, 1)))))), bytes(3, "model-call")));
    return end([started ? "started in the background" : `the background shell did not start: ${fields(field(answer, 16)).map((f) => `${f[0]} ${f[2].toString().slice(0, 200)}`).join()}`]);
  }
  if (mcp) {
    const [, server, tool] = mcp;
    const callId = `call-${turn}-mcp`;
    const args = msg(bytes(1, `${server}-${tool}`), bytes(3, callId), bytes(4, server), bytes(5, tool), int(8, 1));
    update(2, msg(bytes(1, callId), bytes(2, bytes(15, bytes(1, args))), bytes(3, "model-call")));
    const [answer] = await exec(11, args, callId);
    const result = field(answer, 11);
    // McpResult { success { content[] { text { text } } } }
    const said = fields(field(result, 1)).filter((f) => f[0] === 1).map((f) => text(f[2], 1, 1)).join("");
    update(3, msg(bytes(1, callId), bytes(2, bytes(15, msg(bytes(1, args), bytes(2, result ?? Buffer.alloc(0))))), bytes(3, "model-call")));
    return end([said ? `mcp: ${said}` : `mcp failed: ${fields(result).map((f) => `${f[0]} ${f[2].toString().slice(0, 200)}`).join()}`]);
  }
  if (asked.includes("STREAM")) return end([`reply ${turn}: first paragraph\n\n`, "second paragraph\n\n", "third"]);
  return end([`reply ${turn}`]);
};

http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (c) => chunks.push(c));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const json = (value, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
    if (process.env.FAKE_LOG) console.error(request.method, request.url, body.length);
    switch (request.url.split("?")[0]) {
      case "/_log": return json(log);
      case "/auth/exchange_user_api_key": return json({ accessToken: "synthetic-access-token" });
      case "/v1/models": return json({ items: [{ id: "composer-2.5", displayName: "Composer 2.5" }] });
      case "/v1/me": return json({ apiKeyName: "Fake key", createdAt: "2026-01-01T00:00:00Z", userEmail: "fake@example.com" });
      // The run request's id arrives in a BidiRequestId inside a Connect envelope.
      case "/agent.v1.AgentService/RunSSE": return void run(text(body.subarray(5), 1), response);
      case "/aiserver.v1.BidiService/BidiAppend": {
        const id = text(body, 2, 1);
        const message = field(body, 4) ?? Buffer.from(text(body, 1), "hex");
        push(id, field(body, 3) ?? 0, message);
        response.writeHead(200, { "content-type": "application/proto" });
        return response.end();
      }
      default:
        // The account is in no team: every other RPC answers with its empty message.
        if (/^\/aiserver\.v1\.\w+Service\//.test(request.url)) {
          response.writeHead(200, { "content-type": request.headers["content-type"] ?? "application/proto" });
          return response.end(request.headers["content-type"]?.includes("json") ? "{}" : "");
        }
        return json({ code: "unimplemented" }, 404);
    }
  });
}).listen(Number(process.argv[2] ?? 4899), "127.0.0.1", () => console.log("ready"));
