// Turns of a real OpenCode 1.x through a running T3 server, over the client protocol: the provider
// card, a launched thread, a command, a subagent, a stop. No account: the model is fake_api.mjs.
//   T3_BLOOD=/path/t3-blood node pkg/provider_opencode/live/server_turn.ts OPENCODE_BINARY [blood|ts-src] [card]
// `card` stops after the provider card, for a server built without orchestration.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { dispatch, watchThread } from "../../../harness/lib/client.ts";
import { sleep } from "../../../harness/lib/clock.ts";
import { exchange, Rpc } from "../../../harness/lib/rpc.ts";
import { freePort, removeRoot, start, target } from "../../../harness/lib/server.ts";

const [binaryPath, name = "blood", only] = process.argv.slice(2);
if (!binaryPath) throw new Error("pass the path of an opencode 1.x binary");
const modelSelection = { instanceId: "opencode", model: "fake/fake-1" };
const apiPort = await freePort();
const api = spawn(process.execPath, [path.join(import.meta.dirname, "fake_api.mjs"), `${apiPort}`], { stdio: "ignore" });
const config = {
  autoupdate: false,
  share: "disabled",
  model: "fake/fake-1",
  small_model: "fake/fake-1",
  provider: {
    fake: {
      npm: "@ai-sdk/openai-compatible",
      name: "Fake",
      options: { baseURL: `http://127.0.0.1:${apiPort}/v1`, apiKey: "none" },
      models: { "fake-1": { name: "Fake 1", tool_call: true, limit: { context: 100000, output: 4096 } } },
    },
  },
};
const server = await start(target(name), apiPort, {
  settings: {
    textGenerationModelSelection: modelSelection,
    providers: { opencode: { enabled: true, binaryPath } },
    providerInstances: { opencode: { driver: "opencode", enabled: true, config: { binaryPath } } },
  },
  env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
});
let failed = false;
const check = (ok: boolean, what: string) => {
  if (!ok) failed = true;
  console.log(`${ok ? "ok" : "MISSING"} ${what}`);
};
async function turns(rpc: Rpc) {
  const projectId = randomUUID();
  await rpc.call("projects.mutate", {
    type: "project.create", commandId: randomUUID(), projectId, title: "live", workspaceRoot: server.project, defaultModelSelection: modelSelection,
  });
  const threadId = randomUUID();
  const first = randomUUID();
  await rpc.call("orchestration.launchThread", {
    commandId: randomUUID(), creationSource: "web", threadId, projectId, title: "live", modelSelection, runtimeMode: "full-access",
    interactionMode: "default", workspaceStrategy: { type: "root" }, initialMessage: { messageId: first, text: "Say hello", attachments: [] },
  });
  const thread = await watchThread(rpc, threadId);
  await thread.runDone(first, 90_000);
  console.log("ok first turn completed");
  for (const [text, what] of [["RUN_COMMAND", "a command"], ["DELEGATE", "a subagent"]] as const) {
    const id = randomUUID();
    await dispatch(rpc, threadId, id, text);
    await thread.runDone(id, 90_000);
    console.log(`ok turn with ${what} completed`);
  }
  const frames: string[] = [];
  await rpc.subscribe(
    "orchestration.subscribeThread",
    { threadId, requestCompletionMarker: true },
    (item: any) => item.kind === "synchronized",
    (_item: any, frame: string) => void frames.push(frame),
  );
  const all = frames.join("");
  for (const want of ["Hello from the fake model", "from-the-shell", "The tool said: ", "CHILD_OK"]) check(all.includes(want), `thread shows ${JSON.stringify(want)}`);
}

try {
  const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
  const { providers } = await rpc.call("server.refreshProviders", { instanceId: "opencode" });
  const card = providers.find((entry: any) => entry.instanceId === "opencode");
  check(
    card?.status === "ready" && card.models.some((model: any) => model.slug === "fake/fake-1"),
    `card ${card?.status}, version ${card?.version}, ${card?.models.length} models: ${card?.message}`,
  );
  if (only !== "card") await turns(rpc);
} catch (error) {
  failed = true;
  console.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
}
if (failed) console.log(server.output().slice(-4000));
const running = () =>
  fs.readdirSync("/proc").filter((pid) => {
    try {
      return /^\d+$/.test(pid) && Number(pid) !== server.pid && fs.readFileSync(`/proc/${pid}/environ`, "utf8").includes(server.home);
    } catch {
      return false;
    }
  }).length;
// Counted before `server.stop`, which would kill what the server forgot.
const before = running();
check(before > 0, `${before} OpenCode processes while T3 runs`);
process.kill(server.pid, "SIGTERM");
for (let i = 0; i < 100 && fs.existsSync(`/proc/${server.pid}`); i++) await sleep(100);
check(!fs.existsSync(`/proc/${server.pid}`), "T3 stopped");
const after = running();
check(after === 0, `${after} OpenCode processes after it stopped`);
await server.stop();
api.kill();
removeRoot(server);
console.log(failed ? "SERVER FAILED" : "SERVER OK");
process.exit(failed ? 1 : 0);
