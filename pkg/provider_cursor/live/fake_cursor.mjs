// A loopback fake of the parts of Cursor's backend one text turn needs, for the live check.
// node fake_cursor.mjs PORT   (then run the worker with CURSOR_BACKEND_URL=http://127.0.0.1:PORT)
import http from "node:http";

const varint = (n) => { const out = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; out.push(b); } while (v); return Buffer.from(out); };
const bytes = (no, value) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(value); return Buffer.concat([varint((no << 3) | 2), varint(b.length), b]); };
const int = (no, value) => Buffer.concat([varint(no << 3), varint(value)]);
const frame = (message, flags = 0) => { const head = Buffer.alloc(5); head[0] = flags; head.writeUInt32BE(message.length, 1); return Buffer.concat([head, message]); };
const update = (no, body) => frame(bytes(1, bytes(no, body)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The first length-delimited field `no` of a protobuf message. */
const field = (buf, no) => {
  let at = 0;
  const read = () => { let v = 0n, s = 0n; for (;;) { const b = buf[at++]; v |= BigInt(b & 127) << s; if (b < 128) return Number(v); s += 7n; } };
  while (at < buf.length) {
    const tag = read();
    const wire = tag & 7;
    if (wire === 0) read();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else { const len = read(); const part = buf.subarray(at, at + len); at += len; if (tag >> 3 === no) return part; }
  }
  return undefined;
};
const path = (buf, ...nos) => nos.reduce((b, no) => (b === undefined ? undefined : field(b, no)), buf);

let turns = 0;
// The run request can arrive before the stream that answers it.
const waiting = [];
const inbox = [];
const said = (text) => { const next = waiting.shift(); if (next) next(text); else inbox.push(text); };

const run = async (response) => {
  response.writeHead(200, { "content-type": "application/connect+proto" });
  const prompt = inbox.length > 0 ? inbox.shift() : await new Promise((resolve) => waiting.push(resolve));
  turns += 1;
  response.write(update(4, bytes(1, "Thinking.")));
  response.write(update(5, int(1, 3)));
  if (prompt.includes("wait forever")) return; // until the client cancels
  for (const part of [`turn ${turns} `, "from the fake"]) { response.write(update(1, bytes(1, part))); await sleep(20); }
  // conversation_checkpoint_update { token_details { used_tokens, max_tokens } }
  response.write(frame(bytes(3, bytes(5, Buffer.concat([int(1, 1200 * turns), int(2, 200000)])))));
  response.write(update(14, Buffer.concat([int(1, 100), int(2, 7), int(3, 40), int(4, 0)])));
  await sleep(20);
  response.end(frame(Buffer.from("{}"), 2));
};

http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (c) => chunks.push(c));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const json = (value, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
    if (process.env.FAKE_LOG) console.error(request.method, request.url, body.length);
    switch (request.url) {
      case "/auth/exchange_user_api_key": return json({ accessToken: "synthetic-access-token" });
      case "/v1/models": return json({ items: [{ id: "composer-2.5", displayName: "Composer 2.5" }] });
      case "/v1/me": return json({ apiKeyName: "Live key", createdAt: "2026-01-01T00:00:00Z", userEmail: "live@example.com" });
      case "/agent.v1.AgentService/RunSSE": return void run(response);
      case "/aiserver.v1.BidiService/BidiAppend": {
        const hex = field(body, 1);
        const message = field(body, 4) ?? Buffer.from(hex?.toString() ?? "", "hex");
        // run_request.action.user_message_action.user_message.text
        const text = path(message, 1, 2, 1, 1, 1);
        if (process.env.FAKE_LOG) console.error("  append", message.subarray(0, 60).toString("latin1").replace(/[^ -~]/g, "."), text?.toString().slice(0, 80));
        if (path(message, 1, 2) !== undefined) said(text?.toString() ?? "");
        response.writeHead(200, { "content-type": "application/proto" });
        return response.end();
      }
      default: return json({ code: "unimplemented" }, 404);
    }
  });
}).listen(Number(process.argv[2] ?? 4899), "127.0.0.1", () => console.log("ready"));
