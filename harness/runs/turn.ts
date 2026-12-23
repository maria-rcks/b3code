// First complete turns through a server: launch a thread, let Claude answer from the fake API, send a
// second message. A thread subscription must show each reply arriving and each run ending; then print
// what the server stored.
//   [LAUNCH=1] [REPLAY=showcase] node runs/turn.ts <server> [text] [text...]
// REPLAY=<scenario> runs the turns on the free Replay (dev) provider instead of Claude.
// Creates the thread with `thread.create`; LAUNCH=1 goes through `orchestration.launchThread`.
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, launchThread, modelSelection as claude, reportActivity, session, watchThread } from "../lib/client.ts";
import { now } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { removeRoot, SERVER_DIR, start, target } from "../lib/server.ts";
import { randomUUID } from "node:crypto";

const replay = process.env.REPLAY;
const modelSelection = replay ? { instanceId: "devReplay", model: replay } : claude;
const agent = path.join(SERVER_DIR, "scripts/dev-replay-agent.ts");
const settings = {
  providerInstances: {
    devReplay: {
      driver: "acpRegistry",
      displayName: "Replay (dev)",
      config: { source: "local", commandPath: process.execPath, commandArgs: [agent] },
    },
  },
};
const [name = "blood", ...texts] = process.argv.slice(2);
const messages = texts.length > 0 ? texts : ["hello", "and again"];
const api = await startFakeApi();
const server = await start(target(name), api.port, replay ? { settings } : {});
let failed = false;
try {
  const { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  const file = path.join(server.baseDir, "userdata/statev2.sqlite");
  const rows = (sql: string, ...args: string[]) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare(sql).all(...args) as any[];
    } finally {
      db.close();
    }
  };
  let threadId = "";
  let watch: Awaited<ReturnType<typeof watchThread>> | undefined;
  if (!process.env.LAUNCH) {
    threadId = randomUUID();
    await rpc.call("orchestration.dispatchCommand", {
      type: "thread.create",
      commandId: randomUUID(),
      threadId,
      projectId,
      title: "bench",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  }
  for (const [i, text] of messages.entries()) {
    let messageId: string;
    if (i === 0 && process.env.LAUNCH) ({ threadId, messageId } = await launchThread(rpc, projectId, text));
    else await dispatch(rpc, threadId, (messageId = randomUUID()), text);
    watch ??= await watchThread(rpc, threadId);
    const at = now();
    await watch.runDone(messageId, 30_000);
    console.log(`message ${i + 1}: the subscriber saw the run complete after ${Math.round(now() - at)} ms`);
  }
  for (const r of rows("select payload_json p from orchestration_v2_projection_turn_items where thread_id = ? order by ordinal", threadId)) {
    const item = JSON.parse(r.p);
    console.log(`  ${item.type} ${item.status} ${JSON.stringify(item.text ?? item.title ?? item.message ?? "").slice(0, 200)}`);
  }
  // A slow reply must arrive word by word, not at the end.
  if (!replay) {
  const slow = randomUUID();
  const asked = now();
  await dispatch(rpc, threadId, slow, "[[slow:20:50]]");
  const first = (await watch!.wordAt(0)) - asked;
  const last = (await watch!.wordAt(19)) - asked;
  await watch!.runDone(slow);
  console.log(`slow reply: first word after ${Math.round(first)} ms, word 20 after ${Math.round(last)} ms`);
  if (last - first < 700) failed = true;
  }
  console.log("fake API", JSON.stringify(await api.stats()));
} catch (error) {
  failed = true;
  console.log("FAILED", String(error));
} finally {
  if (failed) console.log("--- server output\n" + server.output().slice(-5000));
  await server.stop();
  api.stop();
  removeRoot(server);
}
process.exit(failed ? 1 : 0);
