// Real Claude turns through a running server, over the unmodified client protocol: launch a thread,
// run a tool, send a follow-up. The model is pkg/provider_claude/live/fake_api.mjs.
//   T3_BLOOD=/tmp/t3-blood node claude-turn.ts <fake_api.mjs> [blood|ts-src]
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { sleep } from "./lib/clock.ts";
import { createProject, dispatch, launchThread, watchThread } from "./lib/client.ts";
import { Rpc, exchange } from "./lib/rpc.ts";
import { freePort, start, target } from "./lib/server.ts";

const [fakeApi, name = "blood"] = process.argv.slice(2);
if (!fakeApi) throw new Error("pass the path of fake_api.mjs");
const apiPort = await freePort();
const apiLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claude-turn-")), "api.log");
const api = spawn(process.execPath, [fakeApi, `${apiPort}`, apiLog], { stdio: "ignore" });
await sleep(500);
const server = await start(target(name), apiPort);
let failed = true;
try {
  const token = await exchange(server.origin, server.credential);
  const rpc = await Rpc.connect(server.origin, token);
  const projectId = await createProject(rpc, server.project);
  const { threadId, messageId } = await launchThread(rpc, projectId, "SAY_ALPHA please");
  const thread = await watchThread(rpc, threadId);
  await thread.runDone(messageId, 90_000);
  console.log("ok first turn completed");
  const second = randomUUID();
  await dispatch(rpc, threadId, second, "RUN_TOOL please");
  await thread.runDone(second, 90_000);
  console.log(`ok tool turn completed, file written: ${fs.existsSync(path.join(server.project, "approved.txt"))}`);
  const seen: string[] = [];
  const sub = await rpc.subscribe(
    "orchestration.subscribeThread",
    { threadId, requestCompletionMarker: true },
    (item: any) => item.kind === "synchronized",
    (_item: any, frame: string) => void seen.push(frame),
  );
  const all = seen.join("");
  for (const want of ["Alpha beta gamma.", "approved-run", "Tool finished."])
    console.log(`${all.includes(want) ? "ok" : "MISSING"} thread shows ${JSON.stringify(want)}`);
  sub.interrupt?.();
  failed = !all.includes("Tool finished.");
} catch (error) {
  console.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
  console.log(server.output().slice(-3000));
} finally {
  console.log("--- what the API saw");
  console.log(fs.existsSync(apiLog) ? fs.readFileSync(apiLog, "utf8") : "nothing");
  await server.stop();
  api.kill();
}
process.exit(failed ? 1 : 0);
