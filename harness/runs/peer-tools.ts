// Agent tools on a linked environment: a real Claude turn here (fake API) calls delegate_task and the
// t3_thread_* and t3_project_* tools with the other server's environmentId. What each call answered and
// what both servers recorded is compared with the same steps between two TypeScript servers.
//   node runs/peer-tools.ts ts-src:ts-src blood:ts-src ts-src:blood blood:blood [--only text]
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { type FakeApi, startFakeApi } from "../lib/fakeApi.ts";
import { http, type Rpc } from "../lib/rpc.ts";
import { git, removeRoot, type Server, start, target } from "../lib/server.ts";

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv.splice(argv.indexOf("--only"), 2)[1]! : "";
const REMOTE = "https://example.test/acme/repo.git";
const settings = { textGenerationModelSelection: modelSelection, enableProviderUpdateChecks: false, linkedEnvironmentsEnabled: true };

interface Env {
  server: Server;
  token: string;
  rpc: Rpc;
  projectId: string;
  id: string;
}

const boot = async (name: string, api: FakeApi): Promise<Env> => {
  const server = await start(target(name), api.port, { settings });
  const { rpc, token } = await session(server);
  const id = (await http(server.origin, "GET", "/.well-known/t3/environment")).body.environmentId as string;
  return { server, token, rpc, id, projectId: "" };
};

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

