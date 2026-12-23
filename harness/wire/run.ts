// The WebSocket below RPC on two servers: handshakes, frames nobody should send, and texts that are not requests.
//   node wire/run.ts [--servers ts-src,blood] [--verbose]
import { parseArgs } from "node:util";

import { session } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target, type Server } from "../lib/server.ts";
import { deflater, frame, Raw } from "./raw.ts";

const { values: args } = parseArgs({
  options: { servers: { type: "string", default: "ts-src,blood" }, verbose: { type: "boolean", default: false } },
});
const PMD = "permessage-deflate; client_max_window_bits";
const probe = (id: string | number) => JSON.stringify({ _tag: "Request", id, tag: "server.probe", payload: {}, headers: [] });

type Case = (server: Server, token: string) => Promise<unknown>;
const cases: Record<string, Case> = {};

for (const [name, header] of Object.entries({
  none: undefined,
  chrome: PMD,
  "all parameters": 'permessage-deflate; server_no_context_takeover; client_no_context_takeover; server_max_window_bits=10; client_max_window_bits="11"',
  "second offer": "foo, permessage-deflate; server_max_window_bits=12, permessage-deflate",
  "another extension": "x-webkit-deflate-frame",
  empty: "",
  "unknown parameter": "permessage-deflate; nope",
  "bits out of range": "permessage-deflate; server_max_window_bits=16",
  "bits without a value": "permessage-deflate; server_max_window_bits",
  "a value where none belongs": "permessage-deflate; server_no_context_takeover=1",
  "a parameter twice": "permessage-deflate; client_max_window_bits; client_max_window_bits",
  "a trailing semicolon": "permessage-deflate;",
}))
  cases[`handshake: ${name}`] = async (server, token) => {
    const raw = await Raw.connect(server.origin, token, header);
    const seen = { status: raw.status, extensions: raw.extensions, body: raw.body };
    raw.end();
    return seen;
  };

/** Sends frames on a fresh connection and reports how it ends, or the answer to a probe behind them. */
const after = (extensions: string | undefined, make: () => Promise<Buffer[]> | Buffer[]): Case => async (server, token) => {
  const raw = await Raw.connect(server.origin, token, extensions);
  raw.write(...(await make()));
  await raw.until(() => raw.close !== null || raw.messages.length > 0, 2500);
  const seen = {
    close: raw.close,
    pongs: raw.pongs,
    answers: raw.messages.map((m) => ({ compressed: m.compressed, text: m.text.slice(0, 400) })),
  };
  raw.end();
  return seen;
};
const pressed = async (text: string | Buffer, options = {}) => deflater(options)(text);

