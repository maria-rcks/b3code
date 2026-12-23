// Sends sampled payloads of every RPC method to one server: refusals must read as TypeScript's, and nothing may end
// the process, half characters and numbers past every range included.
//   tools/contracts-gen/payloads.sh ~/t3code ~/payloads.ndjson   # once
//   node wire/payloads.ts [--server blood] [--file ~/payloads.ndjson] [--show 40]
import * as fs from "node:fs";
import * as os from "node:os";
import { parseArgs } from "node:util";

import { session } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: "blood" },
    file: { type: "string", default: `${os.homedir()}/payloads.ndjson` },
    show: { type: "string", default: "40" },
    from: { type: "string", default: "0" },
    only: { type: "string", default: "." },
  },
});
// These would change the machine or stop the server.
const SKIP = /update|install|reclaim|restart|shutdown|cleanup|delete|removeTool/i;
interface Case {
  method: string;
  kind: string;
  input: string;
  refusal?: string;
}
const cases: Case[] = fs
  .readFileSync(args.file, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l))
  .filter((c: Case) => !SKIP.test(c.method) && new RegExp(args.only).test(c.method));
// The same payloads with half characters, NULs and separators inside every string.
const ODD = ["\\ud800", "\\udc00\\ud800", "\\u0000", "\\u2028", "\\uffff", "\\ud83d"];
let turn = 0;
const odd = cases
  .filter((c) => c.kind !== "mutated" && c.input.includes('"'))
  .map((c) => ({ ...c, kind: "odd", refusal: undefined, input: c.input.replace(/"((?:[^"\\]|\\.)*)"(?!:)/g, (_, s) => `"${s}${ODD[turn++ % ODD.length]}"`) }));
const all: Case[] = [...cases, ...odd];

const api = await startFakeApi();
let server = await start(target(args.server), api.port);
let { token, rpc } = await session(server);
const counts = { sent: 0, refused: 0, sameText: 0, accepted: 0, wrongly: 0, deaths: 0, silent: 0 };
const differing = new Map<string, string[]>();
const alive = () => {
  try {
    process.kill(server.pid, 0);
    return true;
  } catch {
    return false;
  }
};
const batch = async (list: Case[]) => {
  const client = await Rpc.connect(server.origin, token);
  let id = 0;
  const answers = new Map<string, any>();
  let wake = () => {};
  client.socket.addEventListener("message", (event) => {
    for (const m of [JSON.parse(event.data as string)].flat()) if (m._tag === "Exit") answers.set(m.requestId, m.exit);
    wake();
  });
  for (const c of list)
    client.socket.send(`{"_tag":"Request","id":"p${id++}","tag":"${c.method}","payload":${c.input},"headers":[]}`);
  const until = Date.now() + 2500;
  const due = list.filter((c) => c.refusal !== undefined).length;
  while (Date.now() < until && client.socket.readyState === WebSocket.OPEN) {
    if (answers.size >= list.length || (Date.now() > until - 2300 && answers.size >= due)) break;
    await Promise.race([new Promise<void>((r) => (wake = r)), new Promise((r) => setTimeout(r, 100))]);
  }
  client.close();
  list.forEach((c, i) => {
    counts.sent++;
    const exit = answers.get(`p${i}`);
    const died = exit?._tag === "Failure" ? exit.cause.find((x: any) => x._tag === "Die")?.defect : undefined;
    if (c.refusal === undefined) return void counts.accepted++;
    counts.refused++;
    if (exit === undefined) return void counts.silent++;
    if (died === c.refusal) return void counts.sameText++;
    if (typeof died !== "string") counts.wrongly++;
    const kind = `${c.refusal.split("\n")[0]!.slice(0, 160)}  |  ${String(typeof died === "string" ? died.split("\n")[0] : JSON.stringify(exit)).slice(0, 160)}`;
    differing.set(kind, [...(differing.get(kind) ?? []), `${c.method} ${c.input.slice(0, 200)}`]);
  });
};
for (let i = Number(args.from); i < all.length; i += 40) {
  const list = all.slice(i, i + 40);
  try {
    await batch(list);
  } catch (error) {
    if (alive()) console.log(`batch ${i}: ${(error as Error).message}`);
  }
  if (alive()) continue;
  counts.deaths++;
  console.log(`DIED in batch ${i}: ${[...new Set(list.map((c) => c.method))].join(" ")}\n${server.output().split("\n").filter((l) => !/^  #|ERROR/.test(l)).join("\n").slice(-900)}`);
  if (counts.deaths > 8) break;
  // Which one was it?
  for (const c of list) {
    server = await start(target(args.server), api.port);
    ({ token, rpc } = await session(server));
    await batch([c]).catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
    if (!alive()) {
      console.log(`  by ${c.method} ${c.input.slice(0, 600)}`);
      break;
    }
    await server.stop();
    removeRoot(server);
  }
  if (!alive()) {
    server = await start(target(args.server), api.port);
    ({ token, rpc } = await session(server));
  }
}
rpc.close();
await server.stop();
removeRoot(server);
api.stop();
for (const [kind, list] of [...differing].sort((a, b) => b[1].length - a[1].length).slice(0, Number(args.show)))
  console.log(`${String(list.length).padStart(4)}  ${kind}\n        ${list[0]!.slice(0, 220)}`);
console.log(JSON.stringify(counts));
process.exit(counts.deaths ? 1 : 0);
