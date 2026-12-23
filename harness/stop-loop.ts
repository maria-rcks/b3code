// Start, a running turn, an open terminal, a text generation request, SIGTERM; many times over. Every
// run that takes longer than the limit keeps the server's log and what its threads waited on.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node stop-loop.ts [server] [--runs 200] [--lanes 4] [--limit 5000] [--keep ~/stops]'
// `--hung` stops a server while a status probe waits on a `claude` that never answers: at `--version`,
// at `auth status`, at the probe's session, or deaf to SIGTERM with a child of its own holding its output.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { createProject, modelSelection, reportActivity, session } from "./lib/client.ts";
import { sleep } from "./lib/clock.ts";
import { startFakeApi } from "./lib/fakeApi.ts";
import { descendants } from "./lib/proc.ts";
import { git, removeRoot, start, target } from "./lib/server.ts";

const args = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "200" },
    lanes: { type: "string", default: "4" },
    limit: { type: "string", default: "5000" },
    keep: { type: "string", default: path.join(os.homedir(), "stops") },
    hung: { type: "boolean", default: false },
  },
});
const name = args.positionals[0] ?? "blood";
const runs = Number(args.values.runs);
const limit = Number(args.values.limit);
const keep = args.values.keep;
fs.mkdirSync(keep, { recursive: true });
const api = await startFakeApi();

const read = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
/** `Z` counts as gone: the harness is the parent and may not have collected it yet. */
const alive = (pid: number) => {
  const stat = read(`/proc/${pid}/stat`);
  return stat !== "" && !/\) Z /.test(stat);
};
const threads = (pid: number) => {
  let out = "";
  try {
    for (const tid of fs.readdirSync(`/proc/${pid}/task`)) {
      const at = `/proc/${pid}/task/${tid}`;
      out += `${tid} ${read(`${at}/comm`).trim()} ${read(`${at}/wchan`)} ${read(`${at}/syscall`).split(" ")[0]}\n`;
    }
  } catch {}
  const stacks = spawnSync("sudo", ["-n", "gdb", "-p", `${pid}`, "-batch", "-ex", "thread apply all bt 12"], { encoding: "utf8", timeout: 60_000 });
  return `${out}\n${stacks.stdout ?? ""}${stacks.stderr ?? ""}`;
};

const times: number[] = [];
const phases = new Map<string, number>();
let next = 0;
let slow = 0;
let failed = 0;

const ANSWERS = `case "$*" in *--version*) echo "2.1.300 (Claude Code)"; exit;; *"auth status"*) echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit;; esac`;
const HANGS: Record<string, string> = {
  version: `exec sleep 61`,
  auth: `case "$*" in *--version*) echo "2.1.300 (Claude Code)";; *) exec sleep 61;; esac`,
  session: `${ANSWERS}\nexec sleep 61`,
  deaf: `${ANSWERS}\ntrap "" TERM INT HUP PIPE; sleep 61 & wait`,
};
const hung = (mode: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-hung-"));
  fs.writeFileSync(path.join(dir, "claude"), `#!/bin/sh\n${HANGS[mode]}\n`, { mode: 0o755 });
  return dir;
};

const stopProbing = async (index: number) => {
  const mode = Object.keys(HANGS)[index % Object.keys(HANGS).length]!;
  const dir = hung(mode);
  const server = await start(target(name), api.port, { env: { PATH: `${dir}:${process.env.PATH}` } });
  // Half of them have a client waiting on a check of its own, which runs on a request's thread.
  const asked = Math.floor(index / Object.keys(HANGS).length) % 2 === 1;
  if (asked) {
    const { rpc } = await session(server);
    rpc.request("server.refreshProviders", {}, () => {});
  }
  await sleep(200 + Math.random() * 3000);
  const phase = `hung ${mode}${asked ? ", asked" : ""}`;
  phases.set(phase, (phases.get(phase) ?? 0) + 1);
  await stopped(index, server, phase);
  fs.rmSync(dir, { recursive: true, force: true });
};

