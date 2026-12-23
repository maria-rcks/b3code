// A workflow with two agents in parallel on the Replay provider, then a question, through a
// server's own RPC. With two servers, the first runs the agents and the second, started on the same
// database, answers the question and finishes the run from the journal.
//   harness/run.sh <vm> is the usual way in: the harness libraries come from T3_HARNESS.
//   node e2e.mjs <server command...> [-- <second server command...>]
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const harness = process.env.T3_HARNESS ?? path.join(os.homedir(), "t3code/scripts/.blood-harness");
const { exchange, Rpc } = await import(`${harness}/lib/rpc.ts`);
const { createProject } = await import(`${harness}/lib/client.ts`);
const argv = process.argv.slice(2);
const cut = argv.indexOf("--");
const first = cut < 0 ? argv : argv.slice(0, cut);
const second = cut < 0 ? undefined : argv.slice(cut + 1);
const base = mkdtempSync(path.join(os.tmpdir(), "wfa-"));
const project = path.join(base, "project");
for (const dir of ["userdata", "workflows", "project"]) mkdirSync(path.join(base, dir));
const agentScript = path.join(os.homedir(), "t3code/apps/server/scripts/dev-replay-agent.ts");
// The instance a dev server seeds, so either server has the Replay provider.
const devReplay = { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [agentScript] } };
writeFileSync(path.join(base, "userdata/settings.json"), JSON.stringify({ workflowsEnabled: true, providerInstances: { devReplay } }));
let port = 4970 + Math.floor(Math.random() * 20);
let log = "";
let server;
const start = ([command, ...args]) => {
  port += 1;
  log = "";
  server = spawn(command, [...args, "serve", "--base-dir", base, "--port", String(port), "--host", "127.0.0.1", project], {
    env: { ...process.env, T3_DEV_REPLAY_AGENT: agentScript },
    detached: true,
  });
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (log += chunk));
};
const stop = async () => {
  const gone = new Promise((resolve) => server.once("exit", resolve));
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    return;
  }
  const hard = setTimeout(() => process.kill(-server.pid, "SIGKILL"), 10_000);
  await gone;
  clearTimeout(hard);
};
const connect = async () => {
  const token = await until("pairing token", () => /^Token: (\S+)$/m.exec(log)?.[1]);
  return Rpc.connect(`http://127.0.0.1:${port}`, await exchange(`http://127.0.0.1:${port}`, token));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const query = (sql) => {
  try {
    const db = new DatabaseSync(path.join(base, "userdata/statev2.sqlite"), { readOnly: true });
    db.exec("PRAGMA busy_timeout = 2000");
    const rows = db.prepare(sql).all();
    db.close();
    return rows;
  } catch {
    return [];
  }
};
const until = async (what, check, ms = 60_000) => {
  for (let waited = 0; waited < ms; waited += 100) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`never: ${what}`);
};
let ok = false;
try {
  start(first);
  let rpc = await connect();
  const projectId = await createProject(rpc, project);
  const source = `const { agent, webhook, WebhookRequest, workflow } = T3;
const ask = (name, model) => agent(name, { project: ${JSON.stringify(projectId)}, brief: "Say what you see.", model: { instanceId: "devReplay", model } });
export default workflow("agents", { version: 1, payload: WebhookRequest, triggers: [webhook("go")], resumeAfter: [] }, () =>
  Effect.gen(function* () {
    const [left, right] = yield* Effect.all([ask("left", "todo-list"), ask("right", "command-output")], { concurrency: "unbounded" });
    const answer = yield* T3.ask("go", { title: "Ship?", choices: ["yes", "no"] });
    return { left: left.value, right: right.value, answer: Option.getOrNull(answer)?.choice };
  }),
);
`;
  const saved = await rpc.call("workflows.saveDefinition", { name: "agents.ts", source });
  console.log("saved", JSON.stringify(saved));
  const hook = await until("hook", () => query("SELECT hook_id, token FROM workflow_hooks")[0]);
  const answer = await fetch(`http://127.0.0.1:${port}/api/hooks/${hook.hook_id}/${hook.token}`, { method: "POST", body: "go" });
  console.log("hook", answer.status);
  const open = await until("the question", () => query("SELECT run_id FROM workflow_waits WHERE name = 'go' AND signalled_at IS NULL")[0], 90_000);
  // Let the pass park before the server goes away; stopping inside it would rerun the question.
  await until("the run to wait", () => query("SELECT 1 FROM workflow_runs WHERE status = 'waiting'")[0]);
  await sleep(2_000);
  console.log("asked after agents", JSON.stringify(query("SELECT name, status, attempts FROM workflow_steps WHERE kind = 'agent' ORDER BY name")));
  if (second) {
    await stop();
    start(second);
    rpc = await connect();
    console.log("switched servers");
  }
  await rpc.call("workflows.answer", { runId: open.run_id, name: "go", choice: "yes" });
  const run = await until("run ended", () => query("SELECT status, detail, result_json FROM workflow_runs WHERE status IN ('completed', 'paused', 'stopped')")[0], 90_000);
  console.log("run", run.status, run.detail ?? "");
  console.log("result", run.result_json?.slice(0, 600));
  for (const step of query("SELECT name, kind, status, attempts, thread_id IS NOT NULL AS thread FROM workflow_steps ORDER BY name")) console.log("step", JSON.stringify(step));
  const threads = query("SELECT thread_id, json_extract(payload_json, '$.workflowRun.step') AS step FROM orchestration_v2_projection_threads");
  console.log("threads", threads.length, JSON.stringify(threads.map((t) => t.step)));
  const runs = query("SELECT status, count(*) AS n FROM orchestration_v2_projection_runs GROUP BY status");
  console.log("agent turns", JSON.stringify(runs));
  ok = run.status === "completed" && threads.length === 2 && runs.length === 1 && runs[0].n === 2 && query("SELECT 1 FROM workflow_steps WHERE attempts > 1").length === 0;
} catch (error) {
  console.log(String(error));
  console.log(query("SELECT name, status, detail FROM workflow_steps"));
  console.log(log.slice(-3000));
} finally {
  await stop();
  rmSync(base, { recursive: true, force: true });
}
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
