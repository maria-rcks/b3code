// Replay (dev) turns in a project that holds another repository, with files changed while each turn
// runs: what a client then reads as the turn's and the thread's diff, and the snapshots in both
// repositories. With two servers their answers are compared.
//   T3_BLOOD=/tmp/t3-blood node checkpoint-turns.ts blood [ts-src]
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { sleep } from "./lib/clock.ts";
import { createProject, session } from "./lib/client.ts";
import { git, makeRepo, SERVER_DIR, start, target } from "./lib/server.ts";

const names = process.argv.slice(2);
const script = path.join(SERVER_DIR, "scripts/dev-replay-agent.ts");
// Relays the agent's messages one at a time, so a turn is still running when its files are changed:
// a replayed turn can otherwise end before the change, on the faster server.
const slowly =
  "let queue = Promise.resolve(); require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => { queue = queue.then(() => new Promise((done) => setTimeout(() => process.stdout.write(line + String.fromCharCode(10), done), 500))); });";

const settings = {
  providerInstances: {
    devReplay: {
      driver: "acpRegistry",
      displayName: "Replay (dev)",
      config: { source: "local", commandPath: "bash", commandArgs: ["-c", `"${process.execPath}" "${script}" | "${process.execPath}" -e "${slowly}"`] },
    },
  },
};

const answers = async (name: string) => {
  const server = await start(target(name), 9, { settings });
  const log: string[] = [];
  try {
    const project = server.project;
    const clone = makeRepo(path.join(project, "vendor/lib"), { "lib.txt": "one\ntwo\n" });
    fs.writeFileSync(path.join(clone, "wip.txt"), "work in progress\n");
    const { rpc } = await session(server);
    const projectId = await createProject(rpc, project);
    const threadId = randomUUID();
    // Read from the database, so a server without thread subscriptions can be asked too.
    const database = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    const until = async (what: string, query: string, messageId: string) => {
      for (let i = 0; database.prepare(query).get(threadId, messageId) === undefined; i++) {
        if (i > 600) throw new Error(what);
        await sleep(100);
      }
    };
    const run = `orchestration_v2_projection_runs r WHERE r.thread_id = ? AND json_extract(r.payload_json, '$.userMessageId') = ?`;
    /** Changes files once the turn runs, which is after its baseline. */
    const turn = async (messageId: string, change: () => void) => {
      await until("the run never started", `SELECT 1 FROM ${run} AND json_extract(r.payload_json, '$.status') IN ('running', 'waiting', 'completed')`, messageId);
      change();
      await until("the run got no checkpoint", `SELECT 1 FROM ${run} AND json_extract(r.payload_json, '$.checkpointId') IS NOT NULL`, messageId);
    };
    const modelSelection = { instanceId: "devReplay", model: "multi-turn" };
    const first = randomUUID();
    const command = (type: string, fields: object) =>
      rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), threadId, createdBy: "user", creationSource: "web", ...fields });
    const send = (messageId: string, text: string) =>
      command("message.dispatch", { messageId, text, attachments: [], dispatchMode: { type: "start_immediately" } });
    await command("thread.create", {
      projectId,
      title: "checkpoints",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    await send(first, "first");
    await turn(first, () => {
      fs.writeFileSync(path.join(project, "mine.txt"), "mine\n");
      fs.writeFileSync(path.join(clone, "lib.txt"), "one\ntwo\nthree\n");
    });
    const second = randomUUID();
    // The second turn starts from the first one's checkpoint, so its change can be made before it is
    // sent. A replayed turn can end before a change made after its first answer.
    fs.writeFileSync(path.join(project, "mine.txt"), "mine\nmore\n");
    await send(second, "second");
    await turn(second, () => {});
    const clean = (value: unknown) =>
      JSON.stringify(value).replaceAll(threadId, "<thread>").replaceAll(project, "<project>");
    for (const [from, to] of [[0, 1], [1, 2]])
      log.push(clean(await rpc.call("orchestration.getTurnDiff", { threadId, fromTurnCount: from, toTurnCount: to })));
    log.push(clean(await rpc.call("orchestration.getFullThreadDiff", { threadId, toTurnCount: 2 })));
    for (const dir of [project, clone])
      log.push(
        git(dir, "for-each-ref", "--format=%(refname) %(tree)", "refs/t3").replaceAll(/checkpoints\/[^/]+/g, "checkpoints/<scope>"),
      );
  } catch (error) {
    log.push(`FAILED ${error instanceof Error ? error.message : String(error)}`, server.output().slice(-1500));
  } finally {
    await server.stop();
  }
  return log;
};

const all: string[][] = [];
for (const name of names) {
  const log = await answers(name);
  console.log(`== ${name}\n${log.join("\n")}`);
  all.push(log);
}
const same = all.every((log) => JSON.stringify(log) === JSON.stringify(all[0]) && !log.some((line) => line.startsWith("FAILED")));
if (names.length > 1) console.log(same ? "same answers" : "DIFFERENT answers");
process.exit(same ? 0 : 1);
