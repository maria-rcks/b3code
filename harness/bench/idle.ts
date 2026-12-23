// What a server costs while nothing happens: wakeups, CPU and memory, per state and per thread.
//   node bench/idle.ts --servers ts-bundle,blood [--rounds 3] [--window 20] [--threads 20] [--detail] [--out f.json]
// States, in order: `alone` (no client), `client` (one web client's subscriptions), `quiet` (that client
// and N threads it watches, seeded without runs), `after` (client gone again).
// Counts are each thread's context switches from /proc, so nothing is attached while measuring.
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { attachClient, createProject, modelSelection, session } from "../lib/client.ts";
import { now, sleep } from "../lib/clock.ts";
import { sample } from "../lib/proc.ts";
import { removeRoot, start, target } from "../lib/server.ts";
import { median, round } from "../lib/stats.ts";

const { values: args } = parseArgs({
  options: {
    servers: { type: "string", default: "ts-bundle,blood" },
    rounds: { type: "string", default: "3" },
    window: { type: "string", default: "20" },
    settle: { type: "string", default: "25" },
    threads: { type: "string", default: "20" },
    detail: { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const seconds = Number(args.window);
const names = args.servers.split(",");
const results: Record<string, Record<string, number[]>> = {};

/** Context switches per live thread, with where the kernel says it sleeps. */
const perThread = (pid: number) => {
  const out = new Map<string, { n: number; wait: string }>();
  for (const id of fs.readdirSync(`/proc/${pid}/task`)) {
    try {
      const status = fs.readFileSync(`/proc/${pid}/task/${id}/status`, "utf8");
      const n = [...status.matchAll(/ctxt_switches:\s+(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
      const wait = fs.readFileSync(`/proc/${pid}/task/${id}/comm`, "utf8").trim();
      out.set(id, { n, wait });
    } catch {}
  }
  return out;
};

const measure = async (name: string, state: string, pid: number) => {
  // Only the start has much to settle; later states follow a small change.
  await sleep(Number(args.settle) * (state === "alone" ? 1000 : 400));
  const before = perThread(pid);
  const first = sample(pid);
  const from = now();
  await sleep(seconds * 1000);
  const last = sample(pid);
  const took = (now() - from) / 1000;
  const after = perThread(pid);
  const put = (key: string, value: number) =>
    ((results[name] ??= {})[`${state}.${key}`] ??= []).push(round(value, 2));
  put("wakeupsPerSec", (last.switches - first.switches) / took);
  put("cpuMsPer30s", ((last.cpuMs - first.cpuMs) / took) * 30);
  put("childCpuMsPer30s", ((last.childCpuMs - first.childCpuMs) / took) * 30);
  put("rssMB", last.rssMB);
  put("threads", last.threads);
  if (args.detail) {
    const busy = [...after].map(([id, a]) => ({ id, comm: a.wait, perSec: round((a.n - (before.get(id)?.n ?? 0)) / took, 2) }));
    for (const t of busy.filter((t) => t.perSec > 0).sort((a, b) => b.perSec - a.perSec).slice(0, 12))
      console.log(`  ${name} ${state} thread ${t.id} ${t.comm} ${t.perSec}/s`);
  }
};

for (let r = 0; r < Number(args.rounds); r++) {
  for (const name of r % 2 ? [...names].reverse() : names) {
    const server = await start(target(name), 9, { env: { T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0" } });
    try {
      await measure(name, "alone", server.pid);
      const { token, rpc } = await session(server);
      const projectId = await createProject(rpc, server.project);
      const ids: string[] = [];
      for (let i = 0; i < Number(args.threads); i++) {
        const threadId = randomUUID();
        await rpc.call("orchestration.dispatchCommand", {
          type: "thread.create",
          commandId: randomUUID(),
          threadId,
          projectId,
          title: `quiet ${i}`,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        }).then(() => ids.push(threadId), (error) => i === 0 && console.log(`${name}: no threads: ${JSON.stringify(error).slice(0, 300)} ${error}`));
      }
      rpc.close();
      const empty = await attachClient(server, token, []);
      await measure(name, "client", server.pid);
      empty.close();
      const client = await attachClient(server, token, ids).catch(async (error) => {
        console.log(`${name}: threads cannot be watched: ${error}`);
        return attachClient(server, token, []);
      });
      await measure(name, "quiet", server.pid);
      client.close();
      await measure(name, "after", server.pid);
    } catch (error) {
      console.error(server.output().slice(-2000));
      throw error;
    } finally {
      await server.stop();
      removeRoot(server);
    }
  }
}
const table = Object.fromEntries(
  Object.keys(Object.values(results)[0]!).map((key) => [
    key,
    Object.fromEntries(
      names.map((n) => {
        const v = results[n]![key]!;
        return [n, `${median(v)} (${Math.min(...v)}..${Math.max(...v)})`];
      }),
    ),
  ]),
);
console.table(table);
if (args.out) fs.writeFileSync(args.out, JSON.stringify(results, null, 1));
process.exit(0);
