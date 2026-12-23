// The same automation script against the TypeScript server and the Blood server, on local pages,
// comparing every result and error. Both need the test route (POST /api/debug/browser): see
// trim.py and ts-debug-route.py.
//
//   node tools/server-browser/e2e.mjs --ts http://127.0.0.1:4811 --blood http://127.0.0.1:4810 \
//     [--only <substring>] [--verbose] [--out <dir>] [--clicks <n>]
// With --clicks it times n clicks on each server in turn instead, on a page that stands still.
import * as fs from "node:fs";
import * as http from "node:http";
import * as crypto from "node:crypto";
import { steps } from "./steps.mjs";
import { startPages } from "./pages.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const verbose = args.includes("--verbose");
const only = option("only");
const out = option("out", "/tmp/e2e");
const servers = [
  ["ts", option("ts")],
  ["blood", option("blood")],
].filter(([, url]) => url);
fs.mkdirSync(out, { recursive: true });
const pages = await startPages();

const post = (base, body) =>
  new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const request = http.request(
      `${base}/api/debug/browser`,
      { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch {
            resolve({ ok: false, error: { _tag: "BadResponse", message: `${response.statusCode}` } });
          }
        });
      },
    );
    request.on("error", reject);
    request.end(data);
  });

if (option("clicks")) {
  const url = `${pages.origin ?? pages.url ?? pages.base}`;
  const times = new Map(servers.map(([name]) => [name, []]));
  const ask = (name, base, operation, input) =>
    post(base, { threadId: `clicks-${name}-${process.pid}`, agent: "agent-1", operation, input, timeoutMs: 15000 });
  for (const [name, base] of servers) {
    const opened = await ask(name, base, "open", { url });
    if (!opened.ok) throw new Error(`${name}: ${JSON.stringify(opened)}`);
  }
  for (let i = 0; i < Number(option("clicks")) + 3; i++) {
    for (const [name, base] of servers) {
      const started = performance.now();
      const clicked = await ask(name, base, "click", { locator: "text=Send" });
      if (!clicked.ok) throw new Error(`${name}: ${JSON.stringify(clicked)}`);
      if (i >= 3) times.get(name).push(performance.now() - started);
    }
  }
  for (const [name, all] of times) {
    all.sort((a, b) => a - b);
    const at = (part) => all[Math.min(all.length - 1, Math.floor(all.length * part))].toFixed(1);
    console.log(`${name}: click median ${at(0.5)} ms, p10 ${at(0.1)}, p90 ${at(0.9)}, n ${all.length}`);
  }
  process.exit(0);
}

