// T3's own automation tools called by a real Claude CLI in a turn (fake API), with the credential the
// server gives its session: open a page in the server's browser, act on it, look at it, publish a
// page, ask for devices. Prints the results the timeline stored on each server.
//   node runs/tools.ts [ts-src] [blood]     T3CODE_PREVIEW_BROWSER picks Blood's Chrome
import * as fs from "node:fs";
import { fakeMachine } from "../parity/device/fixtures.ts";
import * as http from "node:http";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const names = process.argv.length > 2 ? process.argv.slice(2) : ["ts-src", "blood"];
const site = http.createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>One</title><h1>Hello</h1><button onclick=\"this.textContent='Done'\">Greet</button>");
}).listen(5178, "127.0.0.1");
const page = "http://127.0.0.1:5178/";
/** A string stands for an input only the run knows. */
const deviceSteps: Array<[string, object | string]> = [
  ["device_list", {}],
  ["device_open", { deviceId: "Pixel_9", platform: "android" }],
  ["device_screenshot", {}],
  ["device_close", {}],
];
const browserSteps: Array<[string, object | string]> = [
  ["preview_status", {}],
  ["preview_open", { url: page }],
  ["preview_act", { action: "click", selector: "button" }],
  ["preview_evaluate", { expression: "document.querySelector('button').textContent" }],
  ["preview_snapshot", {}],
  ["preview_wait_for", { text: "never", timeoutMs: 300 }],
  ["t3_preview_list", {}],
  ["html_render", { html: "<!doctype html><h1>Chart</h1>", title: "Chart", height: 120 }],
  ["html_render", { title: "Chart", height: 120 }],
  ["device_list", {}],
  ["preview_navigate", { url: page + "two" }],
  ["preview_resize", { mode: "freeform", width: 800, height: 600 }],
  ["preview_set_appearance", { colorScheme: "dark" }],
  ["preview_evaluate", { expression: "setTimeout(() => confirm('go?'), 0), 1" }],
  ["preview_dialog", { accept: true }],
  ["preview_recording_start", {}],
  ["preview_recording_stop", {}],
  ["preview_wait_for", { text: "Hello" }],
  ["html_preview", { html: "<!doctype html><h1>Look</h1>" }],
  ["t3_preview_close", "the open tab"],
  ["t3_worktree_status", {}],
  ["t3_thread_launch", { title: "From a turn", message: "Say hello.", clientRequestId: "from-a-turn" }],
  ["t3_workflow_stop", {}],
  ["t3_environment_links", {}],
  ["t3_worktree_handoff", { branch: "moved", baseRef: "main" }],
];

const steps = process.env.DEVICE ? deviceSteps : browserSteps;

/** What differs from run to run, and what only one browser says. */
const settle = (text: string) => text
  .replace(/(\/tmp\/|-tmp-)t3h-(device-)?[A-Za-z0-9]+/g, "<root>")
  .replace(/t3-[0-9a-f]{24}/g, "t3-<session>")
  .replace(/blob-\d+-\w+/g, "blob")
  .replace(/[0-9a-f]{64}/g, "<hash>")
  .replace(/sizeBytes(\\?"):\d+/g, "sizeBytes$1:<size>")
  .replace(/(data\\*":\\*")[A-Za-z0-9+/=]{100,}/g, "$1<image>")
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
  .replace(/tab_[\w-]+(<uuid>)?/g, "<tab>")
  .replace(/ref=t3-[\w-]*-e(\d+)/g, "ref=e$1")
  .replace(/"revision":\d+|\\"revision\\":\d+/g, "<revision>");

const observe = async (name: string) => {
  const seen: Record<string, string> = {};
  let tab = "";
  const api = await startFakeApi();
  const browser = process.env.T3CODE_PREVIEW_BROWSER;
  // DEVICE=1: the device tools alone, over the stand-in tools of the device parity group.
  const machine = process.env.DEVICE ? await fakeMachine() : undefined;
  if (machine) fs.mkdirSync(path.join(machine.root, "home"), { recursive: true });
  const claude = process.env.PATH!.split(":").find((d) => fs.existsSync(path.join(d, "claude")));
  const server = await start(target(name), api.port, machine
    ? { root: machine.root, env: { ...machine.env, PATH: `${machine.env.PATH}:${claude}` } }
    : { env: browser ? { T3CODE_PREVIEW_BROWSER: browser } : {} });
  try {
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    if (machine) {
      await rpc.call("device.configure", { onboardingCompleted: true });
      await rpc.call("device.configure", { enabled: true });
      await rpc.call("server.updateSettings", { patch: { enableAgentDeviceAccess: true } });
      await sleep(1500);
    }
    const projectId = await createProject(rpc, server.project);
    const rows = (sql: string, ...args: string[]) => {
      const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
      try {
        return db.prepare(sql).all(...args).map((r: any) => JSON.parse(r.p));
      } finally {
        db.close();
      }
    };
    const threadId = randomUUID();
    await rpc.call("orchestration.dispatchCommand", { type: "thread.create", commandId: randomUUID(), threadId, projectId, title: "tools", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
    for (const [i, [tool, input]] of steps.entries()) {
      const args = Buffer.from(JSON.stringify(typeof input === "string" ? { tabId: tab } : input)).toString("base64url");
      await dispatch(rpc, threadId, randomUUID(), `[[tool:mcp__t3-code__${tool}:${args}]]`);
      for (let n = 0; n < 400; n++) {
        const runs = rows("SELECT payload_json p FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", threadId);
        if (runs.length === i + 1 && TERMINAL_RUN.has(runs.at(-1).status)) break;
        await sleep(100);
      }
      // What the model was told, from the request that followed.
      const last = (await api.log()).filter((e: any) => e.toolResult).at(-1);
      const items = rows("SELECT payload_json p FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'dynamic_tool' ORDER BY ordinal", threadId);
      const item = items.at(-1);
      tab = /tab_[\w-]+(?:[0-9a-f-]{36})?/.exec(JSON.stringify(item?.output ?? ""))?.[0] ?? tab;
      seen[`${i + 1} ${tool}`] = settle(JSON.stringify({ n: items.length, status: item?.status, output: item?.output ?? null, told: last?.toolResult === true ? undefined : last?.toolResult }));
    }
    // What the handoff left on the thread.
    await sleep(3000);
    const moved = rows("SELECT payload_json p FROM orchestration_v2_projection_threads WHERE thread_id = ?", threadId)[0];
    seen["thread after the handoff"] = JSON.stringify({ branch: moved?.branch, worktree: Boolean(moved?.worktreePath) });
    rpc.close();
  } catch (error) {
    seen.failed = String(error);
    console.log(`${name} FAILED ${error}\n${server.output().slice(-3000)}`);
  } finally {
    await server.stop();
    api.stop();
    if (machine) {
      machine.stop();
      fs.rmSync(machine.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } else removeRoot(server);
  }
  return seen;
};

const results = [];
for (const name of names) results.push(await observe(name));
let differ = 0;
for (const key of Object.keys(results[0]!)) {
  const [a, b] = results.map((r) => r[key]);
  if (results.length === 1 || a === b) console.log(`same    ${key}: ${a?.slice(0, 420)}`);
  else if (++differ) console.log(`DIFFER  ${key}\n  ${names[0]}  ${a?.slice(0, 4000)}\n  ${names[1]}  ${b?.slice(0, 4000)}`);
}
console.log(`tools in a turn: ${differ} different`);
site.close();
process.exit(differ === 0 ? 0 : 1);
