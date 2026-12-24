// Every operation in our Blood source that can end the process, and which of them nothing proves safe.
//
//   node tools/traps/check.mjs                 # exit 1 when a site is neither proved nor allowed
//   node tools/traps/check.mjs --by package    # counts
//   node tools/traps/check.mjs pkg/forge --why # what is missing for each open site
//   node tools/traps/check.mjs --allow 'reason' pkg/x/y.blood:12 ...   # adds reviewed sites to the list
//
// A trap in Blood 0.0.19 ends the server: an index past the end, a cut inside a character, a number below zero or past
// its range, a failed assert. `prove.mjs` shows most of them cannot happen. `allowed.tsv` holds those a person
// read, each with the reason it is safe; an entry nothing uses any more is an error too.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { parseFile } from "./blood.mjs";
import { Walk, World } from "./prove.mjs";

const { values: args, positionals } = parseArgs({
  args: isMainThread ? undefined : [],
  allowPositionals: true,
  options: {
    by: { type: "string" },
    why: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    allow: { type: "string" },
    kind: { type: "string" },
  },
});
const root = path.resolve(import.meta.dirname, "../..");
const list = path.join(import.meta.dirname, "allowed.tsv");
// Generated code, tests and proofs do not run in the server or are checked where they are written. `vendor` is the
// language's own libraries, fuzzed upstream; what we wrote there is included. `app` is the window: a program of its own,
// and a fault in it ends no server.
const SKIP = /^app\/|_tests\.blood$|(^|\/)(package|workspace)\.blood$|^pkg\/contracts\/gen|^pkg\/server\/weave\/|^tools\/|\/live(_host)?\/|^pkg\/example\/|^vendor\/(bsqlite\/(?!engine\/)|pty\/|http\/)/;
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "*.blood"], { cwd: root, encoding: "utf8" }).trim().split("\n").filter((f) => !SKIP.test(f) && fs.existsSync(path.join(root, f)));

const world = new World();
const parsed = new Map();
const sources = new Map();
const lost = [];
const weave = execFileSync("git", ["ls-files", "pkg/contracts/gen/*.blood"], { cwd: root, encoding: "utf8" }).trim().split("\n").filter(Boolean);
for (const f of [...files, ...weave]) {
  const src = fs.readFileSync(path.join(root, f), "utf8");
  const p = parseFile(src);
  if (weave.includes(f)) p.fns = [];
  else {
    sources.set(f, src);
    parsed.set(f, p);
    for (const l of p.lost) lost.push(`${f}: ${l}`);
  }
  world.add(f, p);
}
/** Walks the functions of some files; what it finds goes to `report`, what they ask of callers is returned. */
const walk = (some, report) => {
  const asked = [];
  const bad = [];
  world.called = new Set();
  for (const f of some)
    for (const fn of parsed.get(f).fns) {
      if (!fn.fn.body) continue;
      world.summaries.delete(fn.fn.id);
      const w = new Walk(world, fn.fn, (s) => report({ ...s, file: f, fn: fn.fn.plain }));
      const began = Date.now();
      try {
        w.run();
      } catch (error) {
        bad.push(`${f}:${fn.line} ${fn.name}: ${error.message}`);
        if (process.env.DEBUG) console.error(error);
      }
      if (process.env.SLOW && Date.now() - began > Number(process.env.SLOW)) fs.writeSync(2, `${Date.now() - began} ms ${f}:${fn.line} ${fn.name}\n`);
      if (w.asked?.length) {
        const seen = new Set();
        asked.push([fn.fn.id, w.asked.filter((a) => !seen.has(JSON.stringify(a)) && seen.add(JSON.stringify(a)))]);
      }
    }
  return { asked, bad, called: [...world.called], summaries: some.flatMap((f) => parsed.get(f).fns.map((fn) => [fn.fn.id, world.summaries.get(fn.fn.id)]).filter(([, v]) => v)) };
};
if (!isMainThread) {
  const mine = [...parsed.keys()].filter((_, i) => i % workerData.of === workerData.n);
  parentPort.on("message", ({ summaries, demands, pass, keep }) => {
    world.summaries = new Map(summaries);
    world.demands = new Map(demands);
    world.pass = pass;
    const found = [];
    const out = walk(mine, keep ? (s) => found.push(s) : () => {});
    parentPort.postMessage({ ...out, found });
  });
  await new Promise(() => {});
}
const count = Math.max(1, Math.min(16, os.availableParallelism() - 1));
const workers = Array.from({ length: count }, (_, n) => new Worker(new URL(import.meta.url), { workerData: { n, of: count } }));
const round = async (keep) => {
  const outs = await Promise.all(
    workers.map((w) => new Promise((resolve, reject) => {
      w.once("message", resolve);
      w.once("error", reject);
      w.postMessage({ summaries: [...world.summaries], demands: [...world.demands], pass: world.pass, keep });
    })),
  );
  world.summaries = new Map(outs.flatMap((o) => o.summaries));
  world.called = new Set(outs.flatMap((o) => o.called));
  return { asked: new Map(outs.flatMap((o) => o.asked)), bad: outs.flatMap((o) => o.bad), found: outs.flatMap((o) => o.found) };
};
// What functions promise first, then what they ask of their callers, until neither changes.
for (let i = 0; i < 2; i++) await round(false);
world.pass = true;
for (let i = 0; i < 4; i++) {
  const before = JSON.stringify([...world.demands]);
  world.demands = (await round(false)).asked;
  if (JSON.stringify([...world.demands]) === before) break;
}
const last = await round(true);
lost.push(...last.bad);
for (const w of workers) void w.terminate();
const sites = last.found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.at - b.at);
// A demand nobody we can see answers is open where it was made.
for (const [f, p] of parsed)
  for (const fn of p.fns) {
    const asks = world.demands.get(fn.fn.id);
    if (!asks || world.called.has(fn.fn.id)) continue;
    for (const a of asks) if (a.most === undefined) sites.push({ file: f, fn: fn.fn.plain, line: a.line, kind: "uncalled", proved: false, open: [JSON.stringify(a.terms)], at: 0 });
  }