cases["a compressed request"] = after(PMD, async () => [frame(await pressed(probe("1")), { rsv: 0x40 })]);
cases["fragments with a ping between"] = after(PMD, async () => {
  const body = await pressed(probe("1"));
  return [
    frame(body.subarray(0, 9), { rsv: 0x40, fin: false }),
    frame("still here", { opcode: 9 }),
    frame(body.subarray(9, 10), { opcode: 0, fin: false }),
    frame("", { opcode: 0, fin: false }),
    frame("", { opcode: 9 }),
    frame(body.subarray(10), { opcode: 0 }),
  ];
});
cases["a plain request where compression was agreed"] = after(PMD, () => [frame(probe("1"))]);
cases["a binary request"] = after(undefined, () => [frame(probe("1"), { opcode: 2 })]);
cases["a server that forgets"] = after("permessage-deflate; server_no_context_takeover", () => [frame(probe("1"))]);
cases["a window of 512 bytes"] = after("permessage-deflate; server_max_window_bits=9; client_max_window_bits=9", async () => [
  frame(await pressed(probe("1"), { windowBits: 9 }), { rsv: 0x40 }),
]);
cases["RSV1 without the extension"] = after(undefined, async () => [frame(await pressed(probe("1")), { rsv: 0x40 })]);
cases["RSV1 on a later fragment"] = after(PMD, async () => [frame("a", { fin: false }), frame("b", { opcode: 0, rsv: 0x40 })]);
cases["RSV1 on a ping"] = after(PMD, () => [frame("a", { opcode: 9, rsv: 0x40 })]);
cases["RSV2"] = after(PMD, () => [frame("a", { rsv: 0x20 })]);
cases["bytes that are not deflate"] = after(PMD, () => [frame(Buffer.from("ffffffffffff", "hex"), { rsv: 0x40 })]);
cases["a match before the first byte"] = after(PMD, () => [frame(Buffer.from("4a04134c010000", "hex"), { rsv: 0x40 })]);
cases["a compressed message cut short"] = after(PMD, async () => {
  const body = await pressed(probe("1").repeat(40));
  return [frame(body.subarray(0, body.length >> 1), { rsv: 0x40 })];
});
cases["150 MB of zeros in 150 KB"] = after(PMD, async () => [frame(await pressed(Buffer.alloc(150_000_000)), { rsv: 0x40 })]);
cases["3 MB of spaces around a request"] = after(PMD, async () => [
  frame(await pressed(" ".repeat(3_000_000) + probe("1")), { rsv: 0x40 }),
]);
cases["a frame that claims 200 MB"] = after(PMD, () => [frame("x", { length: 200_000_000n })]);
cases["a frame that claims 2^62"] = after(PMD, () => [frame("x", { length: 1n << 62n })]);
cases["an unmasked frame"] = after(undefined, () => [frame(probe("1"), { masked: false })]);
cases["text that is not UTF-8"] = after(undefined, () => [frame(Buffer.from([0x22, 0xc3, 0x28, 0x22]))]);
cases["compressed text that is not UTF-8"] = after(PMD, async () => [
  frame(await pressed(Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22])), { rsv: 0x40 }),
]);
cases["a continuation of nothing"] = after(undefined, () => [frame("a", { opcode: 0 })]);
cases["a new message inside another"] = after(undefined, () => [frame("a", { fin: false }), frame("b")]);
cases["a ping of 126 bytes"] = after(undefined, () => [frame("p".repeat(126), { opcode: 9 })]);
cases["a close without a code"] = after(undefined, () => [frame("", { opcode: 8 })]);
cases["a close with a code"] = after(undefined, () => [frame(Buffer.from([0x0f, 0xa0]), { opcode: 8 })]);
cases["a close with a bad code"] = after(undefined, () => [frame(Buffer.from([0x03, 0xed]), { opcode: 8 })]);

