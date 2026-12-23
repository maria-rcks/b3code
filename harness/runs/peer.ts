// Linked environments between two running servers, in both directions: link with a pairing code, read the
// other's thread over the link, move a thread there with its uncommitted work, pair through the link and
// unlink. Each argument pair is one direction.
//   node runs/peer.ts blood:ts-src ts-src:blood blood:blood
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { type FakeApi, startFakeApi } from "../lib/fakeApi.ts";
import { http, type Rpc } from "../lib/rpc.ts";
import { CHECKOUT, git, removeRoot, type Server, start, target } from "../lib/server.ts";

const REMOTE = "https://example.test/acme/repo.git";
const settings = {
  textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
  enableProviderUpdateChecks: false,
  linkedEnvironmentsEnabled: true,
  providerInstances: {
    devReplay: {
      driver: "acpRegistry",
      displayName: "Replay (dev)",
      config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(CHECKOUT, "apps/server/scripts/dev-replay-agent.ts")] },
    },
  },
};
const replay = { instanceId: "devReplay", model: "todo-list" };

interface Env {
  name: string;
  server: Server;
  token: string;
  rpc: Rpc;
  projectId: string;
  id: string;
}

let failed = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: ${JSON.stringify(detail).slice(0, 900)}`}`);
};

const boot = async (name: string, api: FakeApi): Promise<Env> => {
  const server = await start(target(name), api.port, { settings });
  const { rpc, token } = await session(server);
  const id = (await http(server.origin, "GET", "/.well-known/t3/environment")).body.environmentId as string;
  return { name, server, token, rpc, id, projectId: "" };
};

/** Both projects become clones of one repository, so each knows the other's as the same one. */
const shareRepository = async (from: Env, to: Env) => {
  const bare = path.join(from.server.root, "origin.git");
  git(from.server.root, "init", "-q", "--bare", "-b", "main", bare);
  git(from.server.project, "remote", "add", "origin", bare);
  git(from.server.project, "push", "-q", "origin", "main");
  git(to.server.project, "remote", "add", "origin", bare);
  git(to.server.project, "fetch", "-q", "origin");
  git(to.server.project, "reset", "-q", "--hard", "origin/main");
  for (const env of [from, to]) git(env.server.project, "remote", "set-url", "origin", REMOTE);
  from.projectId = await createProject(from.rpc, from.server.project);
  to.projectId = await createProject(to.rpc, to.server.project);
};

const snapshotOf = async (env: Env, method: string, payload: object) => {
  let snapshot: any;
  let failure: any;
  const { interrupt, done } = env.rpc.request(method, payload, (value: any) => {
    if (value.kind === "snapshot") snapshot = value;
  });
  void done.then((exit) => (failure = exit));
  for (let i = 0; i < 200 && !snapshot && !failure; i++) await sleep(50);
  return { snapshot, failure, stop: interrupt, done };
};

const thread = async (env: Env, text: string) => {
  const threadId = randomUUID();
  const command = (type: string, fields: object) => env.rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
  await command("thread.create", {
    threadId, projectId: env.projectId, title: "Over the link", modelSelection: replay, runtimeMode: "full-access",
    interactionMode: "default", branch: "main", worktreePath: null, createdBy: "user", creationSource: "web",
  });
  await command("message.dispatch", {
    threadId, messageId: randomUUID(), text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
  });
  for (let i = 0; i < 600; i++) {
    const { snapshot, stop } = await snapshotOf(env, "orchestration.subscribeThread", { threadId });
    stop();
    stop();
    if (snapshot?.projection.runs.some((run: any) => run.status === "completed")) return threadId;
    await sleep(200);
  }
  throw new Error(`${env.name}: the turn did not finish`);
};

const attempt = async (env: Env, method: string, payload: object): Promise<{ value?: any; error?: any }> => {
  try {
    return { value: await env.rpc.call(method, payload) };
  } catch (error: any) {
    return { error: error.exit?.cause?.[0]?.error ?? error.message };
  }
};

