// What compression costs one server: snapshots asked for one at a time by a client that offers it and one that does
// not, and the server's CPU per answer.
//   node wire/cost.ts [--servers ts-bundle,blood] [--calls 400] [--rounds 3]
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { createProject, dispatch, launchThread, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { sample } from "../lib/proc.ts";
import { removeRoot, start, target, type Server } from "../lib/server.ts";
import { median, percentile, round } from "../lib/stats.ts";
import { frame, Raw } from "./raw.ts";

const { values: args } = parseArgs({
  options: { servers: { type: "string", default: "ts-bundle,blood" }, calls: { type: "string", default: "400" }, rounds: { type: "string", default: "3" } },
});
const calls = Number(args.calls);
const api = await startFakeApi();
const ready: Array<{ name: string; server: Server; token: string; threadId: string }> = [];
const rows: Record<string, Record<string, number[]>> = {};
try {
  for (const name of args.servers.split(",")) {
    const server = await start(target(name), api.port);
    const { token, rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const thread = await launchThread(rpc, projectId, "Say hello. bench-run-0");
    const watch = await watchThread(rpc, thread.threadId);
    await watch.runDone(thread.messageId);
    for (let i = 1; i < 10; i++) {
      const messageId = randomUUID();
      await dispatch(rpc, thread.threadId, messageId, `Short reply. bench-run-${i}`);
      await watch.runDone(messageId);
    }
    rpc.close();
    ready.push({ name, server, token, threadId: thread.threadId });
  }
  await sleep(3000);
  for (let r = 0; r < Number(args.rounds); r++)
    for (const { name, server, token, threadId } of r % 2 ? [...ready].reverse() : ready)
      for (const offer of r % 2 ? [undefined, "permessage-deflate"] : ["permessage-deflate", undefined]) {
        const raw = await Raw.connect(server.origin, token, offer);
        let got = 0;
        let bytes = 0;
        const ask = (id: number) => raw.write(frame(JSON.stringify({ _tag: "Request", id: String(id), tag: "orchestration.getThreadProjection", payload: { threadId }, headers: [] })));
        const times: number[] = [];
        let cpu = 0;
        for (let i = 0; i < calls + 50; i++) {
          if (i === 50) cpu = sample(server.pid).cpuMs;
          const from = performance.now();
          const seen = raw.messages.length;
          ask(i);
          await raw.until(() => raw.messages.length > seen);
          const m = raw.messages.at(-1)!;
          if (i >= 50) {
            times.push(performance.now() - from);
            bytes += m.wire;
            got++;
          }
        }
        const row = (rows[`${name} ${offer ? "compressed" : "plain"}`] ??= {});
        (row.p50Ms ??= []).push(percentile(times, 50));
        (row.p99Ms ??= []).push(percentile(times, 99));
        (row.cpuMsPerAnswer ??= []).push((sample(server.pid).cpuMs - cpu) / got);
        (row.bytes ??= []).push(bytes / got);
        raw.end();
      }
} finally {
  for (const { server } of ready) {
    await server.stop();
    removeRoot(server);
  }
  api.stop();
}
for (const [name, row] of Object.entries(rows)) console.log(name.padEnd(24), Object.entries(row).map(([k, v]) => `${k} ${round(median(v), 2)} [${round(Math.min(...v), 2)}..${round(Math.max(...v), 2)}]`).join("  "));
process.exit(0);