/** Drops what legitimately differs between two runs. */
const normalizer = () => {
  const tabs = new Map();
  const generations = new Map();
  const named = (map, key, prefix) => {
    if (!map.has(key)) map.set(key, `${prefix}${map.size + 1}`);
    return map.get(key);
  };
  const text = (value) =>
    value
      .replace(/tab_[0-9a-z]+(_[0-9a-f-]{36})?/g, (id) => named(tabs, id, "TAB"))
      .replace(/t3-[0-9a-f]{8}-[0-9a-z]+-/g, (id) => named(generations, id, "REF") + "-")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "TIME")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
      .replace(/downloads\/[0-9a-f]{64}/g, "downloads/KEY")
      .replace(/\/(tmp|home\/user)\/[^"\s]*?\/(userdata)\//g, "BASE/")
      .replace(/Timeout [\d.]+ms exceeded/g, "Timeout Nms exceeded")
      .replace(/Evaluation did not finish within \d+ms/g, "Evaluation did not finish within Nms")
      .replace(/"timeoutMs":\d+/g, '"timeoutMs":N');
  const walk = (value, key) => {
    if (typeof value === "string") {
      if (key === "data" && value.length > 200) {
        const hash = crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
        // So a differing screenshot can be looked at.
        if (process.env.E2E_DUMP) fs.writeFileSync(`${process.env.E2E_DUMP}/${hash}.png`, value, "base64");
        return `bytes sha256:${hash}`;
      }
      return text(value);
    }
    if (Array.isArray(value)) {
      const items = value.map((item) => walk(item));
      // Requests finish in any order.
      if (key === "networkEntries" || key === "consoleEntries") {
        items.sort((a, b) => (JSON.stringify({ ...a, timestamp: "" }) < JSON.stringify({ ...b, timestamp: "" }) ? -1 : 1));
      }
      return items;
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          // Timings are reported beside the comparison.
          .filter((name) => name !== "ms")
          .sort()
          .map((name) => [
            name,
            name === "generation" && typeof value[name] === "number" ? value[name] : walk(value[name], name),
          ]),
      );
    }
    return value;
  };
  // What a tool call shows: the error's tag, message and the reason or limit it carries.
  const errors = (value) => {
    if (Array.isArray(value)) return value.map(errors);
    if (!value || typeof value !== "object") return value;
    if (value.ok === false && value.error) {
      const error = value.error;
      const carried = error.detail ?? error;
      return {
        ok: false,
        error: {
          _tag: error._tag,
          message: error.message,
          ...(carried.reason === undefined ? {} : { reason: carried.reason }),
          ...(carried.pendingStages === undefined ? {} : { pendingStages: carried.pendingStages }),
          ...(carried.maximumBytes === undefined ? {} : { maximumBytes: carried.maximumBytes }),
        },
      };
    }
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, errors(item)]));
  };
  return (value) => walk(errors(value));
};

const run = async (name, base) => {
  const normalize = normalizer();
  const thread = `e2e-${name}-${process.pid}-${Date.now()}`;
  const results = [];
  const saved = {};
  const call = async (operation, input = {}, options = {}) => {
    const body = {
      threadId: options.thread ?? thread,
      agent: options.agent ?? "agent-1",
      operation,
      input,
      timeoutMs: options.timeoutMs ?? 15000,
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    };
    const started = performance.now();
    const answer = await post(base, body);
    return { ...answer, ms: performance.now() - started };
  };
  for (const step of steps(pages)) {
    if (only && !step.name.includes(only) && !step.setup) continue;
    let value;
    try {
      value = await step.run({ call, saved, server: name, out });
    } catch (error) {
      value = { thrown: String(error?.stack ?? error) };
    }
    const ms = value?.ms;
    results.push({ name: step.name, value: normalize(value), ms });
  }
  return results;
};

const all = [];
for (const [name, base] of servers) all.push([name, await run(name, base)]);
pages.close();

const [first, second] = all;
for (const [name, results] of all) fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(results, null, 2));
let same = 0;
const different = [];
for (let i = 0; i < first[1].length; i++) {
  const a = first[1][i];
  const b = second?.[1][i];
  const left = JSON.stringify(a.value);
  if (!second) {
    console.log(`${a.name} (${Math.round(a.ms ?? 0)}ms): ${left.slice(0, verbose ? 4000 : 200)}`);
    continue;
  }
  const right = JSON.stringify(b.value);
  if (left === right) {
    same++;
    if (verbose) console.log(`same  ${a.name} (${Math.round(a.ms ?? 0)} / ${Math.round(b.ms ?? 0)}ms)`);
  } else {
    different.push(a.name);
    let at = 0;
    while (left[at] === right[at]) at++;
    console.log(`DIFF  ${a.name}`);
    console.log(`  ${first[0].padEnd(6)}${left.slice(Math.max(0, at - 100), at + (verbose ? 1500 : 250))}`);
    console.log(`  ${second[0].padEnd(6)}${right.slice(Math.max(0, at - 100), at + (verbose ? 1500 : 250))}`);
  }
}
if (second) {
  console.log(`\n${same} same, ${different.length} different of ${first[1].length}`);
  process.exit(different.length ? 1 : 0);
}
