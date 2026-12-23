// Scheduled tasks that really start turns, through a server's own RPC and HTTP: a one-time task and
// an interval task that come due, run now, and a webhook. The model is the real `claude` CLI on
// pkg/provider_claude/live/fake_api.mjs. Run it once per server and compare the output.
//   node e2e.mjs <fake_api.mjs> <ts-src|blood>     (T3_HARNESS: the harness copy, T3_BLOOD: the binary)
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const harness = process.env.T3_HARNESS ?? path.join(os.homedir(), "t3code/scripts/.blood-harness");
const { exchange, Rpc } = await import(`${harness}/lib/rpc.ts`);
const { createProject } = await import(`${harness}/lib/client.ts`);
const { start, target, freePort, CLAUDE_MODEL } = await import(`${harness}/lib/server.ts`);

const [fakeApi, name] = process.argv.slice(2);
const apiPort = await freePort();
const api = spawn(process.execPath, [fakeApi, `${apiPort}`, "/dev/null"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(500);
const server = await start(target(name), apiPort);
const query = (sql) => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};
const until = async (what, check, ms = 90_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`never: ${what}`);
};
const task = (title) => query(`SELECT * FROM scheduled_tasks WHERE title = '${title}'`)[0];
const state = (title) => {
  const row = task(title);
  return row === undefined ? "removed" : JSON.stringify({ status: row.last_run_status, error: row.last_run_error, count: row.run_count, enabled: row.enabled, next: row.next_run_at === null ? null : "set" });
};
let ok = false;
try {
  const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
  const projectId = await createProject(rpc, server.project);
  const save = async (title, schedule) =>
    (await rpc.call("scheduledTasks.upsert", {
      title, prompt: title === "hook" ? "SAY_ALPHA {{body.word}}" : `SAY_ALPHA ${title}`, enabled: true, projectId, schedule,
      workspaceStrategy: { type: "root" }, modelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL },
      runtimeMode: "full-access", interactionMode: "default", commandId: `e2e-${title}`,
    })).task;

  await save("interval", { type: "interval", everyMs: 60_000 });
  await save("once", { type: "once", runAt: new Date(Date.now() + 5_000).toISOString() });
  const manual = await save("now", { type: "interval", everyMs: 3_600_000 });
  const hook = await save("hook", { type: "webhook", signature: null });

  const ran = (await rpc.call("scheduledTasks.runNow", { id: manual.id })).task;
  console.log("run now answered", ran.lastRunStatus, ran.runCount, ran.lastRunError);
  await until("run now succeeded", () => task("now")?.last_run_status === "succeeded");
  console.log("now", state("now"));

  const posted = await fetch(`${server.origin}${hook.webhook.path}`, { method: "POST", body: JSON.stringify({ word: "hooked" }), headers: { "content-type": "application/json" } });
  console.log("webhook", posted.status, posted.headers.get("x-t3-hook-outcome"));
  await until("webhook run succeeded", () => task("hook")?.last_run_status === "succeeded");
  console.log("hook", state("hook"));
  const { deliveries } = await rpc.call("scheduledTasks.listWebhookDeliveries", { id: hook.id });
  console.log("deliveries", JSON.stringify(deliveries.map((d) => [d.outcome, d.pendingWindow])));

  await until("one-time task done and removed", () => task("once") === undefined);
  console.log("once", state("once"));
  await until("interval came due", () => task("interval")?.last_run_status === "succeeded");
  console.log("interval", state("interval"));

  await until("all turns ended", () => query("SELECT 1 FROM orchestration_v2_projection_runs WHERE status != 'completed'").length === 0);
  const messages = query("SELECT payload_json FROM orchestration_v2_projection_messages").map((row) => JSON.parse(row.payload_json));
  console.log("messages", JSON.stringify(messages.map((m) => `${m.role}: ${m.text.replace(/[0-9a-f]{12}/g, "<frame>")}`).sort()));
  console.log("threads", JSON.stringify(query("SELECT payload_json FROM orchestration_v2_projection_threads").map((row) => JSON.parse(row.payload_json)).map((t) => [t.title, t.createdBy, t.creationSource]).sort()));
  console.log("turns", JSON.stringify(query("SELECT status, count(*) AS n FROM orchestration_v2_projection_runs GROUP BY status")));
  ok = true;
} catch (error) {
  console.log(String(error));
  for (const title of ["interval", "once", "now", "hook"]) console.log(title, state(title));
  console.log(server.output().slice(-3000));
} finally {
  await server.stop();
  api.kill();
}
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
