// A workflow with two agents in parallel, then a question, through a server's own RPC: on the Replay
// provider, or on the real `claude` CLI with pkg/provider_claude/live/fake_api.mjs as its model. With
// two servers, the first runs the agents and the second, started on the same directories, answers the
// question and finishes the run from the journal.
//   node e2e.mjs <fake_api.mjs> <replay|claude> <ts-src|blood> [<ts-src|blood>]
//   (T3_HARNESS: the harness copy, T3_BLOOD: the binary)
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const harness = process.env.T3_HARNESS ?? path.join(os.homedir(), "t3code/scripts/.blood-harness");
const { exchange, Rpc } = await import(`${harness}/lib/rpc.ts`);
const { createProject } = await import(`${harness}/lib/client.ts`);
const { start: startServer, target, freePort, CLAUDE_MODEL } = await import(`${harness}/lib/server.ts`);

const [fakeApi, provider, first, second] = process.argv.slice(2);
const agentScript = path.join(os.homedir(), "t3code/apps/server/scripts/dev-replay-agent.ts");
// The instance a dev server seeds, so either server has the Replay provider.
const devReplay = { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [agentScript] } };
const settings = { workflowsEnabled: true, providerInstances: { devReplay }, textGenerationModelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL } };
const agents = provider === "claude"
  ? { instanceId: "claudeAgent", left: CLAUDE_MODEL, right: CLAUDE_MODEL, briefs: ["SAY_ALPHA left", "SAY_ALPHA right"] }
  : { instanceId: "devReplay", left: "todo-list", right: "command-output", briefs: ["Say what you see.", "Say what you see."] };

const apiPort = await freePort();
const api = spawn(process.execPath, [fakeApi, `${apiPort}`, "/dev/null"], { stdio: "ignore" });
let server;
const start = async (name) => {
  server = await startServer(target(name), apiPort, { root: server?.root, settings, env: { T3_DEV_REPLAY_AGENT: agentScript } });
  return Rpc.connect(server.origin, await exchange(server.origin, server.credential));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const query = (sql) => {
  try {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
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
  let rpc = await start(first);
  const projectId = await createProject(rpc, server.project);
  const source = `const { agent, webhook, WebhookRequest, workflow } = T3;
const ask = (name, model, brief) => agent(name, { project: ${JSON.stringify(projectId)}, brief, model: { instanceId: "${agents.instanceId}", model } });
export default workflow("agents", { version: 1, payload: WebhookRequest, triggers: [webhook("go")], resumeAfter: [] }, () =>
  Effect.gen(function* () {
    const [left, right] = yield* Effect.all([ask("left", "${agents.left}", "${agents.briefs[0]}"), ask("right", "${agents.right}", "${agents.briefs[1]}")], { concurrency: "unbounded" });
    const answer = yield* T3.ask("go", { title: "Ship?", choices: ["yes", "no"] });
    return { left: left.value, right: right.value, answer: Option.getOrNull(answer)?.choice };
  }),
);
`;
  const saved = await rpc.call("workflows.saveDefinition", { name: "agents.ts", source });
  console.log("saved", JSON.stringify(saved));
  const hook = await until("hook", () => query("SELECT hook_id, token FROM workflow_hooks")[0]);
  const answer = await fetch(`${server.origin}/api/hooks/${hook.hook_id}/${hook.token}`, { method: "POST", body: "go" });
  console.log("hook", answer.status);
  const open = await until("the question", () => query("SELECT run_id FROM workflow_waits WHERE name = 'go' AND signalled_at IS NULL")[0], 90_000);
  // Let the pass park before the server goes away; stopping inside it would rerun the question.
  await until("the run to wait", () => query("SELECT 1 FROM workflow_runs WHERE status = 'waiting'")[0]);
  await sleep(2_000);
  console.log("asked after agents", JSON.stringify(query("SELECT name, status, attempts FROM workflow_steps WHERE kind = 'agent' ORDER BY name")));
  if (second) {
    await server.stop();
    rpc = await start(second);
    console.log("switched servers");
  }
  await rpc.call("workflows.answer", { runId: open.run_id, name: "go", choice: "yes" });
  const run = await until("run ended", () => query("SELECT status, detail, result_json FROM workflow_runs WHERE status IN ('completed', 'paused', 'stopped')")[0], 90_000);
  console.log("run", run.status, run.detail ?? "");
  console.log("result", run.result_json?.slice(0, 600));
  for (const step of query("SELECT name, kind, status, attempts, thread_id IS NOT NULL AS thread FROM workflow_steps ORDER BY name")) console.log("step", JSON.stringify(step));
  const threads = query("SELECT thread_id, json_extract(payload_json, '$.workflowRun.step') AS step FROM orchestration_v2_projection_threads");
  console.log("threads", threads.length, JSON.stringify(threads.map((t) => t.step).sort()));
  const runs = query("SELECT status, count(*) AS n FROM orchestration_v2_projection_runs GROUP BY status");
  console.log("agent turns", JSON.stringify(runs));
  ok = run.status === "completed" && threads.length === 2 && runs.length === 1 && runs[0].n === 2 && query("SELECT 1 FROM workflow_steps WHERE attempts > 1").length === 0;
} catch (error) {
  console.log(String(error));
  console.log(query("SELECT name, status, detail FROM workflow_steps"));
  console.log(server.output().slice(-3000));
} finally {
  await server?.stop();
  api.kill();
}
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
