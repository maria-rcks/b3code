// A live MCP app: Claude calls a tool with a ui:// page (fake API, fake MCP server), then the app asks
// its own server for tools, a call and its page through the running session; and a card signs an MCP
// server in through the agent. Prints what differs between the servers.
//   FAKE_MCP=<pkg/provider_claude/live/fake_mcp.mjs> node runs/apps.ts [ts-src] [blood]
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const fake = process.env.FAKE_MCP!;
const names = process.argv.length > 2 ? process.argv.slice(2) : ["ts-src", "blood"];
const PORT = 5177;

const observe = async (name: string) => {
  const seen: Record<string, unknown> = {};
  const api = await startFakeApi();
  const login = spawn(process.execPath, [fake, "http", String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => login.stdout.once("data", resolve));
  const settings = {
    mcpServers: {
      probe: { enabled: true, transport: { type: "stdio", command: process.execPath, args: [fake, "stdio"], env: [] } },
      issues: { enabled: true, transport: { type: "http", url: `http://127.0.0.1:${PORT}/mcp`, headers: [] } },
    },
  };
  const server = await start(target(name), api.port, { settings });
  try {
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    const projectId = await createProject(rpc, server.project);
    const file = path.join(server.baseDir, "userdata/statev2.sqlite");
    const rows = (sql: string, ...args: string[]) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return db.prepare(sql).all(...args).map((r: any) => JSON.parse(r.p));
      } finally {
        db.close();
      }
    };
    const threadId = randomUUID();
    await rpc.call("orchestration.dispatchCommand", { type: "thread.create", commandId: randomUUID(), threadId, projectId, title: "apps", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
    const input = Buffer.from(JSON.stringify({ city: "Oslo" })).toString("base64url");
    await dispatch(rpc, threadId, randomUUID(), `[[tool:mcp__probe__show_weather:${input}]]`);
    let run: any;
    for (let i = 0; i < 300; i++) {
      run = rows("SELECT payload_json p FROM orchestration_v2_projection_runs WHERE thread_id = ?", threadId).at(-1);
      if (run && TERMINAL_RUN.has(run.status)) break;
      await sleep(100);
    }
    seen.run = run?.status;
    const items = rows("SELECT payload_json p FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal", threadId);
    const item = items.find((i) => i.type === "dynamic_tool" && /show_weather/.test(i.toolName ?? ""));
    const app = item?.output?.t3McpApp;
    seen.app = app && { ...app, attachmentId: "<id>" };
    seen.toolName = item?.toolName;
    seen.page = app && fs.readFileSync(path.join(server.baseDir, `userdata/attachments/${app.attachmentId}.html`), "utf8");
    const ask = async (method: string, payload: object) => {
      const exit: any = await rpc.request(method, payload).done;
      return JSON.parse(JSON.stringify(exit, (key, value) => (key === "cause" && !Array.isArray(value) ? "<cause>" : key === "signedInAt" && value ? "<time>" : value === threadId ? "<thread>" : value)));
    };
    const at = { threadId, itemId: item?.id ?? "none" };
    for (const tool of ["show_weather", "refresh_weather", "nope"]) seen[`toolInfo ${tool}`] = await ask("mcpApps.toolInfo", { ...at, name: tool });
    seen["callTool"] = await ask("mcpApps.callTool", { ...at, name: "refresh_weather", arguments: { a: 1 } });
    seen["callTool with input"] = await ask("mcpApps.callTool", { ...at, name: "show_weather", arguments: { city: "Rome" } });
    seen["callTool unknown"] = await ask("mcpApps.callTool", { ...at, name: "nope", arguments: {} });
    seen["readResource"] = await ask("mcpApps.readResource", { ...at, uri: "ui://probe/weather.html" });
    seen["note"] = await ask("mcpApps.updateModelContext", { ...at, conversationThreadId: threadId, content: [{ type: "text", text: "Looking at Oslo" }] });
    const card = { threadId, providerThreadId: run?.providerThreadId ?? "none", server: "issues" };
    const started: any = await ask("provider.mcpSignIn.start", card);
    const page = started?.value?.authorizationUrl;
    const url = page ? new URL(page) : undefined;
    seen["sign-in page"] = url ? [url.origin, url.pathname, [...url.searchParams.keys()].sort()] : started;
    if (url) {
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", "c");
      if (url.searchParams.get("state")) back.searchParams.set("state", url.searchParams.get("state")!);
      seen["signed in"] = await ask("provider.mcpSignIn.complete", { ...card, callbackUrl: back.href });
    }
    seen["sign-in to no server"] = await ask("provider.mcpSignIn.start", { ...card, server: "nope" });
    rpc.close();
  } catch (error) {
    seen.failed = String(error);
    console.log(`${name} FAILED ${error}\n${server.output().slice(-3000)}`);
  } finally {
    await server.stop();
    api.stop();
    login.kill();
    removeRoot(server);
  }
  return seen;
};

const [reference, candidate] = [await observe(names[0]!), await observe(names[1]!)];
let differ = 0;
for (const key of new Set([...Object.keys(reference), ...Object.keys(candidate)])) {
  const [a, b] = [JSON.stringify(reference[key]), JSON.stringify(candidate[key])];
  if (a !== b) differ++;
  console.log(a === b ? `same    ${key}: ${a?.slice(0, 260)}` : `DIFFER  ${key}\n  ${names[0]}  ${a?.slice(0, 700)}\n  ${names[1]}  ${b?.slice(0, 700)}`);
}
console.log(`live apps: ${differ} different`);
process.exit(differ === 0 ? 0 : 1);
