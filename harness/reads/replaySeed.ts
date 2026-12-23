// Threads the reference server makes itself: Replay (dev) turns of every scenario, follow-ups, a
// rewind, a stopped turn, and forks of forks. Two copies of its directory, for the two servers to compare.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { SERVER_DIR, start, target } from "../lib/server.ts";

export const replayRoots = async (name: string, env: Record<string, string>): Promise<string[]> => {
  const server = await start(target(name), 9, {
    env,
    settings: { providerInstances: { devReplay: { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(SERVER_DIR, "scripts/dev-replay-agent.ts")] } } } },
  });
  const { rpc } = await session(server);
  const projectId = await createProject(rpc, server.project);
  const file = path.join(server.baseDir, "userdata/statev2.sqlite");
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), createdBy: "user", creationSource: "web", ...fields });
  const runs = (threadId: string) => db.prepare("SELECT run_id AS id, status, ordinal FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal").all(threadId) as any[];
  const until = async (what: string, test: () => unknown) => {
    for (let waited = 0; !test(); waited += 50) {
      if (waited > 60_000) throw new Error(`seeding: ${what} never happened`);
      await sleep(50);
    }
  };
  const create = async (model: string) => {
    const threadId = randomUUID();
    await command("thread.create", { threadId, projectId, title: model, modelSelection: { instanceId: "devReplay", model }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
    return threadId;
  };
  const send = (threadId: string) => command("message.dispatch", { threadId, messageId: randomUUID(), text: "go on", attachments: [], dispatchMode: { type: "start_immediately" } });
  const turn = async (threadId: string) => {
    const before = runs(threadId).length;
    await send(threadId);
    await until("a turn's end", () => runs(threadId).length > before && runs(threadId).every((r) => TERMINAL_RUN.has(r.status)));
  };
  const made = await Promise.all(["showcase", "todo-list", "command-output", "multi-turn"].map(async (model) => {
    const threadId = await create(model);
    for (let i = 0; i < 3; i++) await turn(threadId);
    return threadId;
  }));
  const attempt = async (what: string, work: Promise<unknown>) => work.catch((error) => console.log(`seeding: ${what}: ${String(error).slice(0, 700)}`));
  // A rewind to the first turn's checkpoint, then another turn on top.
  const rewound = made[0]!;
  const point = db.prepare("SELECT checkpoint_id AS checkpointId, scope_id AS scopeId FROM orchestration_v2_projection_checkpoints WHERE thread_id = ? AND app_run_ordinal = 1 LIMIT 1").get(rewound) as any;
  const fork = async (sourceThreadId: string, sourcePoint: object, more = {}) => {
    const targetThreadId = randomUUID();
    await attempt("fork", command("thread.fork", { sourceThreadId, targetThreadId, sourcePoint, ...more }));
    return targetThreadId;
  };
  const first = await fork(rewound, { type: "latest_stable" });
  await fork(rewound, { type: "run", runId: runs(rewound)[1]!.id });
  if (point) {
    await attempt("rewind", command("checkpoint.rollback", { threadId: rewound, restoreFiles: false, ...point }));
    await sleep(1_500);
    await turn(rewound);
  }
  await attempt("fork's turn", turn(first));
  await fork(first, { type: "latest_stable" });
  await fork(made[1]!, { type: "latest_stable" }, { sideChat: true });
  // A stop in the middle. Nothing waits behind it: a queued turn would start again with each server.
  const stopped = await create("showcase");
  await send(stopped);
  await until("a start", () => runs(stopped).some((r) => r.status === "running"));
  await attempt("stop", command("run.interrupt", { threadId: stopped, runId: runs(stopped)[0]!.id }));
  await sleep(3_000);
  db.close();
  rpc.close();
  await server.stop();
  // One restart settles what is left, so both copies start from rest.
  const again = await start(target(name), 9, { root: server.root, env });
  const settled = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  await until("rest", () => (settled.prepare("SELECT status FROM orchestration_v2_projection_runs").all() as any[]).every((r) => TERMINAL_RUN.has(r.status)));
  settled.close();
  await sleep(3_000);
  await again.stop();
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
  fs.cpSync(server.root, copy, { recursive: true });
  return [server.root, copy];
};
