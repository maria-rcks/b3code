// Claude through a running server: the real CLI over pkg/provider_claude/live/fake_api.mjs, driven by
// the client's own commands and judged by the rows the server stored.
//   T3_BLOOD=<binary> FAKE_API=<fake_api.mjs> node runs/claude.ts <server> [name...]
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import type { Rpc } from "../lib/rpc.ts";
import { freePort, removeRoot, type Server, start, target } from "../lib/server.ts";

const [name = "blood", ...only] = process.argv.slice(2);
const fakeApi = process.env.FAKE_API!;
const apiLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claude-run-")), "api.log");
const apiPort = await freePort();
const api = spawn(process.execPath, [fakeApi, `${apiPort}`, apiLog], { stdio: "ignore" });
await sleep(500);
const asked = () => fs.readFileSync(apiLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

const sonnet = { instanceId: "claudeAgent", model: "claude-sonnet-4-6" };
const haiku = { instanceId: "claudeAgent", model: "claude-haiku-4-5" };
// `BLOOD_THREADS` sizes the Blood task pool, which every live session takes a thread of.
const extra: Record<string, string> = process.env.BLOOD_THREADS ? { BLOOD_THREADS: process.env.BLOOD_THREADS } : {};

let server: Server = await start(target(name), apiPort, { env: extra });
let rpc: Rpc;
const connect = async () => {
  rpc = (await session(server)).rpc;
  await reportActivity(rpc, server.project);
};
await connect();
const projectId = await createProject(rpc!, server.project);

const rows = (table: string, threadId: string): any[] => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return (db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
  } finally {
    db.close();
  }
};
const items = (threadId: string, type: string) => rows("turn_items", threadId).filter((i) => i.type === type).sort((a, b) => a.ordinal - b.ordinal);
const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
const thread = async (runtimeMode = "full-access", modelSelection = sonnet) => {
  const threadId = randomUUID();
  await command("thread.create", {
    threadId,
    projectId,
    title: "claude",
    modelSelection,
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
};
const send = async (threadId: string, text: string, extra: object = {}) => {
  const messageId = randomUUID();
  await command("message.dispatch", {
    threadId,
    messageId,
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
    ...extra,
  });
  return messageId;
};
const until = async <A>(what: string, read: () => A | undefined | false | null, ms = 60_000): Promise<A> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(50);
  }
};
const ended = (threadId: string, messageId: string, status = "completed") =>
  until(`the run ends ${status}`, () => {
    const run = rows("runs", threadId).find((r) => r.userMessageId === messageId);
    if (run && TERMINAL_RUN.has(run.status) && run.status !== status) throw new Error(`the run ended ${run.status}, not ${status}`);
    return run?.status === status ? run : undefined;
  });
const turn = async (threadId: string, text: string, extra: object = {}) => ended(threadId, await send(threadId, text, extra));
const said = (threadId: string, needle: string) =>
  until(`the reply says ${needle}`, () => items(threadId, "assistant_message").some((i) => i.text.includes(needle)));
const pending = (threadId: string) => until("a request", () => rows("runtime_requests", threadId).find((r) => r.status === "pending"));
const expect = (what: string, ok: unknown) => {
  if (!ok) throw new Error(what);
};
/** The run the agent starts by itself to report background work. */
const woken = async (threadId: string, before: number) => {
  const run = await until("a wake run", () => rows("runs", threadId).filter((r) => TERMINAL_RUN.has(r.status)).length > before && rows("runs", threadId).sort((a, b) => b.ordinal - a.ordinal)[0]);
  const message = rows("messages", threadId).find((m) => m.id === run.userMessageId);
  expect(`the wake's message is the agent's: ${JSON.stringify(message)?.slice(0, 200)}`, message?.createdBy === "agent" && message?.creationSource === "provider");
  expect(`the wake run completed: ${run.status}`, run.status === "completed");
  return message.notification?.summary ?? message.text;
};