const rows = (env: Env, table: string, threadId: string): any[] => {
  const db = new DatabaseSync(path.join(env.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return db.prepare(`SELECT payload_json p FROM orchestration_v2_projection_${table} WHERE thread_id = ?`).all(threadId).map((r: any) => JSON.parse(r.p));
  } finally {
    db.close();
  }
};

const link = async (here: Env, there: Env, access: string) => {
  const code = (await http(there.server.origin, "POST", "/api/auth/pairing-token", { token: there.token, json: { access, purpose: "peer-link" } })).body.credential;
  await here.rpc.call("peerLinks.link", { url: there.server.origin, pairingCode: code, access });
};

/** The fields that differ from run to run, and names of this run's folders. */
const settle = (value: unknown, ids: Array<[string, string]>) => {
  let text = JSON.stringify(value) ?? "null";
  for (const [id, name] of ids) if (id) text = text.replaceAll(id, name);
  return text
    .replace(/(\/tmp\/|-tmp-)t3h-[A-Za-z0-9]+/g, "<root>")
    .replace(/msg_bench_\d+/g, "msg_bench_<n>")
    .replace(/127\.0\.0\.1:\d+/g, "<origin>")
    .replace(/[0-9a-f]{64}/g, "<hash>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/(\d{4}-\d\d-\d\dT[\d:.]+Z)/g, "<time>")
    .replace(/"(sequence|position|nextPosition|itemCount|totalItems|updatedAt|revision)":\d+/g, '"$1":<n>');
};

const observe = async (pair: string, api: FakeApi) => {
  const [a, b] = pair.split(":") as [string, string];
  const seen: Record<string, string> = {};
  const here = await boot(a, api);
  const there = await boot(b, api);
  const ids: Array<[string, string]> = [];
  try {
    await shareRepository(here, there);
    await link(here, there, "full-access");
    await reportActivity(here.rpc, here.server.project);
    ids.push([here.id, "<here>"], [there.id, "<there>"], [here.projectId, "<hereProject>"], [there.projectId, "<thereProject>"]);

    const newThread = async (runtimeMode: string) => {
      const threadId = randomUUID();
      await here.rpc.call("orchestration.dispatchCommand", {
        type: "thread.create", commandId: randomUUID(), threadId, projectId: here.projectId, title: "asks", modelSelection, runtimeMode,
        interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
      });
      return threadId;
    };
    const idle = async (env: Env, threadId: string, count = 1) => {
      for (let i = 0; i < 600; i++) {
        const runs = rows(env, "runs", threadId);
        if (runs.length >= count && runs.every((run) => TERMINAL_RUN.has(run.status))) return;
        await sleep(100);
      }
    };
    /** One turn of `threadId` that calls `tool`; answers what the timeline stored of the call. */
    const call = async (threadId: string, tool: string, input: object) => {
      const items = rows(here, "turn_items", threadId).filter((i) => i.type === "dynamic_tool").length;
      await idle(here, threadId, rows(here, "runs", threadId).length);
      await dispatch(here.rpc, threadId, randomUUID(), `[[tool:mcp__t3-code__${tool}:${Buffer.from(JSON.stringify(input)).toString("base64url")}]]`);
      for (let i = 0; i < 600; i++) {
        const found = rows(here, "turn_items", threadId).filter((i) => i.type === "dynamic_tool").sort((x, y) => x.ordinal - y.ordinal);
        if (found.length > items && found.at(-1)!.output !== undefined) {
          await idle(here, threadId, 1);
          const output = found.at(-1)!.output;
          return output?.structuredContent ?? output?.content ?? output;
        }
        await sleep(100);
      }
      return "no answer";
    };
    const note = (label: string, value: unknown) => {
      seen[label] = settle(value, ids);
      if (process.env.LIVE) console.log(`${pair} ${label}: ${seen[label]!.slice(0, 300)}`);
    };
    const step = async (label: string, run: () => Promise<unknown>) => {
      if (only && !label.includes(only)) return;
      try {
        note(label, await run());
      } catch (error: any) {
        note(label, { failed: String(error?.message ?? error).slice(0, 300) });
      }
    };
    const main = await newThread("full-access");
    ids.push([main, "<main>"]);
    const env = { environmentId: there.id };

    await step("orchestrator_capabilities", async () => {
      const out: any = await call(main, "orchestrator_capabilities", env);
      return { caller: out?.providers?.map((p: any) => [p.providerInstanceId, p.canRunChildTask]), features: out?.features, raw: out?.providers ? undefined : out };
    });
    await step("t3_project_list", () => call(main, "t3_project_list", env));
    await step("t3_project_read", () => call(main, "t3_project_read", { ...env, projectId: there.projectId }));
    await step("t3_project_read: unknown", () => call(main, "t3_project_read", { ...env, projectId: "nope" }));
    await step("t3_project_update", () => call(main, "t3_project_update", { ...env, projectId: there.projectId, title: "Renamed from here" }));
    let launched: any;
    await step("t3_thread_launch", async () => {
      launched = await call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "Over there", message: "Say hello.", clientRequestId: "one" });
      ids.push([launched.threadId, "<launched>"], [launched.runId, "<launchedRun>"]);
      await idle(there, launched.threadId);
      const row = rows(there, "threads", launched.threadId)[0];
      return { launched, createdBy: row?.createdBy, linkOrigin: row?.linkOrigin?.access, delegatedFrom: row?.delegatedFrom ?? null };
    });
    await step("t3_thread_launch: replayed", () => call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "Over there", message: "Say hello.", clientRequestId: "one" }));
    const thread = () => ({ ...env, threadId: launched?.threadId ?? "missing" });
    await step("t3_thread_wait", async () => call(main, "t3_thread_wait", thread()));
    await step("t3_thread_read", () => call(main, "t3_thread_read", thread()));
    await step("t3_thread_read: unknown", () => call(main, "t3_thread_read", { ...env, threadId: "nope" }));
    await step("t3_thread_list", async () => {
      const out: any = await call(main, "t3_thread_list", { ...env, projectId: there.projectId });
      return out?.threads?.map((t: any) => t.title).sort() ?? out;
    });
    await step("t3_thread_search", async () => {
      const out: any = await call(main, "t3_thread_search", { ...env, query: "hello" });
      return out?.results?.map((r: any) => r.title).sort() ?? out;
    });
    await step("t3_thread_update", async () => [await call(main, "t3_thread_update", { ...thread(), action: "rename", title: "Named from here" }), rows(there, "threads", launched.threadId)[0]?.title]);
    await step("t3_thread_send", async () => {
      const out: any = await call(main, "t3_thread_send", { ...thread(), message: "Say more.", clientRequestId: "two" });
      ids.push([out?.messageId, "<sentMessage>"], [out?.runId, "<sentRun>"]);
      await idle(there, launched.threadId, 2);
      const sent = rows(there, "messages", launched.threadId).find((m) => m.text === "Say more.");
      return { out, sender: sent?.sender ?? sent?.linkedSender ?? null };
    });
    await step("t3_thread_configure", () => call(main, "t3_thread_configure", thread()));
    await step("t3_queue", () => call(main, "t3_queue", { ...thread(), action: "list" }));
    await step("t3_thread_interrupt", () => call(main, "t3_thread_interrupt", thread()));
    await step("t3_thread_organize", () => call(main, "t3_thread_organize", { ...thread(), action: "settle" }));
    await step("t3_environment_read", async () => {
      const out: any = await call(main, "t3_environment_read", env);
      return Object.keys(out ?? {}).sort();
    });
    await step("attachments are refused", () => call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "More", message: "x", attachments: [{ type: "upload", uploadId: "u" }] }));
    await step("an unlinked environment", () => call(main, "t3_thread_list", { environmentId: "elsewhere" }));

    const tasks = (threadId: string) =>
      rows(here, "subagents", threadId).map((t) => ({ status: t.status, result: t.result, driver: t.driver, child: t.childThreadId ?? null, title: t.title, stoppedThere: t.remoteChild?.stoppedThere ?? null, label: t.remoteChild?.label !== undefined }));
    const settledTask = async (threadId: string, count: number) => {
      for (let i = 0; i < 900; i++) {
        const found = rows(here, "subagents", threadId);
        if (found.length >= count && found.every((t) => t.result !== null)) return;
        await sleep(100);
      }
    };
    /** Runs woken by a finished task, after the turns that asked. */
    const wakes = (threadId: string) => rows(here, "messages", threadId).filter((m) => m.notification !== undefined && m.notification !== null).map((m) => m.notification.source?.type ?? "other");

    const boss = await newThread("full-access");
    ids.push([boss, "<boss>"]);
    let first: any;
    await step("delegate_task: async", async () => {
      first = await call(boss, "delegate_task", { task: "Count to three.", target: env, clientRequestId: "d1" });
      ids.push([first.taskId, "<task>"], [first.remoteChild?.threadId, "<child>"]);
      await settledTask(boss, 1);
      await sleep(1500);
      await idle(here, boss);
      const row = rows(there, "threads", first.remoteChild.threadId)[0];
      return { first: { ...first, status: first.status === "starting" ? "running" : first.status }, tasks: tasks(boss), wakes: wakes(boss), there: { title: row?.title, delegatedFrom: row?.delegatedFrom, linkOrigin: row?.linkOrigin?.access } };
    });
    await step("task_status: finished", () => call(boss, "task_status", { taskId: first?.taskId ?? "missing" }));
    await step("t3_thread_send: follow-up is a task", async () => {
      const out: any = await call(boss, "t3_thread_send", { environmentId: there.id, threadId: first.remoteChild.threadId, message: "And four.", clientRequestId: "d2" });
      ids.push([out?.messageId, "<followMessage>"], [out?.runId, "<followRun>"], [out?.taskId, "<followTask>"]);
      await settledTask(boss, 2);
      await sleep(1500);
      await idle(here, boss);
      return { out, tasks: tasks(boss) };
    });
    await step("delegate_task: wait", async () => {
      const t = await newThread("full-access");
      const out: any = await call(t, "delegate_task", { task: "Count to two.", target: env, mode: "wait", title: "Counting", role: "test" });
      ids.push([out.taskId, "<waitTask>"], [out.remoteChild?.threadId, "<waitChild>"]);
      return { out, tasks: tasks(t), wakes: wakes(t) };
    });
    await step("delegate_task: cancel", async () => {
      const t = await newThread("full-access");
      const out: any = await call(t, "delegate_task", { task: "Wait. [[slow:600:100]]", target: env });
      ids.push([out.taskId, "<slowTask>"], [out.remoteChild?.threadId, "<slowChild>"]);
      await sleep(1000);
      const cancelled = await call(t, "task_cancel", { taskId: out.taskId });
      await sleep(3000);
      const runs = rows(there, "runs", out.remoteChild.threadId).map((r) => r.status);
      return { cancelled, tasks: tasks(t), runs };
    });
    await step("delegate_task: worktree", () => call(boss, "delegate_task", { task: "x", target: env, isolation: "worktree" }));
    await step("delegate_task: another provider without a model", () => call(boss, "delegate_task", { task: "x", target: { ...env, providerInstanceId: "codex" } }));
    await step("delegate_task: unlinked", () => call(boss, "delegate_task", { task: "x", target: { environmentId: "elsewhere" } }));

    // The tools that had only their refusals compared: a move to a linked environment, and a workflow.
    for (const [label, input] of [["t3_thread_handoff", { ...env, projectId: there.projectId, continuationPrompt: "Go on." }], ["t3_thread_handoff: the user picks", {}]] as const) {
      await step(label, async () => {
        const t = await newThread("full-access");
        const out = await call(t, "t3_thread_handoff", input);
        const card = rows(here, "turn_items", t).find((i) => i.type === "handoff_request");
        return { out, card: card && { status: card.handoffStatus, environmentId: card.environmentId, label: card.label, projectId: card.projectId, prompt: card.continuationPrompt, itemStatus: card.status } };
      });
    }
    await step("t3_workflow_stop: running", async () => {
      const t = await newThread("full-access");
      const script = "export const meta = { name: 'probe', description: 'Waits.' }\nawait agent('Wait. [[slow:900:100]]')\n";
      await dispatch(here.rpc, t, randomUUID(), `[[tool:Workflow:${Buffer.from(JSON.stringify({ script })).toString("base64url")}]]`);
      const workflow = () => rows(here, "subagents", t).find((x) => x.workflow !== undefined && x.workflow !== null);
      for (let i = 0; i < 300 && workflow()?.status !== "running"; i++) await sleep(100);
      const running = workflow();
      if (running === undefined) return { items: rows(here, "turn_items", t).map((i) => [i.type, i.output]) };
      await idle(here, t, 1);
      const out = await call(main, "t3_workflow_stop", { threadId: t, subagentId: running.id });
      for (let i = 0; i < 300 && workflow()?.status === "running"; i++) await sleep(100);
      const again = await call(main, "t3_workflow_stop", { threadId: t, subagentId: running.id });
      return { before: running.status, out, after: workflow()?.status, again };
    });

    // A caller below full access, and a link below it.
    const limited = await newThread("auto-accept-edits");
    await step("limited caller: project update", () => call(limited, "t3_project_update", { ...env, projectId: there.projectId, title: "no" }));
    await step("limited caller: launch above it", () => call(limited, "t3_thread_launch", { ...env, projectId: there.projectId, title: "More", message: "x", runtimeMode: "full-access" }));
    await step("limited caller: a thread above it", () => call(limited, "t3_thread_update", { ...thread(), action: "rename", title: "no" }));
    await step("limited caller: read", async () => {
      const out: any = await call(limited, "t3_thread_read", thread());
      return { title: out?.thread?.title ?? out };
    });
    await here.rpc.call("peerLinks.unlink", { environmentId: there.id });
    await link(here, there, "auto");
    await step("auto link: a mode above it", () => call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "More", message: "x", runtimeMode: "full-access" }));
    await step("auto link: launch inherits it", async () => {
      const out: any = await call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "More", message: "Say hello." });
      ids.push([out.threadId, "<autoThread>"], [out.runId, "<autoRun>"]);
      await idle(there, out.threadId);
      const row = rows(there, "threads", out.threadId ?? "none")[0];
      return { out, runtimeMode: row?.runtimeMode, linkOrigin: row?.linkOrigin?.access };
    });
    await step("auto link: project update", () => call(main, "t3_project_update", { ...env, projectId: there.projectId, title: "no" }));
    await here.rpc.call("peerLinks.unlink", { environmentId: there.id });
    await link(here, there, "read-only");
    await step("read-only link: launch", () => call(main, "t3_thread_launch", { ...env, projectId: there.projectId, title: "More", message: "x" }));
    await step("read-only link: list", async () => {
      const out: any = await call(main, "t3_project_list", env);
      return out?.projects?.length ?? out;
    });
  } finally {
    if (process.env.KEEP) {
      const fs = await import("node:fs");
      fs.writeFileSync("/tmp/peer-tools-here.log", here.server.output());
      fs.writeFileSync("/tmp/peer-tools-there.log", there.server.output());
    }
    for (const e of [here, there]) {
      e.rpc.close();
      await e.server.stop();
      removeRoot(e.server);
    }
  }
  return seen;
};

