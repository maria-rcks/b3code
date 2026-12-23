// One thread through the real `opencode` 2.x on a server under test, with a fake model API: a reply, a
// command that needs approval, a T3 tool, a stop, and a reply after it. Prints and saves the rows both servers
// store, so they can be compared.
//   node opencode2.ts <ts-src|blood> <out.json>     (python3 and opencode on PATH)
// FAKE_API names pkg/provider_opencode2/live/fake/model_api.py. STOP=0 leaves the stop out, for a
// server whose orchestrator has no `run.interrupt`.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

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
  settings: { providerInstances: { opencode: { driver: "opencode", enabled: true, config: {} } } },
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
let dump = () => {};
try {
  // TypeScript reads the installed version in the background after it starts.
  await sleep(name === "blood" ? 0 : 5000);
  const { rpc } = await session(server);
  const projectId = await createProject(rpc, server.project);
  const threadId = randomUUID();
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  const rows = (table: string): any[] =>
    db
      .prepare(`SELECT payload_json FROM orchestration_v2_projection_${table} WHERE thread_id = ?`)
      .all(threadId)
      .map((row: any) => JSON.parse(row.payload_json));
  dump = () => {
    for (const table of ["runs", "provider_sessions", "provider_turns", "runtime_requests", "turn_items"])
      for (const row of rows(table)) console.log(table, JSON.stringify(row).slice(0, 700));
  };
  const until = async (what: string, done: () => boolean, ms = 60_000) => {
    for (let waited = 0; !done(); waited += 25) {
      if (waited > ms) throw new Error(`never saw: ${what}`);
      await sleep(25);
    }
  };
  const ended = () => rows("runs").filter((run) => TERMINAL_RUN.has(run.status)).length;
  const command = (body: object) =>
    rpc.call("orchestration.dispatchCommand", { commandId: randomUUID(), threadId, ...body } as any);
  const send = async (text: string) => {
    // A message sent while the last run's checkpoint is taken is queued, which is not under test.
    await sleep(1500);
    await command({
      type: "message.dispatch",
      messageId: randomUUID(),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
  };
  // Not `orchestration.launchThread`: both servers have these two commands since early on.
  await command({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    projectId,
    title: "live",
    modelSelection: { instanceId: "opencode", model: "fake/fake-model" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  await send("SAY_ALPHA please");
  await until("the first reply", () => ended() >= 1);
  await send("RUN_TOOL please");
  await until("an approval", () => rows("runtime_requests").some((r) => r.status === "pending"));
  const request = rows("runtime_requests").find((r) => r.status === "pending");
  await command({ type: "runtime-request.respond", requestId: request.id, decision: "accept" });
  await until("the command's turn", () => ended() >= 2);
  await send("RUN_MCP please");
  await until("the MCP turn", () => ended() >= 3);
  const stops = process.env.STOP !== "0";
  if (stops) {
    await send("SLOW stream");
    await until("streamed text", () =>
      rows("turn_items").some((i) => i.type === "assistant_message" && String(i.text).includes("tick")),
    );
    const running = rows("runs").find((run) => !TERMINAL_RUN.has(run.status));
    await command({ type: "run.interrupt", runId: running.id });
    await until("the stopped turn", () => ended() >= 4);
  }
  await send("SAY_ALPHA again");
  await until("the last reply", () => ended() >= (stops ? 5 : 4));
  await sleep(500);
  const ids = new Map<string, string>();
  for (const run of rows("runs").sort((a, b) => a.ordinal - b.ordinal)) {
    ids.set(run.id, `run ${run.ordinal}`);
    steps.push({ run: run.ordinal, status: run.status });
  }
  for (const i of rows("turn_items").sort((a, b) => a.ordinal - b.ordinal)) {
    // How much of the slow reply arrives before the stop is timing.
    const text = i.text === undefined ? undefined : String(i.text).replace(/^(tick\d+ )+$/, "ticks ");
    steps.push({
      run: ids.get(i.runId),
      type: i.type,
      status: i.status,
      ...(text === undefined ? {} : { text }),
      ...Object.fromEntries(
        ["title", "toolName", "input", "output", "exitCode", "prompt", "requestKind", "decision", "streaming"]
          .filter((key) => i[key] !== undefined)
          .map((key) => [key, JSON.parse(JSON.stringify(i[key]).replace(/t3-code-[0-9a-f]+/g, "t3-code-ID"))]),
      ),
    });
  }
} catch (error) {
  failed = String(error);
  dump();
}
const kids = descendants(server.pid).length;
await server.stop();
api.kill();
const log = server.output();
if (failed) console.log(log.slice(-3000));
for (const step of steps) console.log(JSON.stringify(step));
console.log(JSON.stringify({ server: name, childrenWhileRunning: kids, mcp: [...new Set(apiLog.join("").match(/(?<=named: ).*/g))], failed }));
fs.writeFileSync(out, JSON.stringify(steps, null, 1));
removeRoot(server);
process.exit(failed ? 1 : 0);
