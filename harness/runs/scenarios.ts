// Turn control through a running server, judged by the rows it stored: queue, steer, interrupt,
// parallel threads, approvals, a killed provider, restarts, wakes, live output and usage limits. `compaction`
// takes three minutes and runs only when named.
//   [PROVIDER=codex|opencode|opencode2|pi|muse|replay] node runs/scenarios.ts <server> [name...]
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { CODEX, createProject, provider, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeResponses } from "../lib/fakeResponses.mjs";
import { type FakeApi, startFakeApi } from "../lib/fakeApi.ts";
import { descendants } from "../lib/proc.ts";
import { startFakeChat } from "../lib/providers.ts";
import type { Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../lib/server.ts";
import * as fs from "node:fs";
import * as os from "node:os";

const [name = "blood", ...only] = process.argv.slice(2);
const codexHome = CODEX ? fs.mkdtempSync(path.join(os.homedir(), ".t3h-codex-")) : "";
const codexApi = CODEX ? await startFakeResponses(codexHome) : undefined;
const chat = provider ? await startFakeChat() : undefined;
const env: Record<string, string> = CODEX ? { CODEX_HOME: codexHome } : {};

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
    const server = await start(target(name), api.port, root ? { root, env } : provider ? { env, settings: provider.settings, setupHome: (home, project) => provider.prepare(home, project, chat!.port) } : { env });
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
  /** Kills the server and starts another on the same data. */
  async crash() {
    process.kill(this.server.pid, "SIGKILL");
    await sleep(500);
    await this.reopen();
  }
  /** Stops it as a supervisor does; answers how long that took. */
  async restart() {
    const at = Date.now();
    await this.server.stop();
    const ms = Date.now() - at;
    await this.reopen();
    return ms;
  }
  async reopen() {
    Object.assign(this, await World.open(this.api, this.server.root));
  }
  /** Waits until every run but these has ended and nothing new started for a while. */
  async settled(threadId: string, except: string[] = []) {
    let quiet = 0;
    await this.until("the thread is quiet", () => {
      const open = this.rows("runs", threadId).some((r) => !TERMINAL_RUN.has(r.status) && !except.includes(r.userMessageId));
      quiet = open ? 0 : quiet + 1;
      return quiet > 60;
    });
  }
  async afterRestart(threadId: string, first: string) {
    const run = await this.ended(threadId, first);
    await this.settled(threadId);
    const b = await this.send(threadId, "after the restart");
    expect("next run", (await this.ended(threadId, b)).status, "completed");
    return `first run ${run.status}; ${this.rows("runs", threadId).length} runs; ${outline(this, threadId)}`;
  }
  sessions(threadId: string): any[] {
    const db = new DatabaseSync(path.join(this.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      return (db.prepare("select s.payload_json p from orchestration_v2_projection_provider_sessions s join orchestration_v2_projection_provider_session_bindings b using (provider_session_id) where b.thread_id = ?").all(threadId) as any[]).map((r) => JSON.parse(r.p));
    } finally {
      db.close();
    }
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

/** OpenCode serves every thread from one process, up before the first turn. */
const isAgentServer = (pid: number) => {
  try {
    return /opencode.*\0serve\0/.test(fs.readFileSync(`/proc/${pid}/cmdline`, "utf8"));
  } catch {
    return false;
  }
};
const expect = (what: string, got: unknown, wanted: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
};
/** Makes the fake API call a tool. */
const call = (tool: string, input: object) => `[[tool:${tool}:${Buffer.from(JSON.stringify(input)).toString("base64url")}]]`;
const systemctl = (...args: string[]) =>
  spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", env: { ...process.env, XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` } }).stdout;
/** Units of this server's agents, oldest first. */
const scopeOf = (pid: number, agent: string) =>
  descendants(pid)
    .sort((a, b) => a - b)
    .flatMap((child) => {
      try {
        return new RegExp(`(t3code-${agent}-[0-9a-f]{8}\\.scope)`).exec(fs.readFileSync(`/proc/${child}/cgroup`, "utf8"))?.[1] ?? [];
      } catch {
        return [];
      }
    })
    .filter((unit, i, all) => all.indexOf(unit) === i);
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
    const answered = new Set<string>();
    const waiting = w.run(t, a).status;
    await w.command("runtime-request.respond", { threadId: t, requestId: request.id, decision: "accept" });
    // Muse asks for each part of a command.
    await w.until("the run ends", () => {
      const next = w.rows("runtime_requests", t).find((r) => r.status === "pending" && r.id !== request.id && !answered.has(r.id));
      if (next) answered.add(next.id), void w.command("runtime-request.respond", { threadId: t, requestId: next.id, decision: "accept" });
      return TERMINAL_RUN.has(w.run(t, a).status);
    });
    expect("run", w.run(t, a).status, "completed");
    expect("requests", w.rows("runtime_requests", t).filter((r) => r.status !== "resolved").length, 0);
    if (!fs.existsSync(path.join(w.server.project, "bench"))) throw new Error(`the approved write did not happen: ${JSON.stringify(w.rows("turn_items", t).filter((i) => i.type !== "user_message"))}`);
    return `${waiting} while asking; ${outline(w, t)}`;
  },
  async childExit(w) {
    const t = await w.thread();
    const before = new Set(descendants(w.server.pid));
    const a = await w.send(t, "[[slow:200:50]]");
    await w.streaming(t, "para3");
    for (const pid of descendants(w.server.pid)) if (!before.has(pid) || isAgentServer(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
    const run = await w.ended(t, a);
    const b = await w.send(t, "after the crash");
    // OpenCode notices only with the next prompt that its server is gone, in TypeScript too.
    return `run ${run.status}, next run ${(await w.ended(t, b)).status}; ${outline(w, t)}`;
  },
  async restart(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:100:50]]");
    await w.streaming(t, "para3");
    await w.crash();
    return w.afterRestart(t, a);
  },
  async restartStopped(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:100:50]]");
    await w.streaming(t, "para3");
    const ms = await w.restart();
    if (ms > 9_000) throw new Error(`it took ${ms} ms to stop`);
    return w.afterRestart(t, a);
  },
  /** SIGTERM with a socket open, a turn running and a shell with a background job. */
  async stop(w) {
    const t = await w.thread();
    await w.send(t, "[[slow:200:50]]");
    await w.streaming(t, "para3");
    const at = { threadId: t, terminalId: "term-1" };
    await w.rpc.call("terminal.open", { ...at, cwd: w.server.project, cols: 80, rows: 24 });
    await w.rpc.call("terminal.write", { ...at, data: "sleep 4711 & sleep 4712\r" });
    const line = (pid: number) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim(); } catch { return ""; } };
    const born = (pid: number) => { try { return fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]; } catch { return ""; } };
    await w.until("the shell's jobs run", () => descendants(w.server.pid).filter((p) => /sleep 471/.test(line(p))).length === 2);
    const kids = descendants(w.server.pid).map((pid) => ({ pid, line: line(pid).slice(0, 80), born: born(pid) }));
    const alive = (pid: number) => fs.existsSync(`/proc/${pid}`) && !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
    const from = Date.now();
    process.kill(w.server.pid, "SIGTERM");
    // The desktop app sends SIGKILL after five seconds (launcherWatch.ts).
    while (alive(w.server.pid) && Date.now() - from < 20_000) await sleep(10);
    const ms = Date.now() - from;
    if (alive(w.server.pid)) throw new Error("it still runs 20 s after SIGTERM");
    // An agent's guard process outlives the server by up to five seconds, to kill what ignored SIGTERM.
    const left = () => kids.filter((k) => alive(k.pid) && born(k.pid) === k.born);
    while (left().length > 0 && Date.now() - from - ms < 6_000) await sleep(50);
    if (left().length > 0) throw new Error(`stopped in ${ms} ms, but left ${JSON.stringify(left())}`);
    const cleared = Date.now() - from;
    if (ms > 5_000) throw new Error(`it took ${ms} ms to stop`);
    return `stopped in ${ms} ms, ${kids.length} children gone after ${cleared} ms`;
  },
  async restartQueued(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:100:50]]");
    const b = await w.send(t, "waiting behind", { type: "queue_after_active" });
    await w.streaming(t, "para3");
    await w.crash();
    const run = await w.ended(t, a);
    await w.settled(t, [b]);
    const held = w.run(t, b);
    await w.command("queue.resume", { threadId: t });
    await w.ended(t, b);
    return `first run ${run.status}; second ${held.status} held ${held.queueHeld}; ${outline(w, t)}`;
  },
  async restartApproval(w) {
    const t = await w.thread("approval-required");
    const a = await w.send(t, "[[edit-files]]");
    await w.until("a request", () => w.rows("runtime_requests", t).find((r) => r.status === "pending"));
    await w.crash();
    const run = await w.ended(t, a);
    await w.settled(t);
    const requests = w.rows("runtime_requests", t).map((r) => `${r.status}/${r.responseCapability.type}`);
    return `run ${run.status}; request ${requests}; ${w.rows("runs", t).length} runs; ${outline(w, t)}`;
  },
  async restartTwice(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:100:50]]");
    await w.streaming(t, "para3");
    await w.crash();
    await w.until("the continuation runs", () => w.rows("runs", t).some((r) => r.restartContinuationOfRunId && r.status === "running"));
    await w.crash();
    return w.afterRestart(t, a);
  },
  async restartIdle(w) {
    const t = await w.thread();
    const a = await w.send(t, "hello");
    await w.ended(t, a);
    await w.until("the session is stored", () => w.sessions(t).length > 0);
    await w.crash();
    const b = await w.send(t, "again");
    expect("run", (await w.ended(t, b)).status, "completed");
    return `${w.sessions(t).map((s) => s.status).join(",")}; ${outline(w, t)}`;
  },
  // The CLI starts a turn by itself when the background command ends.
  async wake(w) {
    const t = await w.thread();
    const a = await w.send(t, CODEX ? "BACKGROUND[sleep 2; echo finished]" : `start it ${call("Bash", { command: "sleep 2; echo finished", description: "wait", run_in_background: true })}`);
    const first = await w.ended(t, a);
    const second = await w.until("the wake's run", () => w.rows("runs", t).find((r) => r.id !== first.id && r.status === "completed"));
    await sleep(500);
    const note = w.rows("messages", t).find((m) => m.id === second.userMessageId);
    const c = await w.send(t, "and on");
    expect("next run", (await w.ended(t, c)).status, "completed");
    return `${note.createdBy}/${note.creationSource} ${JSON.stringify(note.notification)} ${JSON.stringify(note.text)}; ${outline(w, t)}`;
  },
  // Output shows while the command runs, before the item is stored with it.
  async output(w) {
    const t = await w.thread();
    const seen: Array<{ at: number; text: string }> = [];
    const a = await w.send(t, `run it ${call("Bash", { command: "for i in 1 2 3 4 5 6 7 8; do echo line$i; sleep 0.5; done", description: "count" })}`);
    const item = await w.until("the command", () => w.rows("turn_items", t).find((i) => i.type === "command_execution"));
    const watch = await w.rpc.subscribe("orchestration.subscribeCommandOutput", { threadId: t, itemId: item.id }, () => true, (x: any, frame: string) => seen.push({ at: Date.now(), text: frame }));
    const run = await w.ended(t, a);
    const live = seen.filter((x) => x.at < Date.parse(run.completedAt) - 1000).map((x) => x.text).join("");
    watch.interrupt();
    if (!live.includes("line3")) throw new Error(`no live output, only ${JSON.stringify(seen.map((x) => x.text.slice(0, 200)))}`);
    const stored = w.rows("turn_items", t).find((i) => i.type === "command_execution");
    return `live before the end; stored ${JSON.stringify(stored.output)} exit ${stored.exitCode}; ${outline(w, t)}`;
  },
  // Two idle minutes unload one thread of the process both share; its next turn loads it again.
  async unload(w) {
    if (!CODEX) return "only where threads share a process";
    const [quiet, busy] = [await w.thread(), await w.thread()];
    const long = await w.send(busy, "count [[slow:170:1000]]");
    await w.ended(quiet, await w.send(quiet, "hello"));
    const detached = () => {
      const db = new DatabaseSync(path.join(w.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
      try {
        return db.prepare("select payload_json p from orchestration_events where stream_id = ? and event_type = 'provider-session.detached'").all(quiet).map((r: any) => JSON.parse(r.p).reason);
      } finally {
        db.close();
      }
    };
    for (let i = 0; i < 150 && detached().length === 0; i++) await sleep(1000);
    const reasons = detached();
    const again = await w.ended(quiet, await w.send(quiet, "hello again"));
    const native = new Set(w.rows("run_attempts", quiet).map((x) => x.nativeThreadId));
    const sessions = new Set([quiet, busy].flatMap((t) => w.rows("provider_threads", t).map((x) => x.providerSessionId)));
    const other = await w.until("the long turn's end", () => (w.run(busy, long)?.status === "completed" ? w.run(busy, long) : undefined), 120_000);
    return `${JSON.stringify(reasons)}, then ${again.status} on ${native.size} native thread; the other ${other.status}, ${sessions.size} session`;
  },
  // A run that failed at a usage limit is armed, and goes on by itself when the limit ends.
  async limit(w) {
    await w.rpc.call("server.updateSettings", { patch: { autoResumeLimitedThreads: true } });
    const t = await w.thread();
    const a = await w.send(t, "work [[limit:6]]");
    const first = await w.ended(t, a);
    const failure = w.rows("turn_items", t).find((i) => i.type === "error")?.failure;
    const armed = await w.until("the thread is armed", () => w.rows("threads", t)[0]?.limitRecovery);
    const second = await w.until("it goes on", () => w.rows("runs", t).find((r) => r.id !== first.id && TERMINAL_RUN.has(r.status)), 40_000);
    const early = Date.parse(second.requestedAt) < Date.parse(failure.resetAt);
    return `${first.status} ${failure?.class}; armed ${armed.autoResume}; ${early ? "TOO EARLY" : "resumed after the reset"}: ${second.status} ${second.usageLimitContinuationOfRunId === first.id}; ${outline(w, t)}`;
  },
  // Force stop ends a run whose agent may not listen; the thread goes on.
  async forceStop(w) {
    const t = await w.thread();
    const a = await w.send(t, "[[slow:200:50]]");
    await w.streaming(t, "para3");
    const at = Date.now();
    const result: any = await w.rpc.call("orchestration.forceStopThread", { threadId: t, runId: w.run(t, a).id });
    const run = await w.ended(t, a);
    const ms = Date.now() - at;
    if (ms > 9_000) throw new Error(`it took ${ms} ms`);
    let wrong = "accepted";
    try {
      await w.rpc.call("orchestration.forceStopThread", { threadId: t, runId: "run:none" });
    } catch (error) {
      wrong = /superseded/.exec(String(error))?.[0] ?? String(error).slice(0, 300);
    }
    const b = await w.send(t, "after the stop");
    expect("next run", (await w.ended(t, b)).status, "completed");
    await sleep(1000);
    const said = w.rows("turn_items", t).filter((i) => i.type === "error").map((i) => i.failure.message);
    return `${JSON.stringify(result.outcome)} run ${run.status}; errors ${JSON.stringify(said)}; another run: ${wrong}; ${outline(w, t)}`;
  },
  // A command uses more memory than its scope may: the agent dies alone, and the run says why.
  async memory(w) {
    const calm = await w.thread();
    const c = await w.send(calm, "[[slow:120:50]]");
    await w.streaming(calm, "para3");
    const t = await w.thread();
    const eat = "sleep 3; exec node --max-old-space-size=8000 -e 'const a=[];for(;;)a.push(Buffer.alloc(2e7,1))'";
    const a = await w.send(t, `eat ${call("Bash", { command: eat, description: "eat memory", timeout: 60000 })}`);
    await w.until("the command", () => w.rows("turn_items", t).find((i) => i.type === "command_execution"));
    const unit = await w.until("the agent's scope", () => scopeOf(w.server.pid, "claude").at(-1));
    systemctl("set-property", "--runtime", unit, "MemoryMax=700M", "MemorySwapMax=0");
    const run = await w.ended(t, a, 60_000);
    const failure = w.rows("turn_items", t).find((i) => i.type === "error")?.failure;
    expect("the other thread", (await w.ended(calm, c)).status, "completed");
    const b = await w.send(t, "after it");
    expect("next run", (await w.ended(t, b)).status, "completed");
    return `run ${run.status} ${JSON.stringify(failure)}; ${outline(w, t)}`;
  },
};

const slowScenarios: typeof scenarios = {
  // Three minutes after a large turn, two before its five-minute cache expires.
  async compaction(w) {
    await w.rpc.call("server.updateSettings", { patch: { idleCompaction: "beforeCacheExpires" } });
    const t = await w.thread();
    const a = await w.send(t, "big [[tokens:205000]]");
    const first = await w.ended(t, a);
    const usage = w.rows("provider_turns", t).find((x) => x.tokenUsage)?.tokenUsage;
    const second = await w.until("a compaction", () => w.rows("runs", t).find((r) => r.id !== first.id && TERMINAL_RUN.has(r.status)), 240_000);
    const before = Math.round((Date.parse(usage.promptCacheExpiresAt) - Date.parse(second.requestedAt)) / 1000);
    const prompt = w.rows("messages", t).find((m) => m.id === second.userMessageId);
    return `${usage.usedTokens} tokens; ${prompt.text} ${prompt.createdBy}/${prompt.creationSource}/${prompt.idleCompaction} ${before} s before the cache expires: ${second.status}; ${outline(w, t)}`;
  },
};

/** DUMP=<dir>: every projection row and event, with ids, times and this run's paths replaced, to diff two servers. */
const dumpRows = (w: World, file: string) => {
  const db = new DatabaseSync(path.join(w.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  const tables = (db.prepare("select name from sqlite_master where type = 'table' and name like 'orchestration_v2_projection_%' order by name").all() as any[]).map((r) => r.name);
  const seen = new Map<string, string>();
  const plain = (text: string) =>
    text
      .replaceAll(w.server.root, "<root>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{40}\b/g, (id) => seen.get(id) ?? (seen.set(id, `<id${seen.size}>`), seen.get(id)!))
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
  const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const out: Record<string, unknown[]> = {};
  for (const table of tables) {
    const columns = (db.prepare(`pragma table_info(${table})`).all() as any[]).map((c) => c.name);
    if (!columns.includes("payload_json")) continue;
    out[table] = (db.prepare(`select payload_json p from ${table} order by rowid`).all() as any[]).map((r) => JSON.parse(plain(JSON.stringify(sorted(JSON.parse(r.p))))));
  }
  out.events = (db.prepare("select event_type t, payload_json p from orchestration_events order by sequence").all() as any[]).map((r) => ({ type: r.t, ...JSON.parse(plain(r.p)) }));
  db.close();
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
};

const api = await startFakeApi();
let bad = 0;
for (const [title, body] of [...Object.entries(scenarios), ...Object.entries(slowScenarios).filter(([title]) => only.includes(title))]) {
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
      for (const i of world.rows("turn_items", run.threadId)) if (i.type === "error" && i.runId === run.id) console.log("    ", JSON.stringify(i.failure).slice(0, 600));
    }
    db.close();
  }
  await world.server.stop();
  if (process.env.DUMP) dumpRows(world, path.join(process.env.DUMP, `${title}.${name}.json`));
  removeRoot(world.server);
}
api.stop();
chat?.stop();
codexApi?.stop();
if (codexHome) fs.rmSync(codexHome, { recursive: true, force: true });
process.exit(bad === 0 ? 0 : 1);
