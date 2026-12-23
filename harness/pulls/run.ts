// Asks the TypeScript server and the Blood one the same things about pull requests, each with a fake GitHub of
// its own, and compares every answer and every request the fakes received. The requests show what is cached,
// shared and revalidated. Writes that succeed: harness/github-writes.
//   run.sh <vm> [--only <words in a label>] [--verbose]
import { parseArgs } from "node:util";

import { createProject } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { exchange, http, Rpc } from "../lib/rpc.ts";
import { git, makeRepo, removeRoot, start, target } from "../lib/server.ts";
import { firstDifference, stable } from "../parity/core.ts";
import { startFake, type Seen } from "./fake.ts";
import { steps, type World } from "./steps.ts";

const { values: args } = parseArgs({
  options: { reference: { type: "string", default: "ts-src" }, candidate: { type: "string", default: "blood" }, only: { type: "string", default: "" }, verbose: { type: "boolean", default: false } },
});

// What each server asks by itself for the branch a project is on.
const BACKGROUND = new Set(["PullRequestsByHead"]);

interface Recorded { label: string; method: string; ok: boolean; result: unknown; requests: unknown[] }

// `cause` is JavaScript's own text for an error. `projectIds: null` is how TypeScript's codec writes a field set to
// undefined; its clients read it as absent (docs/GAPS.md, pull_requests).
const clean = (value: any, ids: Map<string, string>): unknown => {
  if (Array.isArray(value)) return value.map((v) => clean(v, ids));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k, v]) => k !== "cause" && !(k === "projectIds" && v === null)).map(([k, v]) => [k, clean(v, ids)]));
  if (typeof value === "number") return value > 1.6e12 ? "<time>" : value;
  if (typeof value !== "string") return value;
  let text = value;
  for (const [id, name] of ids) text = text.replaceAll(id, name);
  return text;
};

const record = async (name: string): Promise<{ out: Recorded[]; refreshes: number }> => {
  const fake = await startFake();
  const server = await start(target(name), 1, { env: fake.env, settings: { enableProviderUpdateChecks: false, reviewGuidesEnabled: true } });
  const out: Recorded[] = [];
  let refreshes = 0;
  try {
    const token = await exchange(server.origin, server.credential);
    const rpc = await Rpc.connect(server.origin, token);
    const ids = new Map<string, string>([[server.root, "<root>"]]);
    const world = { fake } as unknown as World;
    for (const [key, repository] of [["web", "acme/web"], ["again", "acme/web"], ["api", "acme/api"], ["plain", ""]] as const) {
      const dir = makeRepo(`${server.root}/${key}`);
      if (repository) git(dir, "remote", "add", "origin", `https://github.com/${repository}.git`);
      // Fixed ids: both servers order batches by them.
      world[key] = await createProject(rpc, dir, `project-${key}`);
    }
    await sleep(1500);
    rpc.request("pullRequests.subscribeRefreshes", {}, () => (refreshes += 1));
    for (const step of steps) {
      if ("act" in step) {
        step.act(world);
        continue;
      }
      if (args.only && !step.label.includes(args.only)) continue;
      const from = fake.seen.length;
      let ok = false;
      let result: unknown;
      if (step.method === "http") {
        const got = await http(server.origin, "POST", "/api/pull-requests/diff", { token, json: step.payload(world) });
        ok = got.status === 200;
        result = { status: got.status, body: got.body };
      } else {
        const exit: any = await Promise.race([rpc.request(step.method, step.payload(world)).done, sleep(30_000).then(() => ({ _tag: "Timeout" }))]);
        ok = exit._tag === "Success";
        result = ok ? (exit.value ?? null) : exit._tag === "Timeout" ? "timeout" : exit.cause.map((c: any) => c.error ?? { die: String(c.defect?.message ?? c.defect).slice(0, 200) });
      }
      // Requests a server makes behind an answered reader belong to the step that caused them.
      await sleep(60);
      const requests = fake.seen.slice(from).filter((r: Seen) => !BACKGROUND.has(r.operation ?? ""));
      out.push({ label: step.label, method: step.method, ok, result: clean(result, ids), requests: requests.map((r) => clean(r, ids)).sort((a, b) => (stable(a) < stable(b) ? -1 : 1)) });
    }
    rpc.close();
  } finally {
    await server.stop();
    fake.stop();
    removeRoot(server);
  }
  return { out, refreshes };
};

const [a, b] = await Promise.all([record(args.reference!), record(args.candidate!)]);
const names = (requests: unknown[] = []) => (requests as Seen[]).map((r) => r.operation ?? `${r.method} ${r.path}`).join(", ") || "none";
let differ = 0;
let surprises = 0;
a.out.forEach((expected, i) => {
  const got = b.out[i];
  const result = firstDifference({ ok: expected.ok, result: expected.result }, { ok: got?.ok, result: got?.result });
  const requests = firstDifference(expected.requests, got?.requests);
  // The labels say what the TypeScript server does; one that is wrong makes the step prove something else.
  const surprise = expected.ok === expected.label.endsWith("refused") ? `TypeScript ${expected.ok ? "succeeded" : `failed: ${stable(expected.result).slice(0, 200)}`}` : expected.label.endsWith("again") && expected.requests.length > 0 ? `TypeScript asked: ${names(expected.requests)}` : "";
  if (result || requests) differ++;
  if (surprise) surprises++;
  if (result || requests || surprise || args.verbose)
    console.log(`${result || requests ? "DIFF" : "same"} ${expected.method} [${expected.label}]${surprise ? ` (${surprise})` : ""}${result ? `\n    result ${result}` : ""}${requests ? `\n    requests ${requests}\n    TypeScript: ${names(expected.requests)}\n    candidate:  ${names(got?.requests)}` : args.verbose ? `\n    requests ${names(expected.requests)}` : ""}`);
});
if (a.refreshes !== b.refreshes) console.log(`DIFF pullRequests.subscribeRefreshes: ${a.refreshes} values, candidate ${b.refreshes}`);
const summary = { steps: a.out.length, same: a.out.length - differ, differ, surprises, succeeded: a.out.filter((s) => s.ok).length, withoutRequests: a.out.filter((s) => s.requests.length === 0).length, requests: a.out.flatMap((s) => s.requests).length, refreshes: [a.refreshes, b.refreshes] };
console.log(JSON.stringify(summary));
process.exit(differ + surprises > 0 || a.refreshes !== b.refreshes ? 1 : 0);
