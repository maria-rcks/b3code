// Turn control through a running server, judged by the rows it stored: queue, steer, interrupt,
// parallel threads, approvals, a killed provider and a restart in the middle of a turn.
//   node runs/scenarios.ts <server> [name...]
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { type FakeApi, startFakeApi } from "../lib/fakeApi.ts";
import { descendants } from "../lib/proc.ts";
import type { Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../lib/server.ts";
import * as fs from "node:fs";

const [name = "blood", ...only] = process.argv.slice(2);

class World {
  server: Server;
  api: FakeApi;
  rpc: Rpc;
  projectId: string;
  constructor(server: Server, api: FakeApi, rpc: Rpc, projectId: string) {
    this.server = server;
    this.api = api;
    this.rpc = rpc;
    this.projectId = projectId;
  }
  static async open(api: FakeApi, root?: string) {
    const server = await start(target(name), api.port, root ? { root } : {});
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    return { server, rpc };
  }
  rows(table: string, threadId: string): any[] {
    const db = new DatabaseSync(path.join(this.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      return (db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ?`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
    } finally {
      db.close();
    }
  }
  command(type: string, fields: object) {
    return this.rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
  }
  async thread(runtimeMode = "full-access") {
    const threadId = randomUUID();
    await this.command("thread.create", {
      threadId,
      projectId: this.projectId,
      title: "bench",
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  }
  async send(threadId: string, text: string, dispatchMode: object = { type: "start_immediately" }) {
    const messageId = randomUUID();
    await this.command("message.dispatch", {
      threadId,
      messageId,
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode,
    });
    return messageId;
  }
  run = (threadId: string, messageId: string) => this.rows("runs", threadId).find((r) => r.userMessageId === messageId);
  reply = (threadId: string) =>
    this.rows("turn_items", threadId)
      .filter((i) => i.type === "assistant_message")
      .sort((a, b) => a.ordinal - b.ordinal);
  async until<A>(what: string, read: () => A | undefined | false, ms = 30_000): Promise<A> {
    const end = Date.now() + ms;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > end) throw new Error(`never happened: ${what}`);
      await sleep(25);
    }
  }
  ended = (threadId: string, messageId: string, ms?: number) =>
    this.until("the run ends", () => {
      const run = this.run(threadId, messageId);
      return run && TERMINAL_RUN.has(run.status) ? run : undefined;
    }, ms);
  streaming = (threadId: string, word: string) =>
    this.until(`${word} is stored`, () => this.reply(threadId).some((i) => i.text.includes(word)));
}

const expect = (what: string, got: unknown, wanted: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
};
const outline = (world: World, threadId: string) =>
  world
    .rows("turn_items", threadId)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((i) => `${i.type}:${i.status}`)
    .join(" ");

const scenarios: Record<string, (w: World) => Promise<string>> = {
  async queue(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:20:50]]");
    const b = await w.send(t, "second", { type: "queue_after_active" });
    const c = await w.send(t, "third", { type: "queue_after_active" });
    expect("second waits", w.run(t, b).status, "queued");
    const runs = [await w.ended(t, a), await w.ended(t, b), await w.ended(t, c)];
    expect("statuses", runs.map((r) => r.status), ["completed", "completed", "completed"]);
    if (!(runs[0].completedAt <= runs[1].startedAt && runs[1].completedAt <= runs[2].startedAt)) throw new Error("runs overlapped");
    return outline(w, t);
  },
  async steer(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:40:50]]");
    await w.streaming(t, "para3");
    const run = w.run(t, a);
    await w.send(t, "steered text", { type: "steer_active", targetRunId: run.id });
    expect("run", (await w.ended(t, a)).status, "completed");
    await sleep(500);
    const open = w.rows("runs", t).filter((r) => !TERMINAL_RUN.has(r.status));
    for (const r of open) await w.ended(t, r.userMessageId);
    return `${w.rows("runs", t).length} run(s); ${outline(w, t)}`;
  },
  async interrupt(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:200:50]]");
    await w.streaming(t, "para3");
    const at = Date.now();
    await w.command("run.interrupt", { threadId: t, runId: w.run(t, a).id });
    expect("run", (await w.ended(t, a)).status, "interrupted");
    const ms = Date.now() - at;
    const b = await w.send(t, "after the stop");
    expect("next run", (await w.ended(t, b)).status, "completed");
    return `stopped in ${ms} ms; ${outline(w, t)}`;
  },
  async parallel(w) {
    const threads = await Promise.all(Array.from({ length: 6 }, () => w.thread()));
    const sent = await Promise.all(threads.map((t, i) => w.send(t, `[[slow:${20 + i}:50]]`)));
    const runs = await Promise.all(threads.map((t, i) => w.ended(t, sent[i]!, 60_000)));
    expect("statuses", runs.map((r) => r.status), runs.map(() => "completed"));
    for (const [i, t] of threads.entries()) {
      const words = w.reply(t).map((x) => x.text).join("").match(/para\d+/g)?.length;
      expect(`words of thread ${i}`, words, 20 + i);
    }
    const spread = Math.max(...runs.map((r) => Date.parse(r.startedAt))) - Math.min(...runs.map((r) => Date.parse(r.completedAt)));
    if (spread >= 0) throw new Error("they ran one after another");
    return "6 threads at once, every reply complete";
  },
  async approval(w) {
    const t = await w.thread("approval-required");
    const a = await w.send(t, "[[edit-files]]");
    const request = await w.until("a request", () => w.rows("runtime_requests", t).find((r) => r.status === "pending"));
    const waiting = w.run(t, a).status;
    await w.command("runtime-request.respond", { threadId: t, requestId: request.id, decision: "accept" });
    expect("run", (await w.ended(t, a)).status, "completed");
    expect("request", w.rows("runtime_requests", t).map((r) => r.status), ["resolved"]);
    if (!fs.existsSync(path.join(w.server.project, "bench"))) throw new Error("the approved write did not happen");
    return `${waiting} while asking; ${outline(w, t)}`;
  },
  async childExit(w) {
    const t = await w.thread();
    const before = new Set(descendants(w.server.pid));
    const a = await w.send(t, "[[slow:200:50]]");
    await w.streaming(t, "para3");
    for (const pid of descendants(w.server.pid)) if (!before.has(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
    const run = await w.ended(t, a);
    expect("run", run.status, "failed");
    const b = await w.send(t, "after the crash");
    expect("next run", (await w.ended(t, b)).status, "completed");
    return outline(w, t);
  },
  async restart(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:100:50]]");
    await w.streaming(t, "para3");
    process.kill(w.server.pid, "SIGKILL");
    await sleep(500);
    w.rpc.close?.();
    Object.assign(w, await World.open(w.api, w.server.root));
    const run = await w.ended(t, a);
    await sleep(1500);
    for (const r of w.rows("runs", t)) if (!TERMINAL_RUN.has(r.status)) await w.until("continued run ends", () => TERMINAL_RUN.has(w.rows("runs", t).find((x) => x.id === r.id).status));
    const b = await w.send(t, "after the restart");
    expect("next run", (await w.ended(t, b)).status, "completed");
    return `first run ${run.status}; ${w.rows("runs", t).length} runs; ${outline(w, t)}`;
  },
};

const api = await startFakeApi();
let bad = 0;
for (const [title, body] of Object.entries(scenarios)) {
  if (only.length > 0 && !only.includes(title)) continue;
  const { server, rpc } = await World.open(api);
  const world = new World(server, api, rpc, await createProject(rpc, server.project));
  const at = Date.now();
  try {
    console.log(`ok   ${title} (${await body(world)}) ${Date.now() - at} ms`);
  } catch (error) {
    bad++;
    console.log(`FAIL ${title}: ${error}\n${world.server.output().split("\n").slice(5).join("\n").slice(-2500)}`);
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    for (const r of db.prepare("select payload_json p from orchestration_v2_projection_runs").all() as any[]) {
      const run = JSON.parse(r.p);
      console.log("  run", run.ordinal, run.status, outline(world, run.threadId).slice(0, 400));
    }
    db.close();
  }
  await world.server.stop();
  removeRoot(world.server);
}
api.stop();
process.exit(bad === 0 ? 0 : 1);