// One thread carries the conversation from the first scenario to the fork.
let main = "";
const scenarios: Record<string, () => Promise<string>> = {
  async approval() {
    main = await thread("approval-required");
    await turn(main, "SAY_ALPHA please");
    await said(main, "Alpha beta gamma.");
    const messageId = await send(main, "RUN_TOOL please");
    const request = await pending(main);
    await command("runtime-request.respond", { threadId: main, requestId: request.id, decision: "accept" });
    await ended(main, messageId);
    expect("the command ran", items(main, "command_execution").some((i) => i.output?.includes("approved-run")));
    return `asked for ${request.kind}, ran after accept`;
  },
  async interrupt() {
    const messageId = await send(main, "SLOW stream");
    // The server stores a reply block by block, and this one is a single paragraph.
    const run = await until("the run is running", () => rows("runs", main).find((r) => r.userMessageId === messageId && r.status === "running"));
    await until("the model is streaming", () => asked().some((a) => a.words.includes("SLOW")));
    await sleep(1000);
    const at = Date.now();
    await command("run.interrupt", { threadId: main, runId: run.id });
    await ended(main, messageId, "interrupted");
    return `stopped in ${Date.now() - at} ms`;
  },
  async resume() {
    await turn(main, "RESUMED: what did I say first?");
    await said(main, "I remember SAY_ALPHA.");
    await server.stop();
    // `stop` gives the server 10 s and then kills it without waiting for the exit.
    await sleep(1500);
    server = await start(target(name), apiPort, { root: server.root, env: extra });
    await connect();
    await turn(main, "RESUMED again, after the server restarted");
    expect("the history came back", asked().at(-1)!.sawAlpha);
    return "after an interrupt and after a server restart";
  },
  async fork() {
    const target_ = randomUUID();
    await command("thread.fork", { sourceThreadId: main, targetThreadId: target_, sourcePoint: { type: "latest_stable" }, createdBy: "user", creationSource: "web" });
    await turn(target_, "RESUMED_TWO: recall");
    if (process.env.DEBUG_RUN) {
      const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
      for (const table of ["context_transfers", "provider_threads"]) for (const r of db.prepare(`select payload_json p from orchestration_v2_projection_${table}`).all() as any[]) console.log(table, r.p.slice(0, table === "context_transfers" ? 3000 : 2400));
      db.close();
      const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
      for (const file of walk(path.join(server.home, ".claude/projects"))) console.log(file, fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).type).join(","));
      console.log(server.output().split("\n").filter((l) => /fork|claude/i.test(l)).join("\n"));
    }
    await said(target_, "I remember SAY_ALPHA.");
    const native = (id: string) => rows("provider_threads", id).map((t) => t.nativeThreadRef?.nativeId);
    expect("a new native session", !native(target_).some((id) => native(main).includes(id)));
    return "the fork remembers, under its own session";
  },
  async image() {
    const t = await thread();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const messageId = randomUUID();
    const stored: any = await rpc.call("assets.persistChatAttachments", {
      threadId: t,
      messageId,
      attachments: [{ type: "image", name: "dot.png", mimeType: "image/png", sizeBytes: Buffer.from(png, "base64").length, dataUrl: `data:image/png;base64,${png}` }],
    });
    await command("message.dispatch", { threadId: t, messageId, text: "describe the image", attachments: stored.attachments, createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
    await ended(t, messageId);
    expect("the model got the image", asked().some((a) => a.image));
    return "the image reached the model";
  },
  async question() {
    const t = await thread();
    const messageId = await send(t, "ASK_ME");
    const request = await pending(t);
    await command("runtime-request.respond", { threadId: t, requestId: request.id, answers: { "Which color?": "Blue" } });
    await ended(t, messageId);
    expect("the answer reached Claude", items(t, "dynamic_tool").some((i) => JSON.stringify(i).includes("Blue")));
    return `${request.kind}, answered Blue`;
  },
  async plan() {
    const t = await thread();
    await command("thread.interaction-mode.set", { threadId: t, interactionMode: "plan" });
    await turn(t, "MAKE_PLAN");
    const plan = items(t, "proposed_plan")[0];
    expect("a proposed plan", plan?.markdown.includes("Do the thing."));
    return "proposed plan stored";
  },
  async change() {
    const t = await thread("approval-required");
    await turn(t, "say hello");
    expect("sonnet", asked().at(-1)!.model === sonnet.model);
    await command("thread.model-selection.set", { threadId: t, modelSelection: haiku });
    await turn(t, "say again");
    expect(`haiku, got ${asked().at(-1)!.model}`, asked().at(-1)!.model === haiku.model);
    await command("thread.runtime-mode.set", { threadId: t, runtimeMode: "full-access" });
    await turn(t, "RUN_TOOL now");
    expect("no request in full access", rows("runtime_requests", t).length === 0);
    expect("the command ran", items(t, "command_execution").some((i) => i.output?.includes("approved-run")));
    return "model sonnet to haiku, then approval-required to full-access";
  },
  async subagent() {
    const t = await thread();
    await turn(t, "SPAWN_AGENT");
    const item = items(t, "subagent")[0];
    expect("a finished sub-agent", item?.status === "completed" && item.result?.includes("counted three words"));
    const child = rows("turn_items", item.childThreadId);
    expect("its thread holds the prompt", child.some((i) => i.type === "user_message"));
    return `child thread with ${child.length} items`;
  },
  async workflow() {
    const t = await thread();
    await turn(t, "RUN_WORKFLOW");
    const summary = await woken(t, 1);
    const flow = rows("subagents", t).find((s) => s.workflow);
    const agents = flow?.workflow.agents ?? [];
    expect(`a finished workflow with two agents: ${flow?.status} ${agents.map((a: any) => a.state)}`, flow?.status === "completed" && agents.length === 2 && agents.every((a: any) => a.state === "completed"));
    return `${agents.length} agents; woke with "${summary}"`;
  },
  // Every live session holds a task of its own; the next thread must still get one.
  async many() {
    const threads: string[] = [];
    for (let i = 0; i < 24; i++) {
      const t = await thread();
      threads.push(t);
      try {
        await turn(t, "say hello");
      } catch (error) {
        if (process.env.DEBUG_RUN) {
          const { execSync } = await import("node:child_process");
          console.log(execSync(`grep Threads /proc/${server.pid}/status; for t in /proc/${server.pid}/task/*; do echo "$(cat $t/wchan) $(cat $t/comm)"; done | sort | uniq -c; ps --ppid ${server.pid} -o pid=,args= | wc -l; ss -tnp 2>/dev/null | grep -c "pid=${server.pid},"`).toString());
        }
        throw new Error(`thread ${i + 1} with ${i} sessions open: ${error}`);
      }
    }
    return `${threads.length} threads with a live session each`;
  },
  async background() {
    const t = await thread();
    await turn(t, "RUN_BACKGROUND");
    return `woke with "${await woken(t, 1)}"`;
  },
};

let bad = 0;
for (const [title, body] of Object.entries(scenarios)) {
  if (only.length > 0 && !only.includes(title)) continue;
  const at = Date.now();
  try {
    if (!main && ["interrupt", "resume", "fork"].includes(title)) await scenarios.approval!();
    console.log(`ok   ${title} (${await body()}) ${Date.now() - at} ms`);
  } catch (error) {
    bad++;
    console.log(`FAIL ${title}: ${error}`);
    console.log(server.output().split("\n").slice(6).filter((l) => !l.includes("OTEL_SDK")).slice(-25).join("\n"));
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    for (const r of db.prepare("select payload_json p from orchestration_v2_projection_runs order by thread_id, ordinal").all() as any[]) {
      const run = JSON.parse(r.p);
      const list = items(run.threadId, "assistant_message").concat(items(run.threadId, "error")).filter((i) => i.runId === run.id).map((i) => i.text?.slice(0, 80) ?? JSON.stringify(i.failure).slice(0, 200));
      console.log("  run", run.threadId.slice(-4), run.ordinal, run.status, JSON.stringify(list));
    }
    db.close();
    console.log("  api", asked().slice(-4).map((a) => `${a.messages}:${a.sawAlpha}:${a.words.slice(-30)}`).join(" | "));
  }
}
await server.stop();
api.kill();
removeRoot(server);
console.log(`${bad} failed`);
process.exit(bad === 0 ? 0 : 1);
