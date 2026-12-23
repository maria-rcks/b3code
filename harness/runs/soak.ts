// Many turns at once until one fails: T threads in worktrees edit a file turn after turn.
//   [THREADS=20] [TURNS=5000] [PER_THREAD=25] node runs/soak.ts <server>
// A thread is given up after PER_THREAD turns and a new one launched, so sessions keep opening under load.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";

import { createProject, dispatch, launchThread, reportActivity, session, watchThread } from "../lib/client.ts";
import { now } from "../lib/clock.ts";
import { explain } from "../lib/explain.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name = "blood"] = process.argv.slice(2);
const wanted = Number(process.env.TURNS ?? 5000);
const perThread = Number(process.env.PER_THREAD ?? 25);
const api = await startFakeApi();
const server = await start(target(name), api.port);
const { rpc } = await session(server);
await reportActivity(rpc, server.project);
const projectId = await createProject(rpc, server.project);
let begun = 0;
let done = 0;
let threads = 0;
let failures = 0;
const memory = (pid: number) => Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024);
const from = now();
const lane = async () => {
  while (begun < wanted) {
    begun++;
    const thread = await launchThread(rpc, projectId, `Say hello. bench-run-${begun}`, { type: "worktree", baseRef: "main" });
    threads++;
    const watch = await watchThread(rpc, thread.threadId);
    const turn = async (messageId: string) => {
      try {
        await watch.runDone(messageId);
        done++;
        if (done % (Number(process.env.EVERY ?? 500)) === 0) console.log(`${done} turns, ${threads} threads, ${failures} failed, ${Math.round((now() - from) / 1000)} s, server ${memory(server.pid)} MB, harness ${memory(process.pid)} MB`);
        return true;
      } catch (error) {
        failures++;
        console.log(`FAILED after ${done} turns: ${error}\n${explain(server, thread.threadId)}`);
        return false;
      }
    };
    let going = await turn(thread.messageId);
    for (let i = 1; going && i < perThread && begun < wanted; i++) {
      begun++;
      const messageId = randomUUID();
      await dispatch(rpc, thread.threadId, messageId, `Edit a file. [[edit-files]] bench-run-${begun}`);
      going = await turn(messageId);
    }
    watch.interrupt();
    await rpc.call("orchestration.dispatchCommand", { type: "thread.archive", commandId: randomUUID(), threadId: thread.threadId });
    if (failures >= 5) return;
  }
};
await Promise.all(Array.from({ length: Number(process.env.THREADS ?? 20) }, lane));
console.log(`${done} turns completed in ${threads} threads, ${failures} failed, ${Math.round((now() - from) / 1000)} s`);
await server.stop();
api.stop();
if (failures === 0) removeRoot(server);
else console.log(`kept ${server.root}`);
process.exit(failures === 0 ? 0 : 1);
