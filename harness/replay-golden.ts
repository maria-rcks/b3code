// Runs every Replay (dev) scenario through a server and writes the turn items each turn projected.
//   harness/run.sh <vm> 'node replay-golden.ts ts-src /tmp/replay-golden.json'
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { sleep } from "./lib/clock.ts";
import { createProject, session, TERMINAL_RUN } from "./lib/client.ts";
import { SERVER_DIR, start, target } from "./lib/server.ts";

const [name = "ts-src", out = "/tmp/replay-golden.json"] = process.argv.slice(2);
const script = path.join(SERVER_DIR, "scripts/dev-replay-agent.ts");
const scenarios: Array<[string, number]> = [
  ["showcase", 1],
  ["todo-list", 1],
  ["approval", 1],
  ["question", 1],
  ["multi-turn", 2],
  ["command-output", 1],
  ["bench-heavy", 1],
  ["bench-stream", 1],
];
// ONLY=a,b picks scenarios. `bench-stream` streams for many minutes, so it runs only when named.
const only = process.env.ONLY?.split(",");

const server = await start(target(name), 9, {
  settings: {
    providerInstances: {
      devReplay: {
        driver: "acpRegistry",
        displayName: "Replay (dev)",
        config: { source: "local", commandPath: process.execPath, commandArgs: [script] },
      },
    },
  },
});
const { rpc } = await session(server);
const projectId = await createProject(rpc, server.project);
const result: Record<string, unknown[]> = {};

for (const [model, turns] of scenarios.filter(([name]) => (only ? only.includes(name) : name !== "bench-stream"))) {
  const threadId = randomUUID();
  const items = new Map<string, any>();
  const runs = new Map<string, any>();
  const requests = new Map<string, any>();
  // Every entity the run projected, by event type, newest payload per id.
  const entities: Record<string, Map<string, unknown>> = {};
  const note = (event: any) => {
    if (event?.payload) (entities[event.type] ??= new Map()).set(event.payload.id ?? "", event.payload);
    if (event?.type === "turn-item.updated") items.set(event.payload.id, event.payload);
    if (event?.type === "run.updated" || event?.type === "run.created") runs.set(event.payload.id, event.payload);
    if (event?.type === "runtime-request.updated") requests.set(event.payload.id, event.payload);
  };
  const projection = (value: any) => {
    for (const item of value?.turnItems ?? []) items.set(item.id, item);
    for (const run of value?.runs ?? []) runs.set(run.id, run);
    for (const request of value?.runtimeRequests ?? []) requests.set(request.id, request);
  };
  await rpc.call("orchestration.launchThread", {
    commandId: randomUUID(),
    creationSource: "web",
    threadId,
    projectId,
    title: model,
    modelSelection: { instanceId: "devReplay", model },
    runtimeMode: model === "approval" ? "approval-required" : "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: { messageId: randomUUID(), text: "go", attachments: [] },
  });
  await rpc.subscribe(
    "orchestration.subscribeThread",
    { threadId, requestCompletionMarker: true },
    (item) => item.kind === "synchronized",
    (item: any) => {
      if (item.kind === "snapshot") projection(item.snapshot?.projection ?? item.projection);
      if (item.kind === "event") note(item.event);
      if (item.kind === "events") item.events.forEach(note);
    },
  );
  const answered = new Set<string>();
  for (let turn = 1; turn <= turns; turn++) {
    if (turn > 1) {
      // A finished run is still settling for a moment; a message sent in it would be queued.
      await sleep(1500);
      await rpc.call("orchestration.dispatchCommand", {
        type: "message.dispatch",
        commandId: randomUUID(),
        threadId,
        messageId: randomUUID(),
        text: "again",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
    }
    for (let waited = 0; ; waited += 50) {
      for (const request of requests.values()) {
        if (request.status !== "pending" || answered.has(request.id)) continue;
        const question = [...items.values()].find((item) => item.type === "user_input_request");
        // The question's item can arrive after its request; answering needs the question ids.
        if (request.kind === "user_input" && !question) continue;
        answered.add(request.id);
        await rpc.call("orchestration.dispatchCommand", {
          type: "runtime-request.respond",
          commandId: randomUUID(),
          threadId,
          requestId: request.id,
          ...(request.kind === "user_input"
            ? {
                answers: Object.fromEntries(
                  (question?.questions ?? []).map((q: any) => [q.id, q.options?.[0]?.label ?? "yes"]),
                ),
              }
            : { decision: "accept" }),
        });
      }
      const done = [...runs.values()].filter((run) => TERMINAL_RUN.has(run.status)).length;
      if (done >= turn) break;
      if (waited > 1_500_000) throw new Error(`${model}: turn ${turn} never ended`);
      await sleep(50);
    }
  }
  await sleep(500);
  result[model] = [...items.values()].sort((a, b) => a.ordinal - b.ordinal);
  (result[`${model}:entities`] as unknown) = Object.fromEntries(
    Object.entries(entities).map(([type, byId]) => [type, [...byId.values()]]),
  );
  console.log(model, result[model]!.map((item: any) => `${item.type}:${item.status}`).join(" "));
}

fs.writeFileSync(out, JSON.stringify(result, null, 1));
await server.stop();
process.exit(0);
