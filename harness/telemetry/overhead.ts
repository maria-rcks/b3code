// node telemetry/overhead.ts [server] [rounds]
// What recording costs one RPC: `server.probe`, the smallest there is, with spans off, on, and on with
// OTLP export to a local collector. CPU is the server's own, from /proc; variants alternate each round.
import * as fs from "node:fs";

import { now, sleep } from "../lib/clock.ts";
import { exchange, Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";
import { collector } from "./collector.ts";

const name = process.argv[2] ?? "blood";
const rounds = Number(process.argv[3] ?? 5);
const fake = await collector();
const variants = {
  off: { T3CODE_TRACE_MIN_LEVEL: "None" },
  on: {},
  exported: { OTEL_SDK_DISABLED: "false", T3CODE_OTLP_TRACES_URL: `${fake.url}/t`, T3CODE_OTLP_METRICS_URL: `${fake.url}/m`, T3CODE_OTLP_LOGS_URL: `${fake.url}/l` },
};
const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]!;
const cpuUs = (pid: number) => {
  const text = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  const words = text.slice(text.lastIndexOf(")") + 2).split(" ");
  return (Number(words[11]) + Number(words[12])) * 10_000;
};

const servers = await Promise.all(
  Object.entries(variants).map(async ([variant, env]) => {
    const server = await start(target(name), 1, { env });
    const token = await exchange(server.origin, server.credential);
    const sockets = await Promise.all([1, 2, 3, 4].map(() => Rpc.connect(server.origin, token)));
    return { variant, server, sockets, alone: [] as number[], cpu: [] as number[], rate: [] as number[] };
  }),
);
const run = async (s: (typeof servers)[number], ms: number, width: number, keep: boolean) => {
  const before = cpuUs(s.server.pid);
  const from = now();
  let calls = 0;
  await Promise.all(
    s.sockets.flatMap((socket) =>
      Array.from({ length: width }, async () => {
        while (now() - from < ms) {
          await socket.call("server.probe");
          calls++;
        }
      }),
    ),
  );
  if (keep) {
    s.rate.push((calls / (now() - from)) * 1000);
    s.cpu.push((cpuUs(s.server.pid) - before) / calls);
  }
};
for (const s of servers) await run(s, 1000, 8, false);
for (let round = 0; round < rounds; round++) {
  for (const s of round % 2 ? servers.toReversed() : servers) {
    const times: number[] = [];
    for (let i = 0; i < 1500; i++) {
      const at = now();
      await s.sockets[0]!.call("server.probe");
      times.push(now() - at);
    }
    s.alone.push(median(times) * 1000);
    await run(s, 2000, 16, true);
    await sleep(100);
  }
}
for (const s of servers) {
  const trace = `${s.server.baseDir}/userdata/logs/server.trace.ndjson`;
  const range = (list: number[]) => `${Math.min(...list).toFixed(1)}-${Math.max(...list).toFixed(1)}`;
  console.log(
    `${s.variant.padEnd(9)} CPU ${median(s.cpu).toFixed(1)} us/request (${range(s.cpu)}), one at a time ${median(s.alone).toFixed(0)} us (${range(s.alone)}), ${Math.round(median(s.rate))} requests/s, RSS ${Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${s.server.pid}/status`, "utf8"))![1]) / 1024)} MB${fs.existsSync(trace) ? ", trace files written" : ""}${s.server.output().includes("could not keep up") ? ", RECORDS DROPPED" : ""}`,
  );
  for (const socket of s.sockets) socket.close();
  await s.server.stop();
  removeRoot(s.server);
}
fake.close();
process.exit(0);
