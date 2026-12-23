// First turns in a new HOME, over and over: each round starts a server and launches N threads at once.
//   [THREADS=5] [ROUNDS=100] [TURNS=3] [SHOW=<regex of log lines to print>] node runs/fresh.ts <server>
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";

import { createProject, dispatch, launchThread, reportActivity, session, watchThread } from "../lib/client.ts";
import { explain } from "../lib/explain.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name = "blood"] = process.argv.slice(2);
const rounds = Number(process.env.ROUNDS ?? 100);
const api = await startFakeApi();
let done = 0;
let failures = 0;
for (let round = 1; round <= rounds && failures < 4; round++) {
  const server = await start(target(name), api.port);
  const { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  await Promise.all(
    Array.from({ length: Number(process.env.THREADS ?? 5) }, async (_, i) => {
      const t = await launchThread(rpc, projectId, `Say hello. bench-run-${i}`, { type: "worktree", baseRef: "main" });
      try {
        const watch = await watchThread(rpc, t.threadId);
        await watch.runDone(t.messageId);
        done++;
        for (let turn = 1; turn < Number(process.env.TURNS ?? 3); turn++) {
          const messageId = randomUUID();
          await dispatch(rpc, t.threadId, messageId, `Edit a file. [[edit-files]] bench-run-${round}${i}${turn}`);
          await watch.runDone(messageId);
          done++;
        }
      } catch (error) {
        failures++;
        console.log(`round ${round}: ${error}\n${explain(server, t.threadId)}`);
      }
    }),
  );
  if (process.env.SHOW) for (const line of fs.readFileSync(server.logFile, "utf8").split("\n")) if (new RegExp(process.env.SHOW).test(line)) console.log(line.slice(0, 600));
  rpc.close();
  await server.stop();
  removeRoot(server);
  if (round % 25 === 0) console.log(`${round} rounds, ${done} turns, ${failures} failed`);
}
console.log(`${done} turns completed, ${failures} failed`);
api.stop();
process.exit(failures === 0 ? 0 : 1);
