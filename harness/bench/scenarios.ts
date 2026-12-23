import { explain, RunFailed } from "../lib/explain.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  attachClient,
  createProject,
  dispatch,
  launchThread,
  reportActivity,
  session,
  watchThread,
} from "../lib/client.ts";
import { now, sleep } from "../lib/clock.ts";
import type { FakeApi } from "../lib/fakeApi.ts";
import { sample, type Sample } from "../lib/proc.ts";
import { Rpc } from "../lib/rpc.ts";
import { removeRoot, start, type Server, type Target } from "../lib/server.ts";
import { median, percentile, round } from "../lib/stats.ts";
import { startByteProxy } from "../lib/wire.ts";

export interface Settings {
  coldStarts: number;
  settle: number;
  window: number;
  quietThreads: number;
  firstWords: number;
  turns: number;
  working: number[];
  warmup: number;
  workingWindow: number;
  reconnects: number;
  probeCalls: number;
  snapshotCalls: number;
  loadSeconds: number;
  loadProcesses: number[];
  subscribers: number[];
  paragraphs: number;
}

export const FULL: Settings = {
  coldStarts: 3,
  settle: 20,
  window: 15,
  quietThreads: 20,
  firstWords: 8,
  turns: 30,
  working: [5, 10, 20],
  warmup: 8,
  workingWindow: 25,
  reconnects: 5,
  probeCalls: 3000,
  snapshotCalls: 300,
  loadSeconds: 5,
  loadProcesses: [4, 8],
  subscribers: [1, 10, 50],
  paragraphs: 16,
};
export const QUICK: Settings = {
  ...FULL,
  coldStarts: 1,
  settle: 4,
  window: 6,
  quietThreads: 10,
  firstWords: 3,
  turns: 8,
  working: [5],
  warmup: 4,
  workingWindow: 10,
  reconnects: 2,
  probeCalls: 500,
  snapshotCalls: 50,
  loadSeconds: 3,
  loadProcesses: [4],
  subscribers: [1, 10],
  paragraphs: 8,
};

// The fake API's log spans the whole run and is searched by marker, so no marker is used twice.
let lastMarker = 1_000_000;
const nextTag = () => `bench-run-${++lastMarker}`;

export type Metrics = Record<string, number>;
interface Context {
  target: Target;
  api: FakeApi;
  settings: Settings;
  put: (key: string, value: number) => void;
}

const withServer = async (ctx: Context, body: (server: Server) => Promise<void>) => {
  const server = await start(ctx.target, ctx.api.port);
  try {
    await body(server);
  } catch (error) {
    console.error(error instanceof RunFailed ? `${error.message}\n${explain(server, error.threadId)}` : server.output().slice(-3000));
    throw error;
  } finally {
    await server.stop();
    removeRoot(server);
  }
};

/** Counters and memory over a window of `seconds`, or around `work` when given. */
const measure = async (ctx: Context, server: Server, seconds: number, work?: () => Promise<unknown>) => {
  const harness = process.cpuUsage();
  const apiCpu = ctx.api.cpuMs();
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const first = sample(server.pid);
  const from = now();
  let peak = first;
  let finished = false;
  const running = (work ? work() : sleep(seconds * 1000)).finally(() => (finished = true));
  running.catch(() => {});
  let childRssPeak = first.childRssMB;
  while (!finished) {
    await Promise.race([sleep(1000), running]);
    const s = sample(server.pid);
    childRssPeak = Math.max(childRssPeak, s.childRssMB);
    if (s.rssMB > peak.rssMB) peak = s;
  }
  await running;
  const last: Sample = sample(server.pid);
  const elapsed = (now() - from) / 1000;
  loop.disable();
  const used = process.cpuUsage(harness);
  return {
    elapsed,
    cpuMs: last.cpuMs - first.cpuMs,
    childCpuMs: last.childCpuMs - first.childCpuMs,
    cpuPct: round(((last.cpuMs - first.cpuMs) / 1000 / elapsed) * 100),
    childCpuPct: round(((last.childCpuMs - first.childCpuMs) / 1000 / elapsed) * 100),
    switchesPerSec: round(Math.max(0, last.switches - first.switches) / elapsed),
    threads: last.threads,
    rssMB: round(last.rssMB),
    pssMB: round(last.pssMB),
    rssPeakMB: round(peak.rssMB),
    childRssMB: round(last.childRssMB),
    childPssMB: round(last.childPssMB),
    childRssPeakMB: round(childRssPeak),
    children: last.children,
    // Whether the measuring side kept up.
    harnessCpuPct: round((used.user + used.system) / 1e4 / elapsed),
    harnessLoopP99Ms: round(Math.max(0, loop.percentile(99) / 1e6 - 10)),
    fakeApiCpuPct: round(((ctx.api.cpuMs() - apiCpu) / 1000 / elapsed) * 100),
  };
};

