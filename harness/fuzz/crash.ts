// What a server that dies leaves behind: commands are acknowledged while an agent works, the process ends at a random
// moment, and the next one starts on the same folder. Nothing acknowledged may be missing, and no agent may stay.
//   T3_BLOOD=<binary> node fuzz/crash.ts [--rounds 10]
//   CRASH=<older binary with a trap in its bearer check> ... # ends it by a real trap instead of SIGKILL
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, session } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { descendants } from "../lib/proc.ts";
import { removeRoot, SERVER_DIR, start, target } from "../lib/server.ts";
import { sendRaw } from "./raw.ts";
import { Rng } from "./wild.ts";

const rounds = Number(process.argv[process.argv.indexOf("--rounds") + 1] || 10);
const old = process.env.CRASH;
const alive = (pid: number) => {
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]![0] !== "Z";
  } catch {
    return false;
  }
};
let bad = 0;
let acknowledged = 0;
let agentsSeen = 0;
for (let round = 1; round <= rounds; round++) {
  const r = new Rng(round);
  const settings = (home: string) => {
    // An agent that does not end when its input closes.
    const agent = path.join(home, "agent.sh");
    fs.writeFileSync(agent, `#!/bin/sh\ntrap '' HUP PIPE\n"${process.execPath}" "${path.join(SERVER_DIR, "scripts/dev-replay-agent.ts")}"\nsleep 1000\n`, { mode: 0o755 });
    return { providerInstances: { devReplay: { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: agent, commandArgs: [] } } } };
  };
  const first = await start(target(old ? `blood@${old}` : "blood"), 9, { setupHome: (home) => fs.writeFileSync(path.join(home, "../base/settings"), JSON.stringify(settings(home))), env: {} });
  fs.copyFileSync(path.join(first.baseDir, "settings"), path.join(first.baseDir, "userdata/settings.json"));
  await sleep(400);
  const { rpc } = await session(first);
  const projectId = await createProject(rpc, first.project);
  const threadId = randomUUID();
  const send = (type: string, fields: object) => {
    const commandId = randomUUID();
    return rpc.call("orchestration.dispatchCommand", { type, commandId, createdBy: "user", creationSource: "web", ...fields }, 8000).then(() => commandId);
  };
  await send("thread.create", { threadId, projectId, title: "t", modelSelection: { instanceId: "devReplay", model: "showcase" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
  await send("message.dispatch", { threadId, messageId: randomUUID(), text: "go", attachments: [], dispatchMode: { type: "start_immediately" } });
  const acks: string[] = [];
  let going = true;
  const writers = Array.from({ length: 6 }, async (_, w) => {
    for (let i = 0; going; i++) await send("thread.metadata.update", { threadId, title: `é ${w} ${i}` }).then((id) => acks.push(id), () => sleep(20));
  });
  await sleep(700 + r.int(1500));
  const agents = descendants(first.pid);
  agentsSeen += agents.length;
  if (old) await sendRaw(first.port, Buffer.from("GET /api/links/thread/item HTTP/1.1\r\nHost: x\r\nAuthorization: Beare日x\r\n\r\n"));
  else process.kill(first.pid, "SIGKILL");
  for (let i = 0; i < 100 && alive(first.pid); i++) await sleep(20);
  going = false;
  const died = !alive(first.pid);
  rpc.close();
  await Promise.all(writers);
  const left = agents.filter(alive);
  let second: Awaited<ReturnType<typeof start>> | undefined;
  for (const since = Date.now(); second === undefined; ) {
    // Who still has the ownership lock open, should the next start be refused.
    const holders = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p) && (() => {
      try {
        return fs.readdirSync(`/proc/${p}/fd`).some((f) => fs.readlinkSync(`/proc/${p}/fd/${f}`).startsWith(`${first.baseDir}/userdata/server-owner`));
      } catch {
        return false;
      }
    })());
    second = await start(target("blood"), 9, { root: first.root, waitForToken: false }).catch((error) => {
      console.log(`     refused ${Date.now() - since} ms after the crash, lock open in ${holders.map((p) => `${p} ${fs.readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ").slice(0, 80)}`).join("; ") || "nobody"}: ${String(error.message).slice(0, 120)}`);
      if (Date.now() - since > 20_000) throw error;
      return undefined;
    });
  }
  const from = Date.now();
  while (left.some(alive) && Date.now() - from < 30_000) await sleep(100);
  const gone = Date.now() - from;
  await sleep(Math.max(0, 3500 - gone));
  const db = new DatabaseSync(path.join(first.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  const has = db.prepare("SELECT count(*) AS n FROM orchestration_command_receipts WHERE command_id = ?");
  const missing = acks.filter((id) => (has.get(id) as any).n === 0).length;
  const integrity = (db.prepare("PRAGMA integrity_check").get() as any).integrity_check;
  const runs = (db.prepare("SELECT status FROM orchestration_v2_projection_runs").all() as any[]).map((x) => x.status).join(",");
  db.close();
  const stay = left.filter(alive);
  acknowledged += acks.length;
  const ok = died && missing === 0 && integrity === "ok" && stay.length === 0 && acks.length > 0;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} round ${round}: died ${died}, ${acks.length} acknowledged, ${missing} missing, integrity ${integrity}, agents ${agents.length} at the crash, ${left.length} after it, ${stay.length} after the next start (${(gone / 1000).toFixed(1)} s), runs ${runs}`);
  await second.stop();
  for (const pid of stay) if (alive(pid)) process.kill(pid, "SIGKILL");
  removeRoot(first);
}
console.log(`${rounds} crashes, ${acknowledged} acknowledged commands, ${agentsSeen} agent processes, ${bad} rounds wrong`);
process.exit(bad ? 1 : 0);
