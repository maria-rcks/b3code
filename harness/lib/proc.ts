// Everything here is read from /proc, so a Node server and a native one are measured alike.
import * as fs from "node:fs";

const read = (path: string) => {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const TICK_MS = 10; // USER_HZ is 100 on every Linux we run on.

/** utime, stime, cutime, cstime in ms, and the parent pid. */
const stat = (pid: number) => {
  const text = read(`/proc/${pid}/stat`);
  const f = text.slice(text.lastIndexOf(") ") + 2).split(" ");
  if (f.length < 15) return undefined;
  return {
    ppid: Number(f[1]),
    own: (Number(f[11]) + Number(f[12])) * TICK_MS,
    reaped: (Number(f[13]) + Number(f[14])) * TICK_MS,
  };
};

export const descendants = (root: number): number[] => {
  const byParent = new Map<number, number[]>();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const s = stat(Number(name));
    if (s) byParent.set(s.ppid, [...(byParent.get(s.ppid) ?? []), Number(name)]);
  }
  const out: number[] = [];
  for (let queue = [root]; queue.length > 0; ) {
    for (const child of byParent.get(queue.shift()!) ?? []) {
      out.push(child);
      queue.push(child);
    }
  }
  return out;
};

const kb = (text: string, key: string) =>
  Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);

/** RSS and PSS in MB. */
const memory = (pid: number) => {
  const rollup = read(`/proc/${pid}/smaps_rollup`);
  return { rss: kb(rollup, "Rss") / 1024, pss: kb(rollup, "Pss") / 1024 };
};

/** Summed over live threads; a thread that exited takes its count with it. */
const switches = (pid: number) => {
  let total = 0;
  let threads = 0;
  try {
    for (const task of fs.readdirSync(`/proc/${pid}/task`)) {
      const status = read(`/proc/${pid}/task/${task}/status`);
      total +=
        kb(status, "voluntary_ctxt_switches") + kb(status, "nonvoluntary_ctxt_switches");
      threads++;
    }
  } catch {}
  return { total, threads };
};

export const cpuMs = (pid: number) => stat(pid)?.own ?? 0;

export interface Sample {
  cpuMs: number;
  childCpuMs: number;
  switches: number;
  threads: number;
  rssMB: number;
  pssMB: number;
  childRssMB: number;
  childPssMB: number;
  children: number;
}

export const sample = (pid: number): Sample => {
  const self = stat(pid);
  if (!self) throw new Error(`server process ${pid} is gone`);
  const kids = descendants(pid);
  let childCpu = self.reaped;
  let childRss = 0;
  let childPss = 0;
  for (const kid of kids) {
    const s = stat(kid);
    childCpu += (s?.own ?? 0) + (s?.reaped ?? 0);
    const m = memory(kid);
    childRss += m.rss;
    childPss += m.pss;
  }
  const own = memory(pid);
  const sw = switches(pid);
  return {
    cpuMs: self.own,
    childCpuMs: childCpu,
    switches: sw.total,
    threads: sw.threads,
    rssMB: own.rss,
    pssMB: own.pss,
    childRssMB: childRss,
    childPssMB: childPss,
    children: kids.length,
  };
};