const putWindow = (ctx: Context, prefix: string, window: Awaited<ReturnType<typeof measure>>) => {
  const { elapsed, cpuMs, childCpuMs, ...rest } = window;
  for (const [key, value] of Object.entries(rest)) ctx.put(`${prefix}.${key}`, value);
};

const startup = async (ctx: Context) => {
  const cold: Record<string, number[]> = { httpMs: [], readyMs: [], rpcMs: [], warmHttpMs: [], warmRpcMs: [] };
  for (let i = 0; i < ctx.settings.coldStarts; i++) {
    let server = await start(ctx.target, ctx.api.port);
    try {
      const { token, rpc } = await session(server);
      await rpc.call("server.probe");
      cold.httpMs!.push(server.httpMs);
      cold.readyMs!.push(server.readyMs);
      cold.rpcMs!.push(now() - server.startedAt);
      rpc.close();
      await server.stop();
      // Same base dir: migrations done, compile cache warm.
      server = await start(ctx.target, ctx.api.port, { root: server.root, waitForToken: false });
      const again = await Rpc.connect(server.origin, token);
      await again.call("server.probe");
      cold.warmHttpMs!.push(server.httpMs);
      cold.warmRpcMs!.push(now() - server.startedAt);
      again.close();
    } finally {
      await server.stop();
      removeRoot(server);
    }
  }
  for (const [key, values] of Object.entries(cold)) ctx.put(`startup.${key}`, median(values));
};

/** Idle with no threads, then with quiet threads that each answered once. */
const quiet = (ctx: Context) =>
  withServer(ctx, async (server) => {
    const { token } = await session(server);
    const client = await attachClient(server, token, []);
    const projectId = await createProject(client, server.project);
    await sleep(ctx.settings.settle * 1000);
    const empty = await measure(ctx, server, ctx.settings.window);
    putWindow(ctx, "rest", empty);
    const n = ctx.settings.quietThreads;
    for (let i = 0; i < n; i += 5) {
      await Promise.all(
        Array.from({ length: Math.min(5, n - i) }, async (_, j) => {
          const thread = await launchThread(client, projectId, `Say hello. bench-run-${i + j}`);
          const watch = await watchThread(client, thread.threadId);
          await watch.runDone(thread.messageId);
          watch.interrupt();
        }),
      );
    }
    await sleep(ctx.settings.settle * 1000);
    const full = await measure(ctx, server, ctx.settings.window);
    putWindow(ctx, `quiet${n}`, full);
    for (const key of ["rssMB", "pssMB", "childPssMB", "cpuPct", "switchesPerSec"] as const)
      ctx.put(`quietPerThread.${key}`, round((full[key] - empty[key]) / n, 3));
    client.close();
  });

