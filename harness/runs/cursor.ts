// Whole turns of the Cursor provider through a running server, with the real @cursor/sdk and the fake
// backend of cursor/fake.mjs: title generation, a streamed reply, a shell tool, an approval-required
// thread, the user's MCP server, Stop, a restart that resumes the agent, a background command that
// wakes it, a killed worker and its memory scope. Prints what was stored, so two servers compare.
//   node runs/cursor.ts <server> [out.json]
// Run it without a network (`harness/cursor/run.sh`), so nothing can reach Cursor. SDK_DIR names a
// folder whose node_modules holds the SDK the Blood server is to use instead of installing one.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { descendants } from "../lib/proc.ts";
import { freePort, removeRoot, start, target } from "../lib/server.ts";

const [name = "blood", out = ""] = process.argv.slice(2);
const fakePort = await freePort();
const fake = spawn(process.execPath, [path.join(import.meta.dirname, "../cursor/fake.mjs"), `${fakePort}`], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve) => fake.stdout!.once("data", resolve));
const backend = `http://127.0.0.1:${fakePort}`;
const modelSelection = { instanceId: "cursor", model: "composer-2.5" };
const settings = {
  providerInstances: { cursor: { driver: "cursor", enabled: true, environment: [{ name: "CURSOR_API_KEY", value: "fake-key", sensitive: false }], config: {} } },
  textGenerationModelSelection: modelSelection,
  mcpServers: {
    harness: { enabled: true, transport: { type: "stdio", command: process.execPath, args: [path.join(import.meta.dirname, "../cursor/mcp.mjs")], env: [{ name: "HARNESS_WORD", value: "set", sensitive: false }] } },
  },
};
const env: Record<string, string> = { CURSOR_BACKEND_URL: backend, CURSOR_API_ENDPOINT: backend, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "" };
for (const key of ["npm_config_cache", "npm_config_offline"]) if (process.env[key]) env[key] = process.env[key]!;
if (process.env.SDK_DIR && name === "blood") env.T3CODE_CURSOR_SDK_DIR = process.env.SDK_DIR;
// ONLY=no-node: a PATH with git and a shell but no Node, which only the Blood server survives.
if (process.env.ONLY === "no-node") env.PATH = "/usr/bin:/bin";

let server = await start(target(name), fakePort, { settings, env });
let { rpc } = await session(server);
await reportActivity(rpc, server.project);
const projectId = await createProject(rpc, server.project);
let failed = 0;
/** The last thread made, shown when a step fails. */
let latest = "";
const stored: Record<string, unknown> = {};

const rows = (table: string, threadId: string): any[] => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return (db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
  } finally {
    db.close();
  }
};
const items = (threadId: string) => rows("turn_items", threadId).sort((a, b) => a.ordinal - b.ordinal);
const replies = (threadId: string) => items(threadId).filter((i) => i.type === "assistant_message").map((i) => i.text);
/** What a user sees of a thread, without ids and times. */
const shown = (threadId: string) =>
  items(threadId)
    .filter((i) => i.type !== "user_message")
    .map((i) => [i.type, i.status, i.text ?? i.input ?? i.failure?.message ?? i.title ?? "", i.output ?? ""].map((v) => (typeof v === "string" ? v : JSON.stringify(v)).replaceAll(server.project, "<project>").slice(0, 160)).join(" | "));
const runs = (threadId: string) => rows("runs", threadId).sort((a, b) => a.ordinal - b.ordinal);
const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
const thread = async (runtimeMode = "full-access", title = "cursor") => {
  const threadId = (latest = randomUUID());
  await command("thread.create", { threadId, projectId, title, modelSelection, runtimeMode, interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
  return threadId;
};
const send = async (threadId: string, text: string, extra: object = {}) => {
  const messageId = randomUUID();
  await command("message.dispatch", { threadId, messageId, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, ...extra });
  return messageId;
};
const until = async <A>(what: string, read: () => A | undefined | false | Promise<A | undefined | false>, ms = 60_000): Promise<A> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(25);
  }
};
const ended = (threadId: string, messageId: string) =>
  until("the run ends", () => {
    const run = runs(threadId).find((r) => r.userMessageId === messageId);
    return run && TERMINAL_RUN.has(run.status) ? run : undefined;
  }).catch((error) => {
    throw new Error(`${error.message}: run ${runs(threadId).at(-1)?.status}, ${JSON.stringify(shown(threadId))}`);
  });
