// Runs the same script against a reference and a candidate and reports each method.
//   node parity.ts [--reference ts-src] [--candidate blood] [--only 'vcs.*,HTTP *'] [--out f.json]
import * as fs from "node:fs";
import { parseArgs } from "node:util";

import { target } from "../lib/server.ts";
import { firstDifference, Side, type Step } from "./core.ts";
import { groups } from "./steps/index.ts";

const { values: args } = parseArgs({
  options: {
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    only: { type: "string" },
    out: { type: "string" },
    verbose: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (args.help) {
  console.log(`--reference <server>  default ts-src
--candidate <server>  default blood ($T3_BLOOD); ts-src, ts-bundle also work
--only <globs>        comma separated, e.g. 'vcs.*,git.*,HTTP *'
--verbose             print every differing step, not only the first per method
--out <file.json>     machine-readable result
groups: ${groups.map((g) => g.name).join(" ")}`);
  process.exit(0);
}

const patterns = args.only?.split(",").map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replaceAll("*", ".*")}$`));
const wanted = (method: string) => !patterns || patterns.some((p) => p.test(method));
const methods = fs.readFileSync(new URL("./methods.txt", import.meta.url), "utf8").trim().split("\n").map((l) => l.split(" ")[0]!);

/** Which methods each group touches, read from its own source so --only can skip the rest. */
const touches = (run: Function) => [...String(run).matchAll(/"([a-zA-Z]+(\.[\w-]+)+|subscribe[A-Z]\w+|HTTP [^"]+)"/g)].map((m) => m[1]!);
const loose = (run: Function) => /`|\brun\(t,/.test(String(run));
const selected = groups.filter((g) => {
  if (!patterns) return true;
  // A group that builds names at run time also matches on its own name.
  return touches(g.run).some(wanted) || (loose(g.run) && patterns.some((p) => p.source.includes(g.name) || p.test(`${g.name}.x`) || p.source.startsWith("^HTTP")));
});

const record = async (name: string) => {
  const side = new Side(target(name));
  const failures: string[] = [];
  try {
    await side.boot();
  } catch (error) {
    await side.close();
    throw error;
  }
  for (const group of selected) {
    const started = Date.now();
    try {
      await side.rpc();
      let timer: ReturnType<typeof setTimeout>;
      await Promise.race([
        group.run(side),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("group took over 120s")), 120_000);
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (error) {
      failures.push(group.name);
      const message = (error as Error).message.slice(0, 400);
      console.error(`${name}: group ${group.name} stopped: ${message}`);
      side.blocked.set(group.name, message);
    }
    console.error(`${name}: ${group.name} ${Date.now() - started}ms`);
  }
  // Permission checks: every payload again, from a session that lacks the scope.
  const scope = new Map<string, Step>();
  for (const [method, payload] of side.sent) {
    if (!wanted(method)) continue;
    await side.denied(method, payload, "scope check").catch(() => {});
    const step = side.steps.pop();
    if (step) scope.set(method, step);
  }
  await side.close();
  return { side, scope };
};

const began = Date.now();
const [reference, candidate] = await Promise.all([record(args.reference), record(args.candidate)]);

type Status = "pass" | "pass-error" | "differ" | "not-implemented" | "blocked" | "not-covered";
const byMethod = (steps: Step[]) => {
  const map = new Map<string, Map<string, Step>>();
  for (const step of steps) {
    const entry = map.get(step.method) ?? new Map<string, Step>();
    let key = step.label;
    for (let n = 2; entry.has(key); n++) key = `${step.label}#${n}`;
    entry.set(key, step);
    map.set(step.method, entry);
  }
  return map;
};
const a = byMethod(reference.side.steps);
const b = byMethod(candidate.side.steps);
const all = [...new Set([...methods, ...a.keys(), ...b.keys()])].filter(wanted);

const results = all.map((method) => {
  const expected = a.get(method);
  const got = b.get(method);
  const steps = [...new Set([...(expected?.keys() ?? []), ...(got?.keys() ?? [])])].map((label) => {
    const x = expected?.get(label);
    const y = got?.get(label);
    const difference = !x
      ? "only the candidate reached this step"
      : !y
        ? "the candidate never reached this step"
        : x.outcome !== y.outcome
          ? `expected ${x.outcome} ${JSON.stringify(x.result)?.slice(0, 200)} got ${y.outcome} ${JSON.stringify(y.result)?.slice(0, 200)}`
          : firstDifference(x.result, y.result);
    return { label, reference: x?.outcome, candidate: y?.outcome, difference, notImplemented: y?.notImplemented ?? false, missing: !y };
  });
  const scopeA = reference.scope.get(method);
  const scopeB = candidate.scope.get(method);
  const scope = !scopeA && !scopeB ? undefined : (firstDifference(scopeA?.result, scopeB?.result) ?? "same");
  let status: Status;
  if (steps.length === 0) status = "not-covered";
  else if (steps.some((s) => s.notImplemented && s.difference)) status = "not-implemented";
  else if (steps.every((s) => s.missing)) status = "blocked";
  else if (steps.some((s) => s.difference)) status = "differ";
  else if (steps.some((s) => s.reference === "success")) status = "pass";
  else status = "pass-error";
  // What the reference answered when it only ever errored, so a reader can tell which paths are unproved.
  const referenceError = status === "pass-error" ? JSON.stringify([...(expected?.values() ?? [])][0]?.result).slice(0, 300) : undefined;
  return { method, status, scopeCheck: scope, referenceError, steps };
});

const count = (status: Status) => results.filter((r) => r.status === status).length;
const names = (status: Status) => results.filter((r) => r.status === status).map((r) => r.method);
const width = Math.max(6, ...results.map((r) => r.method.length));
console.log(`${"method".padEnd(width)}  status           steps  scope   first difference`);
for (const r of results) {
  const differing = r.steps.filter((s) => s.difference);
  const scope = r.scopeCheck === undefined ? "-" : r.scopeCheck === "same" ? "same" : "DIFFER";
  const detail = differing[0] ? `[${differing[0].label}] ${differing[0].difference}` : "";
  console.log(`${r.method.padEnd(width)}  ${r.status.padEnd(15)}  ${String(r.steps.length).padEnd(5)}  ${scope.padEnd(6)}  ${detail.slice(0, 220)}`);
  if (args.verbose) for (const s of differing) console.log(`    [${s.label}] ${s.difference?.slice(0, 600)}`);
  if (args.verbose && scope === "DIFFER") console.log(`    [scope] ${r.scopeCheck}`);
}
const summary = {
  reference: args.reference,
  candidate: args.candidate,
  methods: results.length,
  pass: count("pass"),
  passErrorOnly: count("pass-error"),
  differ: count("differ"),
  notImplemented: count("not-implemented"),
  blocked: count("blocked"),
  notCovered: count("not-covered"),
  scopeChecked: results.filter((r) => r.scopeCheck !== undefined).length,
  scopeDiffer: results.filter((r) => r.scopeCheck !== undefined && r.scopeCheck !== "same").length,
  // Errors on the reference too: these prove the error path only.
  seconds: Math.round((Date.now() - began) / 1000),
  restarts: candidate.side.restarts,
};
console.log(`\n${JSON.stringify(summary, null, 1)}`);
if (names("not-covered").length) console.log(`not covered: ${names("not-covered").join(" ")}`);
if (args.out)
  fs.writeFileSync(args.out, JSON.stringify({ date: new Date().toISOString(), summary, blocked: Object.fromEntries(candidate.side.blocked), results }, null, 1));
process.exit(summary.differ + summary.notImplemented + summary.blocked + summary.scopeDiffer > 0 ? 1 : 0);