/** New threads and follow-up turns: latency to the API, to the first word and to the end. */
const turns = (ctx: Context) =>
  withServer(ctx, async (server) => {
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    const projectId = await createProject(rpc, server.project);
    const requests = async (tag: string) =>
      (await ctx.api.log()).filter((e: any) => e.agent && e.marker === tag);
    const fresh: Record<string, number[]> = { toRequestMs: [], firstWordMs: [], apiToClientMs: [] };
    for (let i = 0; i < ctx.settings.firstWords; i++) {
      const tag = nextTag();
      const thread = await launchThread(rpc, projectId, `Say hello. ${tag} [[slow:3:300]]`);
      const watch = await watchThread(rpc, thread.threadId);
      const word = await watch.wordAt(0);
      await watch.runDone(thread.messageId);
      const [request] = await requests(tag);
      fresh.toRequestMs!.push(request.at - thread.sentAt);
      fresh.firstWordMs!.push(word - thread.sentAt);
      fresh.apiToClientMs!.push(word - request.words[0]);
      watch.interrupt();
    }
    for (const [key, values] of Object.entries(fresh)) ctx.put(`newThread.${key}`, median(values));

    const thread = await launchThread(rpc, projectId, `Say hello. ${nextTag()}`);
    const watch = await watchThread(rpc, thread.threadId);
    await watch.runDone(thread.messageId);
    const follow: Record<string, number[]> = { toRequestMs: [], turnEndMs: [], turnMs: [] };
    const run = async () => {
      for (let i = 0; i < ctx.settings.turns; i++) {
        const tag = nextTag();
        const messageId = randomUUID();
        const sentAt = now();
        await dispatch(rpc, thread.threadId, messageId, `Short reply. ${tag}`);
        const doneAt = await watch.runDone(messageId);
        const [request] = await requests(tag);
        follow.toRequestMs!.push(request.at - sentAt);
        follow.turnEndMs!.push(doneAt - request.endedAt);
        follow.turnMs!.push(doneAt - sentAt);
      }
    };
    const window = await measure(ctx, server, 0, run);
    for (const [key, values] of Object.entries(follow)) {
      ctx.put(`turn.${key}.p50`, percentile(values, 50));
      ctx.put(`turn.${key}.p90`, percentile(values, 90));
    }
    ctx.put("turn.serverCpuMs", round(window.cpuMs / ctx.settings.turns));
    ctx.put("turn.childCpuMs", round(window.childCpuMs / ctx.settings.turns));
    const last = [];
    for (let i = 0; i < 3; i++) {
      const messageId = randomUUID();
      const tag = nextTag();
      const sentAt = now();
      await dispatch(rpc, thread.threadId, messageId, `Say hello. ${tag} [[slow:2:100]]`);
      // Only the API side is timed: this is what a long history adds before the call.
      await watch.runDone(messageId);
      const [request] = await requests(tag);
      last.push(request.at - sentAt);
    }
    ctx.put("turn.longThreadToRequestMs", median(last));
    rpc.close();
  });

const working = async (ctx: Context) => {
  for (const n of ctx.settings.working) {
    await withServer(ctx, async (server) => {
      const { token, rpc } = await session(server);
      await reportActivity(rpc, server.project);
      const projectId = await createProject(rpc, server.project);
      let marker = 10_000;
      const threads: Array<{ id: string; watch: Awaited<ReturnType<typeof watchThread>> }> = [];
      for (let i = 0; i < n; i += 5) {
        threads.push(
          ...(await Promise.all(
            Array.from({ length: Math.min(5, n - i) }, async (_, j) => {
              const t = await launchThread(rpc, projectId, `Say hello. bench-run-${i + j}`, {
                type: "worktree",
                baseRef: "main",
              });
              const watch = await watchThread(rpc, t.threadId);
              await watch.runDone(t.messageId);
              return { id: t.threadId, watch };
            }),
          )),
        );
      }
      let stopping = false;
      const done: Array<{ at: number; ms: number }> = [];
      const loops = threads.map(async ({ id, watch }) => {
        while (!stopping) {
          const messageId = randomUUID();
          const sentAt = now();
          await dispatch(rpc, id, messageId, `Edit a file. [[edit-files]] bench-run-${marker++}`);
          const at = await watch.runDone(messageId);
          done.push({ at, ms: at - sentAt });
        }
      });
      const failed = Promise.all(loops);
      failed.catch(() => {});
      await Promise.race([sleep(ctx.settings.warmup * 1000), failed]);
      const from = now();
      const logFrom = (await ctx.api.log()).length;
      const window = await measure(ctx, server, ctx.settings.workingWindow);
      const to = now();
      stopping = true;
      await failed;
      const inside = done.filter((t) => t.at >= from && t.at <= to);
      if (inside.length === 0) throw new Error("no turn finished inside the window");
      const writes = (await ctx.api.log(logFrom)).filter((e: any) => e.toolResult).length;
      if (writes === 0) throw new Error("the Write tool never ran; did the Claude CLI's tools change?");
      putWindow(ctx, `working${n}`, window);
      ctx.put(`working${n}.turnsPerMin`, round((inside.length / (to - from)) * 60_000));
      ctx.put(`working${n}.turnMsP50`, percentile(inside.map((t) => t.ms), 50));
      ctx.put(`working${n}.serverCpuMsPerTurn`, round(window.cpuMs / inside.length));
      rpc.close();
    });
  }
};

