// Status latency and server CPU on a repository with 50,000 tracked files, Blood against TypeScript.
//   harness/run.sh <vm> 'T3_BLOOD=/tmp/t3-blood node bench/vcs.ts ts-bundle blood'
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { session } from "../lib/client.ts";
import { sample } from "../lib/proc.ts";
import { git, makeRepo, removeRoot, start, target } from "../lib/server.ts";

const FILES = 50_000;
const ROUNDS = 15;

const repo = path.join(os.tmpdir(), "t3-vcs-50k");
if (!fs.existsSync(path.join(repo, ".git"))) {
  const files: Record<string, string> = {};
  for (let i = 0; i < FILES; i++) files[`d${i % 500}/f${i}.txt`] = `file ${i}\n`;
  makeRepo(repo, files);
}
const reset = () => {
  git(repo, "checkout", "-q", "--", ".");
  git(repo, "clean", "-qfd");
  git(repo, "status", "--porcelain");
};

const states: Record<string, () => void> = {
  clean: () => {},
  "100 modified, 1000 untracked": () => {
    for (let i = 0; i < 100; i++) fs.appendFileSync(path.join(repo, `d${i}/f${i}.txt`), "changed\n");
    fs.mkdirSync(path.join(repo, "d0/new"), { recursive: true });
    for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(repo, `d0/new/u${i}`), "u\n");
  },
  "40000 untracked in one new tree": () => {
    for (let d = 0; d < 400; d++) {
      fs.mkdirSync(path.join(repo, `huge/${d}`), { recursive: true });
      for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(repo, `huge/${d}/u${i}`), "u\n");
    }
  },
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

const results: Record<string, Record<string, string>> = {};
for (const name of process.argv.slice(2)) {
  reset();
  const server = await start(target(name), 1);
  const { rpc } = await session(server);
  const out: Record<string, string> = (results[name] = {});
  const measure = async (label: string, method: string, payload: unknown) => {
    await rpc.call(method, payload, 120_000);
    const before = sample(server.pid);
    const times: number[] = [];
    let answer: any;
    for (let i = 0; i < ROUNDS; i++) {
      const at = performance.now();
      answer = await rpc.call(method, payload, 120_000);
      times.push(performance.now() - at);
    }
    const after = sample(server.pid);
    const own = (after.cpuMs - before.cpuMs) / ROUNDS;
    const git = (after.childCpuMs - before.childCpuMs) / ROUNDS;
    out[label] = `${median(times).toFixed(0)} ms, server ${own.toFixed(1)} ms CPU, git ${git.toFixed(0)} ms CPU per call`;
    return answer;
  };
  for (const [state, make] of Object.entries(states)) {
    reset();
    make();
    const local = await measure(`local status, ${state}`, "vcs.refreshStatus", { cwd: repo, localOnly: true });
    out[`  answer, ${state}`] = `${local.workingTree.files.length} files, +${local.workingTree.insertions}, branch ${JSON.stringify(local.branchChanges ?? null)}`;
  }
  reset();
  await measure("full status, clean", "vcs.refreshStatus", { cwd: repo });
  await measure("list refs", "vcs.listRefs", { cwd: repo });
  // What watching costs when nothing happens, against the same server before it watched.
  await new Promise((r) => setTimeout(r, 3000));
  const quiet = sample(server.pid);
  await new Promise((r) => setTimeout(r, 30_000));
  const quieted = sample(server.pid);
  out["idle without a subscriber, 30 s"] = `server ${quieted.cpuMs - quiet.cpuMs} ms CPU`;
  await rpc.subscribe("subscribeVcsStatus", { cwd: repo }, () => true);
  await new Promise((r) => setTimeout(r, 3000));
  const before = sample(server.pid);
  await new Promise((r) => setTimeout(r, 30_000));
  const after = sample(server.pid);
  out["idle with one status subscriber, 30 s"] = `server ${after.cpuMs - before.cpuMs} ms CPU, git ${after.childCpuMs - before.childCpuMs} ms CPU, RSS ${after.rssMB.toFixed(0)} MB`;
  await server.stop();
  removeRoot(server);
}
reset();
console.log(JSON.stringify(results, null, 2));
process.exit(0);
