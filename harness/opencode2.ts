// One thread through the real `opencode` 2.x on a server under test, with a fake model API: a reply, a
// command that needs approval, a stop, and a reply after it. Prints and saves what the client saw, so
// two servers can be compared.
//   node opencode2.ts <ts-src|blood> <out.json>     (python3 and opencode on PATH)
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { sleep } from "./lib/clock.ts";
import { createProject, session, TERMINAL_RUN } from "./lib/client.ts";
import { descendants } from "./lib/proc.ts";
import { freePort, removeRoot, start, target } from "./lib/server.ts";

const [name = "blood", out = "/tmp/opencode2.json"] = process.argv.slice(2);
const FAKE_API = process.env.FAKE_API ?? "model_api.py";
const port = await freePort();
const apiLog: string[] = [];
const api = spawn("python3", [FAKE_API, `${port}`], { stdio: ["ignore", "pipe", "inherit"] });
api.stdout.on("data", (chunk) => apiLog.push(chunk.toString()));

const server = await start(target(name), port, {
  settings: { providerInstances: { opencode: { driver: "opencode", config: {} } } },
  setupProject: (project) => {
    const config = path.join(path.dirname(project), "home/.config/opencode");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(
      path.join(config, "opencode.json"),
      JSON.stringify({
        provider: {
          fake: {
            npm: "@ai-sdk/openai-compatible",
            name: "Fake",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "none" },
            models: { "fake-model": { name: "Fake model", tool_call: true, limit: { context: 32000, output: 4000 } } },
          },
        },
        model: "fake/fake-model",
      }),
    );
  },
});
const steps: unknown[] = [];
let failed = "";
try {
  // TypeScript reads the installed version in the background after it starts.
  await sleep(name === "blood" ? 0 : 5000);
  const { rpc } = await session(server);
  const projectId = await createProject(rpc, server.project);
  const threadId = randomUUID();
  const items = new Map<string, any>();
  const runs = new Map<string, any>();
  const requests = new Map<string, any>();
  const note = (event: any) => {
    if (event?.type === "turn-item.updated") items.set(event.payload.id, event.payload);
    if (event?.type === "run.updated" || event?.type === "run.created") runs.set(event.payload.id, event.payload);
    if (event?.type === "runtime-request.updated") requests.set(event.payload.id, event.payload);
  };
  const until = async (what: string, done: () => boolean, ms = 60_000) => {
    for (let waited = 0; !done(); waited += 25) {
      if (waited > ms) throw new Error(`never saw: ${what}`);
      await sleep(25);
    }
  };
  const ended = () => [...runs.values()].filter((run) => TERMINAL_RUN.has(run.status)).length;
  const command = (body: object) =>
    rpc.call("orchestration.dispatchCommand", { commandId: randomUUID(), threadId, ...body } as any);
  const send = (text: string) =>
    command({
      type: "message.dispatch",
      messageId: randomUUID(),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
  await rpc.call("orchestration.launchThread", {
    commandId: randomUUID(),
    creationSource: "web",
    threadId,
    projectId,
    title: "live",
    modelSelection: { instanceId: "opencode", model: "fake/fake-model" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: { messageId: randomUUID(), text: "SAY_ALPHA please", attachments: [] },
  });
  await rpc.subscribe(
    "orchestration.subscribeThread",
    { threadId, requestCompletionMarker: true },
    (item) => item.kind === "synchronized",
    (item: any) => {
      const p = item.kind === "snapshot" ? (item.snapshot?.projection ?? item.projection) : undefined;
      for (const one of p?.turnItems ?? []) items.set(one.id, one);
      for (const one of p?.runs ?? []) runs.set(one.id, one);
      for (const one of p?.runtimeRequests ?? []) requests.set(one.id, one);
      if (item.kind === "event") note(item.event);
      if (item.kind === "events") item.events.forEach(note);
    },
  );
  await until("the first reply", () => ended() >= 1);
  await send("RUN_TOOL please");
  await until("an approval", () => [...requests.values()].some((r) => r.status === "pending"));
  const request = [...requests.values()].find((r) => r.status === "pending");
  await command({ type: "runtime-request.respond", requestId: request.id, decision: "accept" });
  await until("the command's turn", () => ended() >= 2);
  await send("SLOW stream");
  await until("streamed text", () =>
    [...items.values()].some((i) => i.type === "assistant_message" && String(i.text).includes("tick")),
  );
  const running = [...runs.values()].find((run) => !TERMINAL_RUN.has(run.status));
  await command({ type: "run.interrupt", runId: running.id });
  await until("the stopped turn", () => ended() >= 3);
  await send("SAY_ALPHA again");
  await until("the last reply", () => ended() >= 4);
  await sleep(500);
  const ids = new Map<string, string>();
  for (const run of [...runs.values()].sort((a, b) => a.ordinal - b.ordinal)) {
    ids.set(run.id, `run ${run.ordinal}`);
    steps.push({ run: run.ordinal, status: run.status });
  }
  for (const i of [...items.values()].sort((a, b) => a.ordinal - b.ordinal)) {
    // How much of the slow reply arrives before the stop is timing.
    const text = i.text === undefined ? undefined : String(i.text).replace(/^(tick\d+ )+$/, "ticks ");
    steps.push({
      run: ids.get(i.runId),
      type: i.type,
      status: i.status,
      ...(text === undefined ? {} : { text }),
      ...Object.fromEntries(
        ["title", "input", "output", "exitCode", "prompt", "requestKind", "decision", "streaming"]
          .filter((key) => i[key] !== undefined)
          .map((key) => [key, i[key]]),
      ),
    });
  }
} catch (error) {
  failed = String(error);
}
const kids = descendants(server.pid).length;
await server.stop();
api.kill();
const log = server.output();
if (failed) console.log(log.slice(-3000));
for (const step of steps) console.log(JSON.stringify(step));
console.log(JSON.stringify({ server: name, childrenWhileRunning: kids, toolsOffered: /tools:.*t3/.test(apiLog.join("")), failed }));
fs.writeFileSync(out, JSON.stringify(steps, null, 1));
removeRoot(server);
process.exit(failed ? 1 : 0);