/** 3 clients with 10 threads drop and come back at once. */
const reconnect = (ctx: Context) =>
  withServer(ctx, async (server) => {
    const { token, rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 5) {
      ids.push(
        ...(await Promise.all(
          Array.from({ length: 5 }, async (_, j) => {
            const t = await launchThread(rpc, projectId, `Say hello. bench-run-${i + j}`);
            const watch = await watchThread(rpc, t.threadId);
            await watch.runDone(t.messageId);
            watch.interrupt();
            return t.threadId;
          }),
        )),
      );
    }
    const proxy = await startByteProxy(server.port);
    const attach = () => Promise.all([0, 1, 2].map(() => attachClient(server, token, ids, proxy.origin)));
    let clients = await attach();
    await sleep(ctx.settings.settle * 1000);
    const times: number[] = [];
    const cpu: number[] = [];
    const bytes: number[] = [];
    const raw: number[] = [];
    for (let i = 0; i < ctx.settings.reconnects; i++) {
      const before = sample(server.pid);
      const wire = proxy.count.down;
      const from = now();
      for (const client of clients) client.close();
      clients = await attach();
      times.push(now() - from);
      await sleep(200);
      cpu.push(sample(server.pid).cpuMs - before.cpuMs);
      bytes.push((proxy.count.down - wire) / 1000 / 3);
      raw.push(clients.reduce((sum, c) => sum + c.received, 0) / 1000 / 3);
    }
    ctx.put("reconnect.ms", median(times));
    ctx.put("reconnect.serverCpuMs", median(cpu));
    ctx.put("reconnect.wireKBPerClient", median(bytes));
    ctx.put("reconnect.jsonKBPerClient", median(raw));
    for (const client of clients) client.close();
    proxy.close();
    rpc.close();
  });

/** Splits a load over several client processes; the server's CPU shows which side was full. */
const load = async (
  ctx: Context,
  server: Server,
  token: string,
  tag: string,
  payload: unknown,
  processes: number,
) => {
  const script = fileURLToPath(new URL("./load.ts", import.meta.url));
  const config = JSON.stringify({
    origin: server.origin,
    token,
    tag,
    payload,
    connections: 2,
    inflight: 16,
    seconds: ctx.settings.loadSeconds,
  });
  let ready = 0;
  let onReady: () => void;
  const allReady = new Promise<void>((resolve) => (onReady = resolve));
  const results = Array.from({ length: processes }, () => {
    const child = spawn(process.execPath, [script, config], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => {
      const before = out.includes("measuring");
      out += chunk;
      if (!before && out.includes("measuring") && ++ready === processes) onReady();
    });
    return new Promise<any>((resolve, reject) =>
      child.on("exit", (code) =>
        code === 0 ? resolve(JSON.parse(out.trim().split("\n").at(-1)!)) : reject(new Error(`load ${code}`)),
      ),
    );
  });
  await allReady;
  const before = sample(server.pid);
  const from = now();
  await sleep(ctx.settings.loadSeconds * 1000 - 100);
  const after = sample(server.pid);
  const serverCpuPct = ((after.cpuMs - before.cpuMs) / (now() - from)) * 100;
  const done = await Promise.all(results);
  const failed = done.reduce((s, r) => s + r.failed, 0);
  if (failed > 0) throw new Error(`${failed} ${tag} calls failed under load`);
  return {
    perSec: round(done.reduce((s, r) => s + r.done / r.elapsed, 0), 0),
    serverCpuPct: round(serverCpuPct, 0),
    clientCpuPctMax: round(Math.max(...done.map((r) => r.clientCpuPct)), 0),
  };
};

