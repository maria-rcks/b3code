// What both servers count for finished runs: one that completed and one the user stopped, over OTLP JSON.
//   T3_BLOOD=<binary> node telemetry/run-metrics.ts
import { randomUUID } from "node:crypto";

import { sleep } from "../lib/clock.ts";
import { createProject, dispatch, launchThread, session, watchThread } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";
import { collector } from "./collector.ts";

const measure = async (name: string) => {
  const api = await startFakeApi();
  const fake = await collector();
  const server = await start(target(name), api.port, { env: { OTEL_SDK_DISABLED: "false", T3CODE_OTLP_METRICS_URL: `${fake.url}/v1/metrics`, T3CODE_OTLP_EXPORT_INTERVAL_MS: "1000" } });
  try {
    const { rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const thread = await launchThread(rpc, projectId, "hello bench-run-1");
    const watch = await watchThread(rpc, thread.threadId);
    await watch.runDone(thread.messageId);
    const messageId = randomUUID();
    await dispatch(rpc, thread.threadId, messageId, "count [[slow:200:50]] bench-run-2");
    for (let i = 0; i < 200 && !(await api.log()).some((e: any) => (e.words?.length ?? 0) > 2); i++) await sleep(50);
    await rpc.call("orchestration.dispatchCommand", { type: "run.interrupt", commandId: randomUUID(), threadId: thread.threadId, runId: `run:thread:${thread.threadId}:ordinal:2` });
    await watch.runDone(messageId).catch(() => {});
    await sleep(2500);
    (rpc as any).socket.close();
  } finally {
    await server.stop();
    api.stop();
  }
  const metrics: any[] = JSON.parse(fake.received.filter((r: any) => r.path.startsWith("/v1/metrics")).at(-1)!.body.toString()).resourceMetrics[0].scopeMetrics[0].metrics;
  removeRoot(server);
  return metrics
    .filter((m) => /^t3_runs?_/.test(m.name))
    .flatMap((m) => (m.sum ?? m.histogram ?? m.gauge).dataPoints.map((p: any) => `${m.name} ${p.attributes.map((a: any) => `${a.key}=${Object.values(a.value)[0]}`).sort().join(" ")} ${p.count ?? p.asDouble ?? p.asInt}`))
    .sort();
};
const ts = await measure("ts-src");
const blood = await measure("blood");
console.log(ts.join("\n"));
console.log(JSON.stringify(ts) === JSON.stringify(blood) ? "same" : `DIFFER\n${blood.join("\n")}`);
process.exit(0);
