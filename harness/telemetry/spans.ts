// Runs the same turns on a server and counts what its trace file holds, by span name.
//   node telemetry/spans.ts <server> [turns] [--out file]
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

import { createProject, dispatch, modelSelection, reportActivity, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name = "blood", turnsArg = "3"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1]! : undefined;
const api = await startFakeApi();
const server = await start(target(name), api.port);
let stopped = false;
try {
  const { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  const threadId = randomUUID();
  await rpc.call("orchestration.dispatchCommand", {
    type: "thread.create", commandId: randomUUID(), threadId, projectId, title: "bench", modelSelection,
    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
  });
  const watch = await watchThread(rpc, threadId);
  for (let i = 0; i < Number(turnsArg); i++) {
    const messageId = randomUUID();
    await dispatch(rpc, threadId, messageId, i === 0 ? "Edit a file. [[edit-files]] bench-run-1" : `again ${i}`);
    await watch.runDone(messageId, 60_000);
  }
  for (let i = 0; i < 20; i++) await rpc.call("server.probe", {});
  await rpc.call("server.getSettings", {});
  await rpc.call("server.getConfig", {});
  watch.interrupt();
  await sleep(Number(process.env.IDLE_MS ?? 3_000));
  await server.stop();
  stopped = true;
  const dir = path.join(server.baseDir, "userdata/logs");
  const files = fs.readdirSync(dir).filter((f) => f.startsWith("server.trace.ndjson"));
  const names = new Map<string, number>();
  let records = 0;
  let bytes = 0;
  const all: any[] = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    bytes += text.length;
    for (const line of text.split("\n")) {
      if (!line) continue;
      const record = JSON.parse(line);
      records++;
      all.push(record);
      names.set(record.name, (names.get(record.name) ?? 0) + 1);
    }
  }
  console.log(`${name}: ${records} records, ${bytes} bytes, ${names.size} names`);
  for (const [n, c] of [...names].sort((a, b) => b[1] - a[1])) console.log(`${String(c).padStart(6)}  ${n}`);
  if (out) fs.writeFileSync(out, all.map((r) => JSON.stringify(r)).join("\n"));
} finally {
  if (!stopped) await server.stop();
  removeRoot(server);
  api.stop();
}