const lines = new Map([...sources].map(([f, s]) => [f, s.split("\n")]));
const text = (s) => lines.get(s.file)[s.line - 1].trim().replaceAll("\t", " ");
const allowed = new Map();
if (fs.existsSync(list))
  for (const l of fs.readFileSync(list, "utf8").split("\n")) {
    if (!l || l.startsWith("#")) continue;
    const [file, fn, kind, code, reason] = l.split("\t");
    allowed.set([file, fn, kind, code].join("\t"), { reason, used: false });
  }
const id = (s) => [s.file, s.fn, s.kind, text(s)].join("\t");
for (const s of sites) {
  if (s.proved) continue;
  const entry = allowed.get(id(s));
  if (entry) {
    entry.used = true;
    s.allowed = entry.reason;
  }
}
const wanted = (s) => (positionals.length === 0 || positionals.some((p) => s.file.startsWith(p) || `${s.file}:${s.line}` === p)) && (!args.kind || s.kind === args.kind);
let open = sites.filter((s) => !s.proved && !s.allowed && wanted(s));
if (args.allow) {
  const add = new Set(open.map((s) => `${id(s)}\t${args.allow}`));
  fs.appendFileSync(list, [...add].map((l) => `${l}\n`).join(""));
  console.log(`${add.size} added`);
  open = [];
}
if (args.json) fs.writeFileSync(1, `${JSON.stringify(open)}\n`);
else if (args.by) {
  const table = {};
  for (const s of sites.filter(wanted)) {
    const key = args.by === "kind" ? s.kind : s.file.split("/").slice(0, 2).join("/");
    const row = (table[key] ??= { sites: 0, proved: 0, allowed: 0, open: 0 });
    row.sites++;
    row[s.proved ? "proved" : s.allowed ? "allowed" : "open"]++;
  }
  console.table(Object.fromEntries(Object.entries(table).sort((a, b) => b[1].open - a[1].open)));
} else for (const s of open) console.log(`${s.file}:${s.line} ${s.kind} in ${s.fn}: ${text(s).slice(0, 180)}${args.why ? `\n      needs ${s.open.join(" ; ").slice(0, 300)}${s.text ? ` (${s.text})` : ""}` : ""}`);
const stale = [...allowed].filter(([, e]) => !e.used).map(([k]) => k);
if (!positionals.length && !args.allow) for (const s of stale) console.log(`not needed any more: ${s}`);
for (const l of lost) console.log(`not read: ${l}`);
console.log(`${sites.length} operations in ${files.length} files: ${sites.filter((s) => s.proved).length} proved, ${sites.filter((s) => s.allowed).length} allowed with a reason, ${sites.filter((s) => !s.proved && !s.allowed).length} open`);
process.exit(open.length || lost.length || (!positionals.length && stale.length) ? 1 : 0);
