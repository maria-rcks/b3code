// Terminals, proved and measured from outside on both servers.
//   node terminal.ts --servers ts-bundle,blood [--only programs,unicode,viewers,reply,paste,longline,settle,...] [--out f.json]
// `viewers` to `settle` report what a client sees as text, and `differences` lists where the servers disagree.
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { now, sleep } from "./lib/clock.ts";
import { exchange, Rpc } from "./lib/rpc.ts";
import { sample } from "./lib/proc.ts";
import { removeRoot, start, target, type Server } from "./lib/server.ts";
import { percentile, round } from "./lib/stats.ts";

const { values: args } = parseArgs({
  options: {
    servers: { type: "string", default: "ts-bundle,blood" },
    only: { type: "string", default: "programs,unicode,viewers,reply,paste,longline,settle,diagnostics,history,echo,flood,slow,idle" },
    mb: { type: "string", default: "200" },
    out: { type: "string" },
  },
});
const MB = Number(args.mb);
const checks: Record<string, Record<string, boolean | string>> = {};
const numbers: Record<string, Record<string, number>> = {};

interface Terminal {
  rpc: Rpc;
  at: { threadId: string; terminalId: string };
  /** Everything the stream has carried since the last snapshot. */
  text: () => string;
  outputBytes: () => number;
  snapshots: () => number;
  write: (data: string) => Promise<unknown>;
  until: (test: (text: string) => boolean, ms?: number) => Promise<void>;
  close: () => Promise<unknown>;
}

