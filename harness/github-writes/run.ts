// Drives the TypeScript server and the Blood one with the same writes against a fake GitHub each, and
// compares the results and every request the fake received.
//   run.sh <vm> [--only issues,pulls,source] [--verbose]
import { parseArgs } from "node:util";

import { createProject } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { exchange, Rpc } from "../lib/rpc.ts";
import { git, makeRepo, removeRoot, start, target } from "../lib/server.ts";
import { firstDifference, stable } from "../parity/core.ts";
import { startFake, type Seen } from "./fake.ts";
import { issueSteps, pullSteps, sourceSteps, type Step } from "./steps.ts";

const { values: args } = parseArgs({
  options: {
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    only: { type: "string", default: "issues,pulls,source" },
    verbose: { type: "boolean", default: false },
  },
});
const groups: Record<string, Step[]> = { issues: issueSteps, pulls: pullSteps, source: sourceSteps };
const wanted = args.only!.split(",").flatMap((name) => (groups[name] ?? []).map((step) => ({ name, step })));

// The server's own sweeps, which run on a timer beside the steps. The TypeScript server also clones Codex's plugin list.
const BACKGROUND = new Set(["PullRequestsByHead", "PullRequestSearch", "PullRequestList", "PullRequestStats", "PullRequestWatchFingerprint"]);

interface Recorded {
  label: string;
  method: string;
  ok: boolean;
  result: unknown;
  requests: unknown[];
}

const clean = (value: any, ids: Map<string, string>): unknown => {
  if (Array.isArray(value)) return value.map((v) => clean(v, ids));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== "cause" && k !== "stack" && k !== "fetchedAt" && k !== "staleAt" && k !== "observedAt" && k !== "expiresAt").map(([k, v]) => [k, clean(v, ids)]));
  if (typeof value !== "string") return value;
  let text = value;
  for (const [id, name] of ids) text = text.replaceAll(id, name);
  return text;
};

const record = async (name: string): Promise<Recorded[]> => {
  const fake = await startFake();
  const server = await start(target(name), 1, { env: fake.env, settings: { enableProviderUpdateChecks: false } });
  const out: Recorded[] = [];
  try {
    const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
    const ids = new Map<string, string>([[server.root, "<root>"]]);
    for (const [host, scope] of [["github.com", "acme/web"], ["bench.test", "bench/project"]] as const) {
      const dir = makeRepo(`${server.root}/${host}`);
      git(dir, "remote", "add", "origin", `https://${host}/${scope}.git`);
      const projectId = await createProject(rpc, dir);
      ids.set(projectId, `<project ${host}>`);
      await sleep(1500);
      for (const { step } of wanted) {
        const [label, method, payload] = step;
        const from = fake.seen.length;
        const exit: any = await Promise.race([rpc.request(method, payload({ projectId, host, scope })).done, sleep(30_000).then(() => ({ _tag: "Timeout" }))]);
        await sleep(20);
        const requests = fake.seen.slice(from).filter((r: Seen) => !BACKGROUND.has(r.operation ?? "") && !r.path.startsWith("/openai/plugins.git/"));
        const answered = () => exit._tag === "Success" ? (exit.value ?? null) : exit._tag === "Timeout" ? "timeout" : exit.cause.map((c: any) => c.error ?? { die: true, message: String(c.defect?.message ?? c.defect).slice(0, 200) });
        // A trimmed candidate may have no other host registered.
        if (method === "server.discoverSourceControl" && exit._tag === "Success") exit.value = exit.value.sourceControlProviders.filter((p: any) => p.kind === "github");
        out.push({
          label: `${host}: ${label}`,
          method,
          ok: exit._tag === "Success",
          result: clean(answered(), ids),
          // Reads that run side by side arrive in either order.
          requests: requests.map((r) => clean(r, ids)).sort((a, b) => (stable(a) < stable(b) ? -1 : 1)),
        });
      }
    }
    rpc.close();
  } finally {
    await server.stop();
    fake.stop();
    removeRoot(server);
  }
  return out;
};

const brief = (r: any) => `${r.method} ${r.operation ?? r.path}`;

const [a, b] = await Promise.all([record(args.reference!), record(args.candidate!)]);
let same = 0;
let succeeded = 0;
let differ = 0;
a.forEach((expected, i) => {
  const got = b[i];
  const result = firstDifference({ ok: expected.ok, result: expected.result }, { ok: got?.ok, result: got?.result });
  const requests = firstDifference(expected.requests, got?.requests);
  const refused = expected.label.endsWith("refused");
  const surprise = expected.ok === refused ? ` (TypeScript ${expected.ok ? "succeeded" : `failed: ${stable(expected.result).slice(0, 200)}`})` : "";
  if (expected.ok) succeeded++;
  if (!result && !requests) same++;
  else differ++;
  if (result || requests || args.verbose || surprise)
    console.log(`${result || requests ? "DIFF" : "same"} ${expected.method} [${expected.label}]${surprise}${result ? `\n    result ${result}` : ""}${requests ? `\n    requests ${requests}\n    expected ${JSON.stringify(expected.requests.map(brief))}\n    got      ${JSON.stringify(got?.requests.map(brief))}` : ""}`);
});
const writes = a.flatMap((s) => s.requests as Seen[]).filter((r) => r.method !== "GET" && !(r.operation && /^(Issue|PullRequest|Repository|Reviewer|Label|Viewer|Routing)/.test(r.operation)));
console.log(JSON.stringify({ steps: a.length, same, differ, succeededOnReference: succeeded, writesReceivedByFake: writes.length, unauthorized: b.flatMap((s) => s.requests as Seen[]).filter((r) => !r.authorized).length }));
process.exit(differ ? 1 : 0);
