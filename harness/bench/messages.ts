// Saves what a server sends, one list of messages per connection, for tools/deflate-compare.
//   node messages.ts <ts-src|ts-bundle|blood> <out.json>
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";

import { createProject, dispatch, launchThread, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name, out] = process.argv.slice(2);
const api = await startFakeApi();
const server = await start(target(name!), api.port);
const lists: Record<string, string[]> = {};
try {
  const { token, rpc } = await session(server);
  const open = async (list: string) => {
    const one = await Rpc.connect(server.origin, token);
    lists[list] = [];
    one.socket.addEventListener("message", (event) => lists[list]!.push(event.data as string));
    return one;
  };
  const projectId = await createProject(rpc, server.project);
  const thread = await launchThread(rpc, projectId, "Say hello. bench-run-0");
  const watch = await watchThread(rpc, thread.threadId);
  await watch.runDone(thread.messageId);
  const live = await open("live turns");
  await live.call("server.getConfig");
  live.subscribe("orchestration.subscribeShell", { requestCompletionMarker: true }, (i) => i.kind === "synchronized").catch(() => {});
  await watchThread(live, thread.threadId);
  for (let i = 1; i < 10; i++) {
    const messageId = randomUUID();
    await dispatch(rpc, thread.threadId, messageId, i === 9 ? "Stream. bench-run-9 [[slow:16:200]]" : `Short reply. bench-run-${i}`);
    await watch.runDone(messageId);
  }
  await sleep(1500);
  const snapshots = await open("snapshots");
  for (let i = 0; i < 5; i++) await snapshots.call("orchestration.getThreadProjection", { threadId: thread.threadId });
  const config = await open("config");
  await config.call("server.getConfig");
  const probes = await open("probes");
  for (let i = 0; i < 50; i++) await probes.call("server.probe");
} finally {
  fs.writeFileSync(out!, JSON.stringify(lists));
  await server.stop();
  removeRoot(server);
  api.stop();
}
process.exit(0);