const expect = (what: string, got: unknown, wanted: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
};
const step = async (label: string, run: () => Promise<string>) => {
  if (process.env.ONLY && !["status", ...process.env.ONLY.split(",")].includes(label)) return;
  try {
    console.log(`ok   ${label}: ${await run()}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${label}: ${error}`);
    if (latest) console.log(`     runs ${runs(latest).map((r) => r.status)} ${JSON.stringify(shown(latest))}`);
  }
};
/** The SDK worker under the running server. */
const workerPid = () =>
  descendants(server.pid).find((pid) => {
    try {
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return argv.some((a) => a === "__cursor-sdk-worker" || /\/worker-\w+\.mjs$/.test(a)) && /node|^t3/.test(path.basename(argv[0]!));
    } catch {
      return false;
    }
  });

if (process.env.ONLY === "no-node" || process.env.ONLY === "no-package") {
  // The machine cannot run the SDK: the status says why, and so does a turn.
  const wanted = process.env.ONLY === "no-node" ? /needs Node\.js 22\.13 or newer/ : /Could not install @cursor\/sdk 1\.5\.5 from npm: /;
  if (process.env.ONLY === "no-node")
    await step("no-node", async () => {
      const found: any = await until("the provider reports it", async () => {
        const p = (await rpc.call("server.getConfig", {})).providers.find((p: any) => p.instanceId === "cursor");
        return p && wanted.test(p.message ?? "") ? p : undefined;
      }, 30_000);
      expect("status", [found.status, found.installed], ["error", false]);
      return found.message;
    });
  await step(process.env.ONLY, async () => {
    const t = await thread();
    const m = await send(t, "hello");
    expect("run", (await ended(t, m)).status, "failed");
    const said = shown(t).join(" / ");
    if (!wanted.test(said)) throw new Error(said);
    return said;
  });
  await server.stop();
  fake.kill("SIGKILL");
  removeRoot(server);
  process.exit(failed ? 1 : 0);
}
await step("status", async () => {
  let last: any;
  const found: any = await until("the provider is ready", async () => {
    last = (await rpc.call("server.getConfig", {})).providers.find((p: any) => p.instanceId === "cursor");
    return last?.status === "ready" ? last : undefined;
  }, 30_000).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify({ status: last?.status, message: last?.message })}\n--- server\n${server.output().slice(-4000)}`);
  });
  stored.status = { status: found.status, auth: found.auth, models: found.models.map((m: any) => m.slug), installed: found.installed };
  return `ready, ${found.auth.label}, models ${(stored.status as any).models}`;
});

let first = "";
await step("title", async () => {
  first = await thread("full-access", "New thread");
  const m = await send(first, "hello", { titleSeed: "hello" });
  expect("run", (await ended(first, m)).status, "completed");
  const title = await until("a generated title", () => {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("select payload_json p from orchestration_v2_projection_threads where thread_id = ?").get(first) as any;
      const title = JSON.parse(row.p).title;
      return title === "Named by the fake" ? title : undefined;
    } finally {
      db.close();
    }
  });
  expect("replies", replies(first), ["reply 1"]);
  stored.first = shown(first);
  return `"${title}"`;
});
await step("stream", async () => {
  const t = await thread();
  const m = await send(t, "STREAM please");
  const partial: string = await until("a partial reply", () => replies(t).find((r) => r.includes("first") && !r.includes("third")));
  expect("run", (await ended(t, m)).status, "completed");
  expect("replies", replies(t), ["reply 1: first paragraph\n\nsecond paragraph\n\nthird"]);
  stored.stream = shown(t);
  return `${JSON.stringify(partial)} was stored before the reply was whole`;
});
await step("tool", async () => {
  const t = await thread();
  const m = await send(t, "SHELL[echo cursor-tool > made.txt && cat made.txt]");
  expect("run", (await ended(t, m)).status, "completed");
  expect("file", fs.readFileSync(path.join(server.project, "made.txt"), "utf8"), "cursor-tool\n");
  stored.tool = shown(t);
  return JSON.stringify(replies(t));
});
await step("approval", async () => {
  const t = await thread("approval-required");
  const m = await send(t, "SHELL[echo gated > gated.txt]");
  const run = await ended(t, m);
  // The SDK asks the user nothing: Cursor's own review and sandbox decide.
  expect("requests", rows("runtime_requests", t).length, 0);
  stored.approval = { run: run.status, wrote: fs.existsSync(path.join(server.project, "gated.txt")), items: shown(t) };
  return `${run.status}, no request raised, ${JSON.stringify(replies(t))}, file written: ${(stored.approval as any).wrote}`;
});
await step("mcp", async () => {
  const t = await thread();
  const m = await send(t, "MCP[harness:echo]");
  expect("run", (await ended(t, m)).status, "completed");
  expect("replies", replies(t), ["mcp: from the user's server (set)"]);
  stored.mcp = shown(t);
  return "the user's stdio server answered";
});
await step("stop", async () => {
  const t = await thread();
  const m = await send(t, "HANG here");
  await until("the reply starts", () => replies(t).some((r) => r.includes("working")));
  await command("run.interrupt", { threadId: t, runId: runs(t)[0].id });
  expect("run", (await ended(t, m)).status, "interrupted");
  const next = await send(t, "again");
  expect("next", (await ended(t, next)).status, "completed");
  stored.stop = shown(t);
  return "interrupted, the next turn completed";
});
await step("restart", async () => {
  await server.stop();
  server = await start(target(name), fakePort, { root: server.root, settings, env });
  ({ rpc } = await session(server));
  await reportActivity(rpc, server.project);
  const m = await send(first, "after the restart");
  expect("run", (await ended(first, m)).status, "completed");
  expect("replies", replies(first), ["reply 1", "reply 2"]);
  const log: any[] = await (await fetch(`${backend}/_log`)).json();
  const mine = log.filter((r) => r.prompt.includes("after the restart"))[0];
  expect("the agent resumed with its state", [mine.turn, mine.stateBytes > 0], [2, true]);
  return "the same agent continued from its stored state";
});
await step("background", async () => {
  const t = await thread();
  const m = await send(t, "BACKGROUND[sleep 3; echo bg-done > bg.txt]");
  expect("run", (await ended(t, m)).status, "completed");
  const wake = await until("a turn the finished command started", () => runs(t)[1] && TERMINAL_RUN.has(runs(t)[1].status) && runs(t)[1], 30_000);
  expect("wake", wake.status, "completed");
  stored.background = shown(t);
  return `woke and replied ${JSON.stringify(replies(t))}`;
});
await step("scope", async () => {
  const t = await thread();
  const m = await send(t, "HANG here");
  await until("the reply starts", () => replies(t).some((r) => r.includes("working")));
  const pid = await until("the worker", () => workerPid());
  const cgroup = fs.readFileSync(`/proc/${pid}/cgroup`, "utf8").trim();
  await command("run.interrupt", { threadId: t, runId: runs(t)[0].id });
  await ended(t, m);
  if (!/t3code-cursor-sdk-\w+\.scope$/.test(cgroup)) throw new Error(`the worker is in ${cgroup}`);
  return cgroup.split("/").slice(-2).join("/");
});
await step("crash", async () => {
  const t = await thread();
  const m = await send(t, "HANG here");
  await until("the reply starts", () => replies(t).some((r) => r.includes("working")));
  process.kill(await until("the worker", () => workerPid()), "SIGKILL");
  const run = await ended(t, m);
  expect("run", run.status, "failed");
  const next = await send(t, "still there?");
  expect("next", (await ended(t, next)).status, "completed");
  stored.crash = shown(t);
  return `the run failed; the next turn started a new worker`;
});

if (failed) console.log("--- server output\n" + server.output().slice(-6000));
await server.stop();
fake.kill("SIGKILL");
if (out) fs.writeFileSync(out, JSON.stringify(stored, null, 1));
removeRoot(server);
console.log(`${name}: ${failed} failed`);
process.exit(failed ? 1 : 0);