const api = await startFakeApi();
const results = await Promise.all(argv.map((pair) => observe(pair, api).catch((error) => ({ "ran to the end": String(error?.stack ?? error).slice(0, 600) }) as Record<string, string>)));
api.stop();
let differ = 0;
const reference = results[0]!;
const labels = [...new Set(results.flatMap((r) => Object.keys(r)))];
for (const label of labels) {
  const off = argv.map((_, i) => i).filter((i) => i > 0 && results[i]![label] !== reference[label]);
  if (off.length) differ++;
  // From just before the first byte that differs.
  const want = reference[label] ?? "missing";
  console.log(`${argv.length < 2 ? "seen  " : off.length ? "DIFFER" : "same  "} ${label}: ${off.length ? "" : want.slice(0, 220)}`);
  for (const i of off) {
    const got = results[i]![label] ?? "missing";
    let at = 0;
    while (at < want.length && want[at] === got[at]) at++;
    const cut = (text: string) => text.slice(Math.max(0, at - 100), at + Number(process.env.CUT ?? 500));
    console.log(`       ${argv[0]!.padEnd(14)} ${cut(want)}\n       ${argv[i]!.padEnd(14)} ${cut(got)}`);
  }
}
console.log(`\n${labels.length - differ} of ${labels.length} the same`);
process.exit(differ ? 1 : 0);
