// Which threads of a quiet server use CPU or wake up, at rest and with N open sessions.
//   [GDB=1] node runs/idle.ts <server> [sessions] [seconds]
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";

import { attachClient, createProject, launchThread, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const [name = "blood", sessions = "0", seconds = "5"] = process.argv.slice(2);
const read = (pid: number) => {
  const out = new Map<string, { cpu: number; switches: number; wchan: string }>();
  for (const tid of fs.readdirSync(`/proc/${pid}/task`)) {
    try {
      const f = fs.readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8").split(") ")[1]!.split(" ");
      const s = fs.readFileSync(`/proc/${pid}/task/${tid}/status`, "utf8");
      out.set(tid, { cpu: (Number(f[11]) + Number(f[12])) * 10, switches: Number(/voluntary_ctxt_switches:\s+(\d+)/.exec(s)![1]), wchan: "" });
    } catch {}
  }
  return out;
};
const rss = (pid: number) => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024;
const window = async (pid: number, what: string) => {
  const a = read(pid);
  await sleep(Number(seconds) * 1000);
  const b = read(pid);
  const rows = [...b].map(([tid, x]) => ({ tid, cpu: x.cpu - (a.get(tid)?.cpu ?? 0), switches: x.switches - (a.get(tid)?.switches ?? 0) }));
  const cpu = rows.reduce((n, r) => n + r.cpu, 0) / (Number(seconds) * 10);
  console.log(`${what}: ${b.size} threads, ${rss(pid).toFixed(0)} MB, ${cpu.toFixed(2)}% CPU, ${(rows.reduce((n, r) => n + r.switches, 0) / Number(seconds)).toFixed(0)} wakeups/s`);
  const busy = rows.filter((r) => r.cpu > 0 || r.switches > 0).sort((x, y) => y.cpu - x.cpu || y.switches - x.switches).slice(0, 14);
  for (const r of busy) console.log(`  thread ${r.tid}: ${r.cpu} ms CPU, ${(r.switches / Number(seconds)).toFixed(1)} wakeups/s`);
  if (process.env.SMAPS) {
    const regions = new Map<string, { n: number; kb: number }>();
    let head = "";
    for (const line of fs.readFileSync(`/proc/${pid}/smaps`, "utf8").split("\n")) {
      const m = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/.exec(line);
      if (m) head = `${m[4] || "anon"} ${m[3]} ${((parseInt(m[2]!, 16) - parseInt(m[1]!, 16)) / 1048576).toFixed(0)}MB`;
      const r = /^Rss:\s+(\d+)/.exec(line);
      if (r) {
        const e = regions.get(head) ?? { n: 0, kb: 0 };
        regions.set(head, { n: e.n + 1, kb: e.kb + Number(r[1]) });
      }
    }
    for (const [h, e] of [...regions].sort((x, y) => y[1].kb - x[1].kb).slice(0, 14)) console.log(`  ${(e.kb / 1024).toFixed(1)} MB in ${e.n} x ${h}`);
  }
  if (process.env.GDB) {
    const args = ["gdb", "-p", `${pid}`, "-batch"];
    for (const r of busy) args.push("-ex", `python [t.switch() for t in gdb.selected_inferior().threads() if t.ptid[1] == ${r.tid}]`, "-ex", "bt 14");
    console.log(spawnSync("sudo", args, { encoding: "utf8" }).stdout.split("\n").filter((l) => /^#|^Thread|^\[Switching/.test(l)).map((l) => l.slice(0, 170)).join("\n"));
  }
};
const api = await startFakeApi();
const server = await start(target(name), api.port, { env: process.env.SERVER_ENV ? JSON.parse(process.env.SERVER_ENV) : {} });
try {
  await sleep(1500);
  await window(server.pid, "no client");
  const { rpc, token } = await session(server);
  const projectId = await createProject(rpc, server.project);
  await attachClient(server, token, []);
  await window(server.pid, "a client attached");
  for (let i = 0; i < Number(sessions); i++) {
    const { threadId, messageId } = await launchThread(rpc, projectId, "hello");
    await (await watchThread(rpc, threadId)).runDone(messageId);
  }
  if (Number(sessions) > 0) {
    await sleep(5000);
    await window(server.pid, `${sessions} quiet sessions`);
  }
} finally {
  await server.stop();
  api.stop();
  removeRoot(server);
}