const one = async (index: number) => {
  if (args.values.hung) return stopProbing(index);
  const server = await start(target(name), api.port, {
    settings: { textGenerationModelSelection: modelSelection, enableProviderUpdateChecks: false },
  });
  let phase = "connecting";
  let done = false;
  const work = (async () => {
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    const projectId = await createProject(rpc, server.project);
    const threadId = randomUUID();
    const send = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), threadId, ...fields });
    await send("thread.create", { projectId, title: "stop", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
    phase = "turn sent";
    await send("message.dispatch", { messageId: randomUUID(), text: "[[slow:400:50]]", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
    const at = { threadId, terminalId: "term-1" };
    await rpc.call("terminal.open", { ...at, cwd: server.project, cols: 80, rows: 24 });
    await rpc.call("terminal.write", { ...at, data: "sleep 4711 & sleep 4712\r" });
    phase = "terminal open";
    // A commit without a message asks the model for one.
    fs.writeFileSync(path.join(server.project, "dirty.txt"), "x\n");
    git(server.project, "config", "user.name", "stop");
    git(server.project, "config", "user.email", "stop@t3.codes");
    rpc.request("git.runStackedAction", { actionId: randomUUID(), cwd: server.project, action: "commit", featureBranch: false }, () => {});
    phase = "text asked";
  })().catch((error) => {
    if (!done) {
      failed++;
      console.log(`run ${index}: ${String(error).slice(0, 200)}`);
    }
  });
  // Some stops land while the server is still busy starting, others well into the turn.
  const wait = index % 3 === 0 ? Math.random() * 500 : index % 3 === 1 ? Math.random() * 2500 : 2500 + Math.random() * 3000;
  await Promise.race([sleep(wait), index % 3 === 2 ? work.then(() => sleep(Math.random() * 1500)) : new Promise(() => {})]);
  done = true;
  phases.set(phase, (phases.get(phase) ?? 0) + 1);
  await stopped(index, server, phase);
};

/** SIGTERM, the time it takes, and what it leaves. */
const stopped = async (index: number, server: Awaited<ReturnType<typeof start>>, phase: string) => {
  const kids = descendants(server.pid);
  const from = Date.now();
  process.kill(server.pid, "SIGTERM");
  let looked = "";
  while (alive(server.pid) && Date.now() - from < 30_000) {
    await sleep(10);
    if (!looked && Date.now() - from > limit) looked = threads(server.pid);
  }
  const ms = Date.now() - from;
  times.push(ms);
  if (alive(server.pid)) process.kill(server.pid, "SIGKILL");
  if (ms > limit) {
    slow++;
    fs.writeFileSync(path.join(keep, `run-${index}.txt`), `${ms} ms at "${phase}"\n\n${looked}\n\n${read(server.logFile).slice(-20_000)}`);
    console.log(`run ${index}: ${ms} ms at "${phase}"`);
  }
  // An agent's guard outlives the server by up to five seconds.
  for (let i = 0; i < 700 && kids.some(alive); i++) await sleep(10);
  const left = kids.filter(alive);
  if (left.length > 0) {
    console.log(`run ${index}: left ${left.map((pid) => read(`/proc/${pid}/cmdline`).replaceAll("\0", " ").slice(0, 80)).join(" | ")}`);
    for (const pid of left) process.kill(pid, "SIGKILL");
  }
  await server.stop();
  removeRoot(server);
};

await Promise.all(
  Array.from({ length: Number(args.values.lanes) }, async () => {
    while (next < runs) {
      const index = next++;
      await one(index).catch((error) => {
        failed++;
        console.log(`run ${index}: ${String(error).slice(0, 400)}`);
      });
    }
  }),
);
api.stop();
times.sort((a, b) => a - b);
const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
console.log(`${times.length} stops, ${slow} over ${limit} ms, ${failed} failed runs; p50 ${at(0.5)} p90 ${at(0.9)} p99 ${at(0.99)} max ${times.at(-1)} ms`);
console.log(`stopped at: ${[...phases].map(([p, n]) => `${p} ${n}`).join(", ")}`);
process.exit(0);