const rpcSpeed = (ctx: Context) =>
  withServer(ctx, async (server) => {
    const { token, rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    const thread = await launchThread(rpc, projectId, "Say hello. bench-run-0");
    const watch = await watchThread(rpc, thread.threadId);
    await watch.runDone(thread.messageId);
    // A fixed 10-turn thread is the snapshot both sides serve.
    for (let i = 1; i < 10; i++) {
      const messageId = randomUUID();
      await dispatch(rpc, thread.threadId, messageId, `Short reply. bench-run-${i}`);
      await watch.runDone(messageId);
    }
    watch.interrupt();
    await sleep(2000);
    const methods = [
      { name: "probe", tag: "server.probe", payload: {}, calls: ctx.settings.probeCalls },
      {
        name: "snapshot",
        tag: "orchestration.getThreadProjection",
        payload: { threadId: thread.threadId },
        calls: ctx.settings.snapshotCalls,
      },
    ];
    for (const m of methods) {
      for (let i = 0; i < 50; i++) await rpc.call(m.tag, m.payload);
      const times: number[] = [];
      for (let i = 0; i < m.calls; i++) {
        const from = process.hrtime.bigint();
        await rpc.call(m.tag, m.payload);
        times.push(Number(process.hrtime.bigint() - from) / 1e6);
      }
      ctx.put(`rpc.${m.name}.p50Ms`, percentile(times, 50));
      ctx.put(`rpc.${m.name}.p99Ms`, percentile(times, 99));
      let best: Awaited<ReturnType<typeof load>> | undefined;
      const rates: number[] = [];
      for (const processes of ctx.settings.loadProcesses) {
        const result = await load(ctx, server, token, m.tag, m.payload, processes);
        rates.push(result.perSec);
        if (!best || result.perSec > best.perSec) best = result;
      }
      ctx.put(`rpc.${m.name}.maxPerSec`, best!.perSec);
      ctx.put(`rpc.${m.name}.serverCpuPctAtMax`, best!.serverCpuPct);
      ctx.put(`rpc.${m.name}.clientCpuPctAtMax`, best!.clientCpuPctMax);
      // Near zero when doubling the load processes buys nothing, so they were not the limit.
      if (rates.length > 1)
        ctx.put(`rpc.${m.name}.gainFromMoreClientsPct`, round((rates.at(-1)! / rates[0]! - 1) * 100, 1));
    }
    const proxy = await startByteProxy(server.port);
    const wired = await Rpc.connect(server.origin, token, proxy.origin);
    await wired.call("server.probe");
    const bytes = async (key: string, run: () => Promise<unknown>) => {
      await sleep(300);
      const wire = proxy.count.down;
      const json = wired.received;
      await run();
      await sleep(100);
      ctx.put(`bytes.${key}.wire`, proxy.count.down - wire);
      ctx.put(`bytes.${key}.json`, wired.received - json);
    };
    await bytes("probe", () => wired.call("server.probe"));
    await bytes("getConfig", () => wired.call("server.getConfig"));
    await bytes("threadSnapshot", () =>
      wired.call("orchestration.getThreadProjection", { threadId: thread.threadId }),
    );
    await bytes("subscribeShell", () =>
      wired.subscribe("orchestration.subscribeShell", { requestCompletionMarker: true }, (i) => i.kind === "synchronized"),
    );
    let wiredWatch: Awaited<ReturnType<typeof watchThread>>;
    await bytes("subscribeThread", async () => (wiredWatch = await watchThread(wired, thread.threadId)));
    await bytes("oneTurn", async () => {
      const messageId = randomUUID();
      await dispatch(rpc, thread.threadId, messageId, "Short reply. bench-run-50");
      await wiredWatch.runDone(messageId);
      await sleep(1000);
    });
    wired.close();
    proxy.close();
    rpc.close();
  });

/** One streaming reply watched by N clients: delay from the API writing a paragraph to each client. */
const fanout = (ctx: Context) =>
  withServer(ctx, async (server) => {
    const { token, rpc } = await session(server);
    const projectId = await createProject(rpc, server.project);
    for (const n of ctx.settings.subscribers) {
      const thread = await launchThread(rpc, projectId, `Say hello. ${nextTag()}`);
      const first = await watchThread(rpc, thread.threadId);
      await first.runDone(thread.messageId);
      first.interrupt();
      const clients = await Promise.all(Array.from({ length: n }, () => Rpc.connect(server.origin, token)));
      const watches = await Promise.all(clients.map((c) => watchThread(c, thread.threadId)));
      const words = ctx.settings.paragraphs;
      const tag = nextTag();
      const messageId = randomUUID();
      const window = await measure(ctx, server, 0, async () => {
        await dispatch(rpc, thread.threadId, messageId, `Stream. ${tag} [[slow:${words}:500]]`);
        await Promise.all(watches.map((w) => w.runDone(messageId)));
      });
      const request = (await ctx.api.log()).find((e: any) => e.agent && e.marker === tag);
      const delays: number[] = [];
      const skews: number[] = [];
      // The last paragraph arrives with the message's end, which is a different path.
      for (let w = 0; w < words - 1; w++) {
        const at = watches.map((watch) => watch.words.get(w)!);
        for (const t of at) delays.push(t - request.words[w]);
        skews.push(Math.max(...at) - Math.min(...at));
      }
      ctx.put(`fanout${n}.delayP50Ms`, percentile(delays, 50));
      ctx.put(`fanout${n}.delayP99Ms`, percentile(delays, 99));
      ctx.put(`fanout${n}.skewP50Ms`, percentile(skews, 50));
      ctx.put(`fanout${n}.serverCpuMs`, window.cpuMs);
      ctx.put(`fanout${n}.harnessLoopP99Ms`, window.harnessLoopP99Ms);
      for (const c of clients) c.close();
    }
    rpc.close();
  });

export const SCENARIOS = { startup, quiet, turns, working, reconnect, rpc: rpcSpeed, fanout };