const request = (over: object) => JSON.stringify({ _tag: "Request", id: "1", tag: "server.probe", payload: {}, headers: [], ...over });
const texts: Record<string, string> = {
  "not JSON": "nope",
  "cut JSON": '{"_tag":"Request","id":"1"',
  "nothing": "",
  "blanks": "  ",
  "a trailing comma": '{"_tag":"Ping",}',
  "an unquoted key": '{_tag:"Ping"}',
  "text behind the value": '{"_tag":"Ping"} x',
  "a line break in a string": '{"_tag":"Pi\nng"}',
  "a bad escape": '{"_tag":"\\x"}',
  "a short \\u": '{"_tag":"\\u12"}',
  "null": "null",
  "a number": "5",
  "a string": '"Ping"',
  "an empty object": "{}",
  "an empty array": "[]",
  "null in an array": "[null]",
  "an unknown message": '{"_tag":"Nope"}',
  "a tag that is a number": '{"_tag":5}',
  "a request without an id": '{"_tag":"Request","tag":"server.probe","payload":{},"headers":[]}',
  "a request with an empty id": request({ id: "" }),
  "a request with a numeric id": request({ id: 7 }),
  "a request with a null id": request({ id: null }),
  "a request with an object id": request({ id: {} }),
  "a request without a tag": '{"_tag":"Request","id":"1","payload":{},"headers":[]}',
  "a request with a numeric tag": request({ tag: 5 }),
  "an unknown method": request({ tag: "server.nope" }),
  "a method with half a character": request({ tag: "server.\ud800" }),
  "an id with half a character": request({ id: "\udc00" }),
  "a request without headers": '{"_tag":"Request","id":"1","tag":"server.probe","payload":{}}',
  "a request without a payload": '{"_tag":"Request","id":"1","tag":"server.probe","headers":[]}',
  "an ack of nothing": '[{"_tag":"Ack","requestId":"99"},{"_tag":"Ping"}]',
  "an ack without an id": '[{"_tag":"Ack"},{"_tag":"Ping"}]',
  "an interrupt of nothing": '[{"_tag":"Interrupt","requestId":"99"},{"_tag":"Ping"}]',
  "an interrupt without an id": '[{"_tag":"Interrupt"},{"_tag":"Ping"}]',
  "a null payload": request({ payload: null }),
  "a payload of the wrong type": request({ tag: "orchestration.getThreadProjection", payload: 5 }),
  "a payload without its field": request({ tag: "orchestration.getThreadProjection", payload: {} }),
  "a field of the wrong type": request({ tag: "orchestration.getThreadProjection", payload: { threadId: 5 } }),
  "an empty id in a payload": request({ tag: "orchestration.getThreadProjection", payload: { threadId: "" } }),
  "half a character in a payload": request({ tag: "orchestration.getThreadProjection", payload: { threadId: "a\ud800b" } }),
  "a NUL in a payload": request({ tag: "orchestration.getThreadProjection", payload: { threadId: "a\u0000b" } }),
  "a wrong union": request({ tag: "orchestration.dispatchCommand", payload: { type: "nope" } }),
  "a union without a tag": request({ tag: "orchestration.dispatchCommand", payload: {} }),
  "a wrong literal": request({ tag: "projects.mutate", payload: { type: "project.create", commandId: 5 } }),
  "4000 nested arrays": `${"[".repeat(4000)}${"]".repeat(4000)}`,
  "4000 nested arrays in a payload": request({ payload: 0 }).replace('"payload":0', `"payload":${"[".repeat(4000)}${"]".repeat(4000)}`),
  "a number too large": request({ payload: 0 }).replace('"payload":0', '"payload":{"a":1e999}'),
};
for (const [name, text] of Object.entries(texts)) cases[`text: ${name}`] = after(undefined, () => [frame(text)]);

const api = await startFakeApi();
const names = args.servers.split(",");
const seen: Record<string, Record<string, string>> = {};
let deaths = 0;
await Promise.all(
  names.map(async (name) => {
    const server = await start(target(name), api.port);
    seen[name] = {};
    try {
      const { token, rpc } = await session(server);
      for (const [title, run] of Object.entries(cases)) {
        try {
          seen[name]![title] = JSON.stringify(await run(server, token)).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
        } catch (error) {
          seen[name]![title] = `failed: ${(error as Error).message}`;
        }
        try {
          process.kill(server.pid, 0);
        } catch {
          deaths++;
          console.log(`${name} DIED at: ${title}\n${server.output().slice(-2000)}`);
          break;
        }
      }
      rpc.close();
    } finally {
      await server.stop();
      removeRoot(server);
    }
  }),
);
api.stop();
let differ = 0;
const [first, ...others] = names;
for (const title of Object.keys(cases)) {
  const want = seen[first!]![title];
  const same = others.every((n) => seen[n]![title] === want);
  if (!same) differ++;
  if (same && !args.verbose) continue;
  console.log(`${same ? "same  " : "DIFFER"} ${title}\n    ${first}: ${want}`);
  if (!same) for (const n of others) console.log(`    ${n}: ${seen[n]![title]}`);
}
console.log(`${Object.keys(cases).length} cases, ${differ} differ, ${deaths} deaths`);
process.exit(differ || deaths ? 1 : 0);