const rows = (env: Env, table: string, threadId: string): any[] => {
  const db = new DatabaseSync(path.join(env.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return db.prepare(`SELECT payload_json p FROM orchestration_v2_projection_${table} WHERE thread_id = ?`).all(threadId).map((r: any) => JSON.parse(r.p));
  } finally {
    db.close();
  }
};

/** The cards an agent's tools put in its thread: the fake model calls the tool, the user answers. */
const cards = async (here: Env, there: Env) => {
  await reportActivity(here.rpc, here.server.project);
  const threadId = randomUUID();
  await here.rpc.call("orchestration.dispatchCommand", {
    type: "thread.create", commandId: randomUUID(), threadId, projectId: here.projectId, title: "asks", modelSelection, runtimeMode: "full-access",
    interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
  });
  let turns = 0;
  const call = async (tool: string, input: object) => {
    await dispatch(here.rpc, threadId, randomUUID(), `[[tool:mcp__t3-code__${tool}:${Buffer.from(JSON.stringify(input)).toString("base64url")}]]`);
    turns++;
    for (let i = 0; i < 400; i++) {
      const runs = rows(here, "runs", threadId);
      if (runs.length >= turns && runs.every((run) => TERMINAL_RUN.has(run.status))) break;
      await sleep(100);
    }
    return rows(here, "turn_items", threadId).filter((item) => item.type === "dynamic_tool").at(-1);
  };
  const card = (type: string) => rows(here, "turn_items", threadId).find((item) => item.type === type);

  const asked = await call("t3_environment_link", { url: there.server.origin, reason: "to work there" });
  check("an agent's request to link shows a pending card", card("link_request")?.linkStatus === "pending", asked?.output ?? asked);
  const code = (await http(there.server.origin, "POST", "/api/auth/pairing-token", { token: there.token, json: { access: "full-access", purpose: "peer-link" } })).body.credential;
  const answered = await attempt(here, "peerLinks.answerRequest", {
    threadId, turnItemId: card("link_request")?.id, answer: { type: "link", urls: [there.server.origin], access: "full-access", pairingCode: code },
  });
  check("the user's answer links and closes the card", answered.error === undefined && card("link_request")?.linkStatus === "linked", answered.error ?? card("link_request"));
  const again = await attempt(here, "peerLinks.answerRequest", { threadId, turnItemId: card("link_request")?.id, answer: { type: "decline" } });
  check("an answered card is not answered twice", again.error?.reason === "already_answered", again);
  for (let i = 0; i < 100 && rows(here, "runs", threadId).some((run) => !TERMINAL_RUN.has(run.status)); i++) await sleep(100);
  turns = rows(here, "runs", threadId).length;
  const listed = await call("t3_environment_links", {});
  check("the agent sees the link", JSON.stringify(listed?.output ?? "").includes(there.id), listed);
  await call("t3_thread_handoff", { environmentId: there.id });
  check("an agent's request to move shows a card", card("handoff_request")?.handoffStatus === "pending", card("handoff_request"));
  const moved = await attempt(here, "threadHandoff.start", { threadId, environmentId: there.id, turnItemId: card("handoff_request")?.id });
  check("accepting the card moves the thread", moved.value?.state === "departed" || moved.value?.state === "pending", moved);
  let state: string | undefined;
  for (let i = 0; i < 100 && state !== "departed"; i++) {
    await sleep(100);
    state = rows(here, "threads", threadId)[0]?.handoff?.state;
  }
  check("and it departs", state === "departed", state);
};

const direction = async (a: string, b: string, api: FakeApi) => {
  console.log(`\n== ${a} links to ${b}`);
  const here = await boot(a, api);
  const there = await boot(b, api);
  try {
    await shareRepository(here, there);
    const code = (await http(there.server.origin, "POST", "/api/auth/pairing-token", { token: there.token, json: { access: "full-access", purpose: "peer-link" } })).body.credential;
    const wrong = await attempt(here, "peerLinks.link", { url: there.server.origin, pairingCode: "AAAAAAAAAAAA", access: "full-access" });
    check("a wrong pairing code is refused", wrong.error?.reason === "pairing_rejected", wrong);
    const linked = await attempt(here, "peerLinks.link", { url: there.server.origin, pairingCode: code, access: "full-access" });
    check("linked with a pairing code", linked.value?.environmentId === there.id, linked);
    const listed = await attempt(here, "peerLinks.list", {});
    check("listed as reachable", listed.value?.links?.[0]?.status === "reachable", listed);
    const names = await attempt(here, "peerLinks.names", {});
    check("named", names.value?.links?.[0]?.environmentId === there.id, names);

    const remote = await thread(there, "make a todo list");
    const read = await snapshotOf(here, "peerLinks.subscribeThread", { environmentId: there.id, threadId: remote });
    const items = read.snapshot?.projection.visibleTurnItems ?? [];
    check("the linked thread streams here with its items", read.snapshot?.projection.thread.id === remote && items.length > 1, read.failure ?? items.length);
    let live = false;
    const watching = here.rpc.request("peerLinks.subscribeThread", { environmentId: there.id, threadId: remote }, (value: any) => {
      if (value.kind === "event") live = true;
    });
    await sleep(700);
    await there.rpc.call("orchestration.dispatchCommand", { type: "thread.metadata.update", commandId: randomUUID(), threadId: remote, title: "Renamed there" });
    for (let i = 0; i < 100 && !live; i++) await sleep(50);
    check("an event there arrives on the open stream", live);
    watching.interrupt();
    const item = items.at(-1)?.item.id;
    const opened = await attempt(here, "peerLinks.threadItem", { environmentId: there.id, threadId: remote, itemId: item });
    check("one item of it opens", item !== undefined && opened.value?.item?.id === item, opened);
    const badCursor = await attempt(here, "peerLinks.threadHistoryPage", { environmentId: there.id, threadId: remote, cursor: "nonsense" });
    check("a bad history cursor is an error, not a page", badCursor.error?._tag === "PeerLinkThreadReadError", badCursor);
    const missing = await snapshotOf(here, "peerLinks.subscribeThread", { environmentId: there.id, threadId: "no-such-thread" });
    check("a thread that is not there says so", missing.failure?.cause?.[0]?.error?.reason === "thread_not_found", missing.failure);

    const mine = await thread(here, "make a todo list");
    fs.writeFileSync(path.join(here.server.project, "README.md"), "# changed and not committed\n");
    fs.writeFileSync(path.join(here.server.project, "new.txt"), `from ${a}\n`);
    const options = await attempt(here, "threadHandoff.options", { threadId: mine });
    const option = options.value?.options?.[0];
    check("the other machine's project of this repository is offered", option?.projectId === there.projectId, options);
    const moved = await attempt(here, "threadHandoff.start", { threadId: mine, environmentId: there.id });
    check("the thread departed", moved.value?.state === "departed", moved);
    if (moved.value?.state === "departed") {
      const arrived = await snapshotOf(there, "orchestration.subscribeThread", { threadId: moved.value.threadId });
      const projection = arrived.snapshot?.projection;
      check("it arrived with its conversation", projection?.messages.some((m: any) => m.text === "make a todo list"), arrived.failure ?? projection?.messages.length);
      const worktree = projection?.thread.worktreePath;
      const at = (file: string) => (worktree && fs.existsSync(path.join(worktree, file)) ? fs.readFileSync(path.join(worktree, file), "utf8") : null);
      check("with its uncommitted work in a new worktree", at("new.txt") === `from ${a}\n` && at("README.md") === "# changed and not committed\n", { worktree, readme: at("README.md") });
      const again = await attempt(here, "threadHandoff.start", { threadId: mine, environmentId: there.id });
      check("a moved thread does not move again", again.error?.reason === "refused", again);
      const send = await attempt(here, "orchestration.dispatchCommand", {
        type: "message.dispatch", commandId: randomUUID(), threadId: mine, messageId: randomUUID(), text: "still here?", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
      });
      check("and takes no more turns here", send.error !== undefined, send);
    }

    const paired = await attempt(here, "peerLinks.pairClient", { environmentId: there.id });
    check("a client gets a pairing for the linked environment", paired.value?.type === "credential", paired);
    if (paired.value?.type === "credential") {
      const signed = await http(there.server.origin, "POST", "/oauth/token", {
        form: {
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: paired.value.credential,
          subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        },
      });
      check("that pairs there", typeof signed.body.access_token === "string", signed.body);
    }
    const forLink = await attempt(here, "peerLinks.pairLink", { environmentId: there.id, access: "read-only" });
    check("and a code to link another environment there", forLink.value?.type === "credential", forLink);

    const gone = await attempt(here, "peerLinks.unlink", { environmentId: there.id });
    check("unlinked, and ended there", gone.value?.removed === true && gone.value?.endedThere === true, gone);
    const after = await snapshotOf(here, "peerLinks.subscribeThread", { environmentId: there.id, threadId: remote });
    check("after which nothing is read", after.failure?.cause?.[0]?.error?.reason === "unknown_link", after.failure ?? after.snapshot);
    await cards(here, there);
  } finally {
    if (failed) for (const env of [here, there]) fs.writeFileSync(`/tmp/peer-${env === here ? "here" : "there"}-${env.name}.log`, env.server.output());
    for (const env of [here, there]) {
      env.rpc.close();
      await env.server.stop();
      removeRoot(env.server);
    }
  }
};

const api = await startFakeApi();
for (const pair of process.argv.slice(2)) {
  const [a, b] = pair.split(":");
  await direction(a!, b!, api).catch((error) => check(`${pair} ran to the end`, false, String(error?.stack ?? error)));
}
api.stop();
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