/** Opens a shell and attaches to it. */
const terminal = async (server: Server, token: string, options: { rpc?: Rpc; cols?: number; rows?: number; keep?: number } = {}): Promise<Terminal> => {
  const rpc = options.rpc ?? (await Rpc.connect(server.origin, token));
  const at = { threadId: `t-${randomUUID()}`, terminalId: "term-1" };
  await rpc.call("terminal.open", { ...at, cwd: server.project, cols: options.cols ?? 100, rows: options.rows ?? 30 });
  let text = "";
  let bytes = 0;
  let snapshots = 0;
  const waiters = new Set<() => void>();
  const keep = options.keep ?? 1_000_000;
  await rpc.subscribe(
    "terminal.attach",
    { ...at, cols: options.cols ?? 100, rows: options.rows ?? 30 },
    (item) => item.type === "snapshot",
    (item) => {
      if (item.type === "snapshot") {
        snapshots++;
        text = item.snapshot.history;
      } else if (item.type === "output") {
        bytes += Buffer.byteLength(item.data);
        text += item.data;
      }
      if (text.length > keep * 2) text = text.slice(-keep);
      for (const waiter of waiters) waiter();
    },
  );
  return {
    rpc,
    at,
    text: () => text,
    outputBytes: () => bytes,
    snapshots: () => snapshots,
    write: (data) => rpc.call("terminal.write", { ...at, data }),
    until: (test, ms = 20_000) =>
      new Promise<void>((resolve, reject) => {
        const check = () => {
          if (!test(text)) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timed out; last output: ${JSON.stringify(text.slice(-600))}`));
        }, ms);
        waiters.add(check);
        check();
      }),
    close: () => rpc.call("terminal.close", { ...at, deleteHistory: true }),
  };
};

const plain = (text: string) => text.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?>]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>78]/g, "");

const check = async (name: string, server: string, run: () => Promise<boolean | void>) => {
  checks[name] ??= {};
  try {
    checks[name]![server] = (await run()) ?? true;
  } catch (error) {
    checks[name]![server] = String(error).slice(0, 700);
  }
};

const put = (name: string, server: string, value: number) => {
  numbers[name] ??= {};
  numbers[name]![server] = round(value);
};

/** A marker the typed command does not itself contain, so the echo cannot satisfy the wait. */
let marks = 0;
const marker = () => {
  const n = ++marks;
  return { command: `echo done-$((${n}000+7))`, seen: `done-${n}007` };
};

/** One client's view of one terminal: every event its attach stream carried. */
const viewer = async (server: Server, token: string, at: object, size: { cols: number; rows: number }) => {
  const rpc = await Rpc.connect(server.origin, token);
  const events: any[] = [];
  await rpc.subscribe("terminal.attach", { ...at, ...size }, (item) => item.type === "snapshot", (item) => events.push(item));
  const grid = () => {
    for (const event of events.toReversed()) {
      const source = event.type === "snapshot" ? event.snapshot : event;
      if (typeof source.cols === "number") return `${source.cols}x${source.rows}`;
    }
    return "none";
  };
  return { rpc, events, grid };
};

/** `ok` or the typed error's tag. */
const tagOf = (call: Promise<unknown>) =>
  call.then(
    () => "ok",
    (error: any) => error?.exit?.cause?.[0]?.error?._tag ?? error?.exit?.cause?.[0]?._tag ?? String(error),
  );

const pendingAfter = (call: Promise<unknown>, ms: number) => Promise.race([tagOf(call), sleep(ms).then(() => "pending")]);

const fileWhen = async (file: string, bytes: number, ms = 10_000) => {
  const deadline = now() + ms;
  while (now() < deadline) {
    if (fs.existsSync(file) && fs.statSync(file).size >= bytes) break;
    await sleep(50);
  }
  await sleep(200);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "missing";
};

/** A shell that reads raw and records what reaches it. */
const recorder = (server: Server) => {
  const file = path.join(server.root, "recorder.sh");
  if (!fs.existsSync(file)) fs.writeFileSync(file, '#!/bin/sh\nstty raw -echo\n: > "$RECORD"\ncat >> "$RECORD"\n', { mode: 0o755 });
  return file;
};

let recordings = 0;
const recording = async (server: Server, rpc: Rpc) => {
  const at = { threadId: `r-${randomUUID()}`, terminalId: "term-1" };
  const file = path.join(server.root, `record-${++recordings}`);
  const env = { T3CODE_TERMINAL_SHELL: recorder(server), RECORD: file };
  await rpc.call("terminal.open", { ...at, cwd: server.project, cols: 80, rows: 24, env });
  await fileWhen(file, 0);
  return { at, file, env };
};

const scenarios: Record<string, (server: Server, token: string, name: string) => Promise<void>> = {
  async programs(server, token, name) {
    const t = await terminal(server, token);
    const ready = marker();
    await t.write(`export PS1='$ '; ${ready.command}\r`);
    await t.until((s) => s.includes(ready.seen));
    await check("vim writes a file with unicode", name, async () => {
      const file = path.join(server.project, "vim.txt");
      await t.write("vim -u NONE -i NONE -N vim.txt\r");
      await t.until((s) => s.includes("\x1b[?1049h"));
      await sleep(400);
      await t.write("ihello € 😀 漢");
      await sleep(200);
      await t.write("\x1b");
      await sleep(200);
      await t.write(":wq\r");
      const m = marker();
      await sleep(400);
      await t.write(`${m.command}\r`);
      await t.until((s) => s.includes(m.seen));
      const body = fs.readFileSync(file, "utf8");
      if (body !== "hello € 😀 漢\n") throw new Error(`file holds ${JSON.stringify(body)}`);
    });
    await check("less pages and quits", name, async () => {
      await t.write("seq 1 2000 | less\r");
      await t.until((s) => /(^|\D)29(\D|$)/.test(plain(s.slice(s.lastIndexOf("less")))));
      await t.write("G");
      await t.until((s) => plain(s).includes("2000"));
      await t.write("q");
      const m = marker();
      await t.write(`${m.command}\r`);
      await t.until((s) => s.includes(m.seen));
    });
    await check("a full screen program sees the size and a resize", name, async () => {
      const before = marker();
      await t.write(`tput cols; tput lines; ${before.command}\r`);
      await t.until((s) => s.includes(before.seen));
      if (!/100\r?\n30\r?\n/.test(plain(t.text()))) throw new Error(`size: ${JSON.stringify(plain(t.text()).slice(-200))}`);
      await t.write("htop\r");
      await t.until((s) => s.includes("\x1b[?1049h") || plain(s).includes("Load average"));
      await sleep(700);
      await t.rpc.call("terminal.resize", { ...t.at, cols: 132, rows: 40 });
      await sleep(700);
      await t.write("q");
      await sleep(300);
      const after = marker();
      await t.write(`clear; echo size=$(stty size | tr ' ' x); ${after.command}\r`);
      await t.until((s) => s.includes(after.seen));
      if (!t.text().includes("size=40x132")) throw new Error(`after resize: ${JSON.stringify(plain(t.text()).slice(-200))}`);
    });
    await check("job control: ^Z, jobs, fg, ^C and the tab label", name, async () => {
      const labels: string[] = [];
      const watcher = await Rpc.connect(server.origin, token);
      await watcher.subscribe(
        "subscribeTerminalMetadata",
        {},
        (item) => item.type === "snapshot",
        (item) => {
          const summary = item.type === "upsert" ? item.terminal : undefined;
          if (summary?.threadId === t.at.threadId) labels.push(`${summary.label}:${summary.hasRunningSubprocess}`);
        },
      );
      await t.write("sleep 100\r");
      for (let i = 0; i < 60 && !labels.includes("sleep:true"); i++) await sleep(100);
      if (!labels.includes("sleep:true")) throw new Error(`labels ${labels.join(",")}`);
      await t.write("\x1a");
      await t.until((s) => /Stopped\s+sleep 100/.test(plain(s)));
      await t.write("fg\r");
      await sleep(500);
      await t.write("\x03");
      const m = marker();
      await sleep(200);
      await t.write(`jobs; ${m.command}\r`);
      await t.until((s) => s.includes(m.seen));
      for (let i = 0; i < 100 && !labels.at(-1)?.endsWith(":false"); i++) await sleep(100);
      watcher.close();
      if (!labels.at(-1)?.endsWith(":false")) throw new Error(`still busy: ${labels.join(",")}`);
    });
    await check("exit reports the code and the signal", name, async () => {
      const events: any[] = [];
      const watcher = await Rpc.connect(server.origin, token);
      await watcher.subscribe("terminal.observe", t.at, (item) => item.type === "snapshot", (item) => events.push(item));
      await t.write("exit 3\r");
      for (let i = 0; i < 100 && !events.some((e) => e.type === "exited"); i++) await sleep(50);
      watcher.close();
      const exited = events.find((e) => e.type === "exited");
      if (exited?.exitCode !== 3 || exited.exitSignal !== 0) throw new Error(JSON.stringify(exited));
    });
    await t.close();
    t.rpc.close();
  },

  async unicode(server, token, name) {
    const t = await terminal(server, token);
    await check("code points split across reads arrive whole", name, async () => {
      // One byte per write with a pause, so every boundary is a read boundary.
      fs.writeFileSync(
        path.join(server.project, "split.py"),
        "import os,time\nfor b in ('é€😀漢' * 40).encode():\n    os.write(1, bytes([b])); time.sleep(0.002)\nos.write(1, b'\\n\\xff\\xfe|\\n')\nprint('split-' + 'end')\n",
      );
      await t.write("clear; python3 split.py\r");
      await t.until((s) => s.includes("split-end"), 30_000);
      const s = t.text();
      if (!s.includes("é€😀漢".repeat(40))) throw new Error(`mangled: ${JSON.stringify(s.slice(-300))}`);
      if (!s.includes("\ufffd\ufffd|")) throw new Error("invalid bytes should read as U+FFFD");
    });
    await check("a paste larger than one line survives", name, async () => {
      const body = "x".repeat(200) + "€\n";
      const data = body.repeat(200);
      await t.write("cat > paste.txt\r");
      await sleep(300);
      await t.write(data);
      await t.write("\x04");
      const m = marker();
      await t.write(`${m.command}\r`);
      await t.until((s) => s.includes(m.seen), 30_000);
      const got = fs.readFileSync(path.join(server.project, "paste.txt"), "utf8");
      if (got !== data) throw new Error(`got ${got.length} of ${data.length}`);
    });
    await t.close();
    t.rpc.close();
  },

  async echo(server, token, name) {
    const t = await terminal(server, token);
    await t.write("cat > /dev/null\r");
    await sleep(500);
    const times: number[] = [];
    for (let i = 0; i < 400; i++) {
      // Past the output window, as typing is.
      await sleep(8);
      const before = t.outputBytes();
      const sent = now();
      const reply = t.write("k");
      await t.until(() => t.outputBytes() > before, 5_000);
      times.push(now() - sent);
      await reply;
      if (i % 60 === 59) await t.write("\r");
    }
    put("echo p50 ms", name, percentile(times, 50));
    put("echo p95 ms", name, percentile(times, 95));
    put("echo p99 ms", name, percentile(times, 99));
    await t.close();
    t.rpc.close();
  },

  async flood(server, token, name) {
    const t = await terminal(server, token, { keep: 4000 });
    const before = sample(server.pid);
    const m = marker();
    let peak = 0;
    const timer = setInterval(() => (peak = Math.max(peak, sample(server.pid).rssMB)), 200);
    const began = now();
    await t.write(`yes 'the quick brown fox jumps over the lazy dog 0123456789' | head -c ${MB * 1048576}; ${m.command}\r`);
    await t.until((s) => s.includes(m.seen), 600_000);
    const seconds = (now() - began) / 1000;
    clearInterval(timer);
    const after = sample(server.pid);
    put(`fast client: ${MB} MB, seconds`, name, seconds);
    put("fast client: MB/s from the shell", name, MB / seconds);
    put("fast client: MB delivered", name, t.outputBytes() / 1048576);
    put("fast client: snapshots after overflow", name, t.snapshots() - 1);
    put("fast client: server CPU s", name, (after.cpuMs - before.cpuMs) / 1000);
    put("fast client: peak RSS MB", name, peak);
    await t.close();
    t.rpc.close();
  },

  async slow(server, token, name) {
    const rpc = await Rpc.connect(server.origin, token);
    // Every acknowledgement is half a second late: the client drains one window per 500 ms.
    const write = (rpc as any).write.bind(rpc);
    (rpc as any).write = (message: any) => (message._tag === "Ack" ? void setTimeout(() => write(message), 500) : write(message));
    const t = await terminal(server, token, { rpc, keep: 4000 });
    const fast = await Rpc.connect(server.origin, token);
    const before = sample(server.pid);
    let peak = before.rssMB;
    const timer = setInterval(() => (peak = Math.max(peak, sample(server.pid).rssMB)), 200);
    const flag = path.join(server.project, "flood-done");
    const began = now();
    await fast.call("terminal.write", { ...t.at, data: `yes 'the quick brown fox jumps over the lazy dog 0123456789' | head -c ${MB * 1048576}; touch flood-done; echo slow-$((40+2))\r` });
    while (!fs.existsSync(flag)) await sleep(100);
    const produced = (now() - began) / 1000;
    let ok = true;
    await t.until((s) => s.includes("slow-42"), 60_000).catch(() => (ok = false));
    const caughtUp = (now() - began) / 1000;
    clearInterval(timer);
    const after = sample(server.pid);
    checks["a slow client ends up with the latest screen"] ??= {};
    checks["a slow client ends up with the latest screen"]![name] = ok;
    put(`slow client: shell finished ${MB} MB after s`, name, produced);
    put("slow client: caught up after s", name, caughtUp);
    put("slow client: MB delivered", name, t.outputBytes() / 1048576);
    put("slow client: snapshots after overflow", name, t.snapshots() - 1);
    put("slow client: server CPU s", name, (after.cpuMs - before.cpuMs) / 1000);
    put("slow client: peak RSS MB", name, peak);
    await t.close();
    rpc.close();
    fast.close();
  },

  async diagnostics(server, token, name) {
    const t = await terminal(server, token);
    await t.write("sleep 321\r");
    await sleep(1500);
    await check("process diagnostics lists the shell's child and can signal it", name, async () => {
      const read = await t.rpc.call("server.getProcessDiagnostics", {});
      const child = read.processes.find((p: any) => /sleep/.test(p.command));
      if (!child) throw new Error(`no sleep among ${read.processes.map((p: any) => p.command).join(",")}`);
      const result = await t.rpc.call("server.signalProcess", { pid: child.pid, startTimeMs: child.startTimeMs, signal: "SIGKILL" });
      if (!result.signaled) throw new Error(JSON.stringify(result));
      const m = marker();
      await t.write(`${m.command}\r`);
      await t.until((s) => s.includes(m.seen));
    });
    await check("signalling the server itself is refused", name, async () => {
      const result = await t.rpc.call("server.signalProcess", { pid: server.pid, startTimeMs: 1, signal: "SIGINT" });
      if (result.signaled) throw new Error("signalled");
    });
    await check("resource telemetry streams samples and keeps history", name, async () => {
      const seen: any[] = [];
      const stream = await t.rpc.subscribe("subscribeResourceTelemetry", {}, () => true, (item) => seen.push(item));
      await sleep(3600);
      stream.interrupt();
      if (seen.length < 3) throw new Error(`${seen.length} snapshots`);
      const last = seen.at(-1);
      if (!last.processes.some((p: any) => p.category === "server" && p.residentBytes > 0)) throw new Error("no server process");
      const history = await t.rpc.call("server.getResourceTelemetryHistory", { windowMs: 60_000, bucketMs: 5_000 });
      if (history.topProcesses.length === 0 || history.buckets.length !== 12) throw new Error(`top ${history.topProcesses.length} buckets ${history.buckets.length}`);
    });
    await check("host resources are plausible", name, async () => {
      const host = await t.rpc.call("server.getHostResources", {});
      if (!(host.cpuCount > 0 && host.totalMemoryBytes > 1e9 && host.availableMemoryBytes > 0 && host.diskTotalBytes > 0)) throw new Error(JSON.stringify(host));
      numbers["host cpuCount"] ??= {};
      numbers["host cpuCount"]![name] = host.cpuCount;
    });
    await check("the config stream carries host pressure", name, async () => {
      let pressure: any;
      const stream = await t.rpc.subscribe(
        "subscribeServerConfig",
        { hostPressure: true },
        (item) => item.type === "hostPressureUpdated",
        (item) => item.type === "hostPressureUpdated" && (pressure = item.payload),
        15_000,
      );
      stream.interrupt();
      if (!pressure.memory || !pressure.disk) throw new Error(JSON.stringify(pressure));
    });
    await t.close();
    t.rpc.close();
  },

  async viewers(server, token, name) {
    const at = { threadId: `v-${randomUUID()}`, terminalId: "term-1" };
    const driver = await Rpc.connect(server.origin, token);
    await driver.call("terminal.open", { ...at, cwd: server.project, cols: 100, rows: 30 });
    await check("viewers: the shared grid", name, async () => {
      const seen: string[] = [];
      const wide = await viewer(server, token, at, { cols: 130, rows: 15 });
      await sleep(500);
      seen.push(`one=${wide.grid()}`);
      const narrow = await viewer(server, token, at, { cols: 54, rows: 40 });
      await sleep(500);
      seen.push(`two=${wide.grid()},${narrow.grid()}`);
      await narrow.rpc.call("terminal.resize", { ...at, cols: 80, rows: 12 });
      await sleep(500);
      seen.push(`resize=${wide.grid()},${narrow.grid()}`);
      // A connection with no attached stream cannot override the viewers.
      await driver.call("terminal.resize", { ...at, cols: 200, rows: 50 });
      await sleep(500);
      seen.push(`outsider=${wide.grid()}`);
      narrow.rpc.close();
      await sleep(1500);
      seen.push(`left=${wide.grid()}`);
      wide.rpc.close();
      await sleep(1500);
      await driver.call("terminal.resize", { ...at, cols: 90, rows: 20 });
      const after = await viewer(server, token, at, { cols: 120, rows: 33 });
      await sleep(500);
      seen.push(`alone=${after.grid()}`);
      after.rpc.close();
      return seen.join(" ");
    });
    driver.close();
  },

  async reply(server, token, name) {
    const first = await Rpc.connect(server.origin, token);
    const second = await Rpc.connect(server.origin, token);
    await check("replies: one viewer answers queries", name, async () => {
      const { at, file } = await recording(server, first);
      const attach = async (rpc: Rpc) => rpc.subscribe("terminal.attach", { ...at, cols: 80, rows: 24 }, (item) => item.type === "snapshot", () => {});
      const one = await attach(first);
      await attach(second);
      const reply = (rpc: Rpc, data: string) => tagOf(rpc.call("terminal.write", { ...at, data, reply: true }));
      const tags = [await reply(first, "[1]"), await reply(second, "[2]"), await tagOf(second.call("terminal.write", { ...at, data: "[typed]" }))];
      const outsider = await Rpc.connect(server.origin, token);
      tags.push(await reply(outsider, "[outsider]"));
      one.interrupt();
      await sleep(1500);
      tags.push(await reply(first, "[1 gone]"), await reply(second, "[2 now]"), await reply(first, "[1 late]"));
      outsider.close();
      return `${tags.join(",")} ${await fileWhen(file, 16)}`;
    });
    first.close();
    second.close();
  },

  async paste(server, token, name) {
    const owner = await Rpc.connect(server.origin, token);
    const other = await Rpc.connect(server.origin, token);
    const begin = "\x1b[200~";
    const end = "\x1b[201~";
    for (const bracketed of [true, false]) {
      const key = bracketed ? "bracketedPaste" : "plainWrite";
      for (const how of ["end", "abort", "quiet", "close"]) {
        await check(`${bracketed ? "bracketed paste" : "plain split write"}: ${how}`, name, async () => {
          const { at, file } = await recording(server, owner);
          const part = (rpc: Rpc, data: string, phase: string) => rpc.call("terminal.write", { ...at, data, [key]: phase });
          const seen: string[] = [];
          seen.push(await tagOf(part(owner, "no start", "continue")), await tagOf(part(owner, "stray", "end")));
          if (bracketed) seen.push(await tagOf(part(owner, "no bracket", "start")));
          seen.push(await tagOf(part(owner, bracketed ? `${begin}one` : "one", "start")));
          seen.push(await tagOf(part(owner, bracketed ? begin : "again", "start")));
          const waiting = other.call("terminal.write", { ...at, data: "[other]" });
          seen.push(await pendingAfter(waiting, 500));
          seen.push(await tagOf(part(other, "intruder", "continue")));
          if (how === "end") {
            if (bracketed) seen.push(await tagOf(part(owner, "no end", "end")));
            seen.push(await tagOf(part(owner, bracketed ? "two\x1b[201" : "two", "continue")));
            seen.push(await tagOf(part(owner, bracketed ? "~" : "three", "end")));
          } else if (how === "abort") {
            seen.push(await tagOf(part(owner, bracketed ? end : "", "abort")));
          } else if (how === "close") {
            seen.push(await tagOf(owner.call("terminal.close", { threadId: at.threadId })));
          }
          const began = now();
          seen.push(await tagOf(waiting));
          if (how === "quiet") seen.push(`after ${Math.round((now() - began) / 1000 / 5) * 5}s`);
          return `${seen.join(",")} ${JSON.stringify(await fileWhen(file, 1, 2_000))}`;
        });
      }
    }
    owner.close();
    other.close();
  },

  async longline(server, token, name) {
    const rpc = await Rpc.connect(server.origin, token);
    const open = async (script?: string) => {
      const at = { threadId: `l-${randomUUID()}`, terminalId: "term-1" };
      let env: Record<string, string> | undefined;
      if (script !== undefined) {
        const file = path.join(server.root, `slow-${++recordings}.sh`);
        fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
        env = { T3CODE_TERMINAL_SHELL: file };
      }
      await rpc.call("terminal.open", { ...at, cwd: server.project, cols: 80, rows: 24, ...(env ? { env } : {}) });
      return at;
    };
    const long = (into: string) => `printf %s ${"x".repeat(6000)} | wc -c > ${into}\r`;
    const counted = async (into: string, ms: number) => (await fileWhen(path.join(server.project, into), 1, ms)).trim();
    await check("a long command typed at once into a starting shell arrives whole", name, async () => {
      const at = await open("sleep 1.5; exec bash");
      const sent = tagOf(rpc.call("terminal.write", { ...at, data: long("a.txt") }));
      await sleep(300);
      const behind = await pendingAfter(rpc.call("terminal.write", { ...at, data: "echo typed > b.txt\r" }), 200);
      return `${await sent},${behind} ${await counted("a.txt", 10_000)} ${await counted("b.txt", 10_000)}`;
    });
    await check("Ctrl+C cancels a held line", name, async () => {
      const at = await open("sleep 2; exec bash");
      const sent = tagOf(rpc.call("terminal.write", { ...at, data: `: ${"x".repeat(6000)}` }));
      await sleep(200);
      const behind = tagOf(rpc.call("terminal.write", { ...at, data: "tail" }));
      await sleep(200);
      const cancel = await tagOf(rpc.call("terminal.write", { ...at, data: "\x03" }));
      return `${await sent},${await behind},${cancel}`;
    });
    await check("a shell that never reads raw refuses a long line", name, async () => {
      const at = await open("exec cat > never.txt");
      const began = now();
      const rpc2 = await Rpc.connect(server.origin, token);
      const sent = tagOf(rpc2.call("terminal.write", { ...at, data: long("c.txt") }, 90_000));
      const result = await Promise.race([sent, sleep(75_000).then(() => "pending")]);
      rpc2.close();
      return `${result} after ${Math.round((now() - began) / 1000 / 10) * 10}s`;
    });
    rpc.close();
  },

  async settle(server, token, name) {
    const rpc = await Rpc.connect(server.origin, token);
    const projectId = `p-${randomUUID()}`;
    const threadId = `s-${randomUUID()}`;
    await check("settling a thread closes idle shells and stopOnSettle actions", name, async () => {
      await rpc.call("projects.mutate", { type: "project.create", commandId: `c-${projectId}`, projectId, title: "Settle", workspaceRoot: server.project });
      await rpc.call("orchestration.dispatchCommand", {
        type: "thread.create", createdBy: "user", creationSource: "web", commandId: `c-${threadId}`, threadId, projectId, title: "Settle",
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
      });
      const summaries = new Map<string, any>();
      const watcher = await Rpc.connect(server.origin, token);
      await watcher.subscribe("subscribeTerminalMetadata", {}, (item) => item.type === "snapshot", (item) => {
        if (item.type === "upsert" && item.terminal.threadId === threadId) summaries.set(item.terminal.terminalId, item.terminal);
        if (item.type === "remove" && item.threadId === threadId) summaries.delete(item.terminalId);
      });
      for (const [terminalId, stopOnSettle, command] of [["idle", false, ""], ["dev-server", false, "sleep 60"], ["action", true, "sleep 60"]] as const) {
        const at = { threadId, terminalId };
        await rpc.call("terminal.open", { ...at, cwd: server.project, cols: 80, rows: 24, stopOnSettle });
        if (command) await rpc.call("terminal.write", { ...at, data: `${command}\r` });
      }
      for (let i = 0; i < 100 && [...summaries.values()].filter((t) => t.hasRunningSubprocess).length < 2; i++) await sleep(100);
      const list = () => [...summaries.keys()].sort().join("+");
      const before = list();
      await rpc.call("orchestration.dispatchCommand", { type: "thread.settle", commandId: `settle-${threadId}`, threadId });
      for (let i = 0; i < 100 && summaries.size > 1; i++) await sleep(100);
      await sleep(500);
      const after = list();
      await rpc.call("orchestration.dispatchCommand", { type: "thread.delete", commandId: `delete-${threadId}`, threadId });
      for (let i = 0; i < 100 && summaries.size > 0; i++) await sleep(100);
      watcher.close();
      return `${before} -> ${after} -> ${list() || "none"}`;
    });
    rpc.close();
  },

  async history(server, token, name) {
    const at = { threadId: "kept-thread", terminalId: "term-2" };
    const open = async (running: Server, access: string) => {
      const rpc = await Rpc.connect(running.origin, access);
      let history = "";
      await rpc.subscribe(
        "terminal.attach",
        { ...at, cwd: running.project, cols: 80, rows: 24 },
        (item) => item.type === "snapshot",
        (item) => (history += item.type === "snapshot" ? item.snapshot.history : (item.data ?? "")),
      );
      return { rpc, history: () => history };
    };
    const first = await open(server, token);
    const m = marker();
    await first.rpc.call("terminal.write", { ...at, data: `printf '\\033[6n\\033[31mkept-é€\\033[0m\\n'; ${m.command}\r` });
    for (let i = 0; i < 200 && !first.history().includes(m.seen); i++) await sleep(50);
    await sleep(600);
    first.rpc.close();
    await server.stop();
    // The same home, first under the same server, then under the other implementation.
    for (const next of [name, name === "blood" ? "ts-bundle" : "blood"]) {
      const again = await start(target(next), 1, { root: server.root });
      await check(`history written by one server replays on the next: ${next === name ? "same" : "other"}`, name, async () => {
        const second = await open(again, await exchange(again.origin, again.credential));
        const text = second.history();
        second.rpc.close();
        if (!text.includes("\x1b[31mkept-é€\x1b[0m") || !text.includes(m.seen)) throw new Error(JSON.stringify(text.slice(-400)));
        if (text.includes("\x1b[6n")) throw new Error("a query was kept");
      });
      await again.stop();
    }
  },

  async idle(server, token, name) {
    const rpc = await Rpc.connect(server.origin, token);
    await sleep(8000);
    const emptyFrom = sample(server.pid);
    await sleep(30_000);
    const empty = sample(server.pid);
    put("no terminals: server CPU ms per 30 s", name, empty.cpuMs - emptyFrom.cpuMs);
    put("no terminals: context switches per s", name, (empty.switches - emptyFrom.switches) / 30);
    const ids: Array<{ threadId: string; terminalId: string }> = [];
    const began = now();
    for (let i = 0; i < 100; i += 10) {
      await Promise.all(
        Array.from({ length: 10 }, async (_, j) => {
          const at = { threadId: `idle-${i + j}`, terminalId: "term-1" };
          await rpc.call("terminal.open", { ...at, cwd: server.project, cols: 80, rows: 24 });
          ids.push(at);
        }),
      );
    }
    put("100 terminals: seconds to open", name, (now() - began) / 1000);
    await sleep(45_000);
    const from = sample(server.pid);
    await sleep(30_000);
    const to = sample(server.pid);
    put("no terminals: server RSS MB", name, empty.rssMB);
    put("100 idle: server RSS MB", name, to.rssMB);
    put("100 idle: server + shells PSS MB", name, to.pssMB + to.childPssMB);
    put("100 idle: server CPU ms per 30 s", name, to.cpuMs - from.cpuMs);
    put("100 idle: context switches per s", name, (to.switches - from.switches) / 30);
    put("100 idle: server threads", name, to.threads);
    const t0 = now();
    for (let i = 0; i < ids.length; i += 10) await Promise.all(ids.slice(i, i + 10).map((at) => rpc.call("terminal.close", { threadId: at.threadId })));
    put("100 terminals: seconds to close", name, (now() - t0) / 1000);
    await sleep(2500);
    checks["closing leaves no shell behind"] ??= {};
    checks["closing leaves no shell behind"]![name] = sample(server.pid).children <= empty.children || `${sample(server.pid).children} children left`;
    rpc.close();
  },
};

for (const name of args.servers.split(",")) {
  for (const scenario of args.only.split(",")) {
    // A source checkout has no prebuilt resource monitor; TypeScript needs one for telemetry.
    const monitor = process.env.T3CODE_RESOURCE_MONITOR_PATH;
    const server = await start(target(name), 1, { env: monitor ? { T3CODE_RESOURCE_MONITOR_PATH: monitor } : {} });
    try {
      const token = await exchange(server.origin, server.credential);
      await scenarios[scenario]!(server, token, name);
    } catch (error) {
      checks[`${scenario} (scenario)`] ??= {};
      checks[`${scenario} (scenario)`]![name] = String(error).slice(0, 700);
    } finally {
      await server.stop();
      removeRoot(server);
    }
    process.stderr.write(`${name}: ${scenario} done\n`);
  }
}
const differences = Object.fromEntries(
  Object.entries(checks).filter(([, by]) => new Set(Object.values(by)).size > 1),
);
const result = { date: new Date().toISOString(), mb: MB, checks, numbers, differences };
if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);
