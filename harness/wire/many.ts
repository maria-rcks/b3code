// Memory and time with many subscribed sockets that agreed on compression.
//   node wire/many.ts [--servers ts-bundle,blood] [--clients 300] [--idle 30]
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { createProject, dispatch, launchThread, session, watchThread } from "../lib/client.ts";
import { now, sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { sample } from "../lib/proc.ts";
import { Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({
  options: {
    servers: { type: "string", default: "ts-bundle,blood" },
    clients: { type: "string", default: "300" },
    idle: { type: "string", default: "30" },
  },
});
const api = await startFakeApi();
for (const name of args.servers.split(",")) {
  const server = await start(target(name), api.port);
  try {
    const { token, rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const thread = await launchThread(rpc, projectId, "Say hello. bench-run-0");
    const own = await watchThread(rpc, thread.threadId);
    await own.runDone(thread.messageId);
    for (let i = 1; i < 10; i++) {
      const messageId = randomUUID();
      await dispatch(rpc, thread.threadId, messageId, `Short reply. bench-run-${i}`);
      await own.runDone(messageId);
    }
    await sleep(2000);
    const row: Record<string, number> = { before: sample(server.pid).rssMB };
    let cpu = sample(server.pid).cpuMs;
    const clients = await Promise.all(Array.from({ length: Number(args.clients) }, () => Rpc.connect(server.origin, token)));
    row.connected = sample(server.pid).rssMB;
    const watches = await Promise.all(clients.map((c) => watchThread(c, thread.threadId)));
    await sleep(1000);
    row.subscribed = sample(server.pid).rssMB;
    row.subscribeCpuMs = sample(server.pid).cpuMs - cpu;
    cpu = sample(server.pid).cpuMs;
    const from = now();
    const messageId = randomUUID();
    await dispatch(rpc, thread.threadId, messageId, "Stream. bench-run-99 [[slow:16:250]]");
    await Promise.all(watches.map((w) => w.runDone(messageId)));
    row.turnMs = now() - from;
    row.turnCpuMs = sample(server.pid).cpuMs - cpu;
    row.afterTurn = sample(server.pid).rssMB;
    await sleep(Number(args.idle) * 1000);
    row.idle = sample(server.pid).rssMB;
    console.log(name, JSON.stringify(row, (_, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)), clients[0]!.socket.extensions);
    for (const c of clients) c.close();
    rpc.close();
  } finally {
    await server.stop();
    removeRoot(server);
  }
}
api.stop();
process.exit(0);
