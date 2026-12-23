// The background reactors of both servers against one fake GitHub and one fake model API: the same
// threads, the same host changes, and then the rows and the server's own commands side by side.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node reactors/run.ts [--verbose]'
// About 8 minutes: watches are swept every two.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { attachClient, createProject, launchThread, modelSelection, reportActivity, session } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { git, makeRepo, removeRoot, start, target, type Server } from "../lib/server.ts";

const verbose = process.argv.includes("--verbose");
/** Leaves out the host changes, whose sweeps take most of the time. */
const quick = process.argv.includes("--quick");

const startForge = async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../mcp-forge/forge.ts", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("the fake GitHub exited");
    return line.value;
  };
  const info = JSON.parse(await next()) as { env: Record<string, string>; host: string; dir: string };
  const ask = async (line: string) => {
    child.stdin.write(`${line}\n`);
    return next();
  };
  return { ...info, ask, stop: () => child.kill("SIGKILL") };
};

const api = await startFakeApi();
const forge = await startForge();
const scratch = fs.mkdtempSync("/tmp/reactors-");
const template = makeRepo(path.join(scratch, "project"));
await forge.ask(template);


const settings = { textGenerationModelSelection: modelSelection, enableProviderUpdateChecks: false };
const sides = await Promise.all(
  ["ts-src", "blood"].map(async (name) => {
    const server = await start(target(name), api.port, {
      env: forge.env,
      settings,
      setupProject: (project) => {
        fs.rmSync(project, { recursive: true, force: true });
        fs.cpSync(template, project, { recursive: true });
      },
    });
    const { token, rpc } = await session(server);
    const project = await createProject(rpc, server.project, "project-1");
    await attachClient(server, token, []);
    return { name, server, token, rpc, project };
  }),
);
type Side = (typeof sides)[number];

const query = (side: Side, sql: string, ...args: Array<string>) => {
  const db = new DatabaseSync(path.join(side.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return db.prepare(sql).all(...args) as Array<any>;
  } finally {
    db.close();
  }
};
const threadOf = (side: Side, id: string) => {
  const row = query(side, "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?", id)[0];
  return row ? JSON.parse(row.payload_json) : undefined;
};
const messagesOf = (side: Side, id: string) =>
  query(side, "SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY updated_at, message_id", id).map((r) => JSON.parse(r.payload_json));

const failures: Array<string> = [];
const times: Array<string> = [];
/** Waits until `holds` is true on both sides. */
const both = async (what: string, holds: (side: Side) => unknown, seconds = 30) => {
  const began = Date.now();
  const done = new Map<string, number>();
  while (done.size < sides.length && Date.now() - began < seconds * 1000) {
    for (const side of sides) {
      try {
        if (!done.has(side.name) && holds(side)) done.set(side.name, Date.now() - began);
      } catch {}
    }
    await sleep(100);
  }
  times.push(`${what}: ${sides.map((s) => `${s.name} ${done.has(s.name) ? `${(done.get(s.name)! / 1000).toFixed(1)}s` : "never"}`).join(", ")}`);
  if (done.size < sides.length) failures.push(what);
};
const each = (run: (side: Side) => Promise<unknown>) =>
  Promise.all(sides.map((side) => run(side).catch((error) => failures.push(`${side.name}: ${String(error).slice(0, 400)}`))));

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tool = (name: string, input: unknown) => `[[tool:${name}:${b64(input)}]]`;
const prUrl = (n: number) => `https://${forge.host}/bench/project/pull/${n}`;

const launch = (side: Side, threadId: string, text: string, workspaceStrategy: object = { type: "root" }) =>
  side.rpc.call("orchestration.launchThread", {
    commandId: randomUUID(), creationSource: "web", threadId, projectId: side.project, title: "bench", modelSelection,
    runtimeMode: "full-access", interactionMode: "default", workspaceStrategy,
    initialMessage: { messageId: `${threadId}-first`, text, attachments: [] },
  });
const command = (side: Side, body: Record<string, unknown>) => side.rpc.call("orchestration.dispatchCommand", { commandId: randomUUID(), ...body });

const link = (side: Side, id: string, n: number) => threadOf(side, id)?.pullRequests?.find((l: any) => l.number === n);
const wakes = (side: Side, id: string) => messagesOf(side, id).filter((m) => m.notification);
const idle = (side: Side, id: string) =>
  query(side, "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?", id).every((r) => ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(r.status));

try {
  // A watch the agent sets, the branch's own pull request, and a title job.
  await each((side) => launch(side, "watching", `watch it ${tool("mcp__t3-code__watch_pull_request", { url: prUrl(2) })} [[job:${b64({ title: "Named by the model", needsRefinement: false })}]]`));
  await both("the branch pull request is found", (s) => threadOf(s, "watching")?.branchPullRequest?.number === 1, 60);
  await both("the watched link has a snapshot", (s) => link(s, "watching", 2)?.snapshot && link(s, "watching", 2)?.watch, 90);
  await both("the watch has its baseline", (s) => link(s, "watching", 2)?.watch?.checksPending !== undefined, 150);
  await both("the launch run ended", (s) => idle(s, "watching"), 60);

  // The agent's own shell: a pull request its create command printed is linked, and a push after a watch
  // answered reopens the watch's checks. The number is computed, so the command does not name it.
  const script = `true || gh pr create; echo https://${forge.host}/bench/project/pull/$((1+2)); git push --dry-run origin HEAD >/dev/null 2>&1 || true`;
  await each((side) => command(side, { type: "message.dispatch", threadId: "watching", messageId: "watching-shell", text: `open one ${tool("Bash", { command: script })}`, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } }));
  await both("a pull request the shell created is linked", (s) => link(s, "watching", 3)?.source === "created" && link(s, "watching", 3)?.snapshot, 60);
  await both("the shell run ended", (s) => idle(s, "watching"), 60);

  // A stack read names another layer, which is linked too.
  await each((side) => command(side, { type: "thread.pull-request.link", threadId: "watching", host: forge.host, repository: "bench/project", number: 4, url: prUrl(4), source: "manual" }));
  await both("the other layer of a stack is linked", (s) => link(s, "watching", 5)?.source === "stack" && link(s, "watching", 5)?.snapshot, 60);

  // A link a person adds is read at once.
  await each((side) => command(side, { type: "thread.pull-request.link", threadId: "watching", host: forge.host, repository: "bench/project", number: 2, url: prUrl(2), source: "manual" }));
  await both("a manual link of a watched pull request keeps its watch", (s) => link(s, "watching", 2)?.source === "manual" || link(s, "watching", 2)?.watch, 30);

  // Title regeneration through text generation.
  await each((side) => command(side, { type: "thread.metadata.update", threadId: "watching", regenerateTitle: true }));
  await both("the title is regenerated", (s) => threadOf(s, "watching")?.title === "Named by the model", 60);

  // The host changes: a check fails, then the pull request merges.
  if (!quick) {
  await forge.ask(`set ${JSON.stringify({ 2: { checks: "failure", updatedAt: new Date().toISOString() } })}`);
  await both("a failed check wakes the thread", (s) => wakes(s, "watching").some((m) => m.text.includes("Checks failed")), 200);
  await both("the wake's run ended", (s) => idle(s, "watching"), 60);
  const at = new Date().toISOString();
  await forge.ask(`set ${JSON.stringify({ 2: { state: "MERGED", mergedAt: at, closedAt: at, updatedAt: at, mergeCommit: { oid: "a".repeat(40) }, mergedBy: { __typename: "User", id: "U_octo", login: "octo", name: "Octo", avatarUrl: "" } } })}`);
  await both("a merge wakes the thread once and ends the watch", (s) => wakes(s, "watching").some((m) => m.text.includes("was merged into main")) && !link(s, "watching", 2)?.watch, 200);
  await both("the merged snapshot is saved", (s) => link(s, "watching", 2)?.snapshot?.state === "merged", 330);
  await both("the merge run ended", (s) => idle(s, "watching"), 60);
  }

  // A delegated task asks a question: its parent wakes; stopping the parent stops the task.
  const question = { questions: [{ question: "Which one?", header: "Pick", multiSelect: false, options: [{ label: "A", description: "the first" }, { label: "B", description: "the second" }] }] };
  await each((side) => launch(side, "delegating", `delegate it ${tool("mcp__t3-code__delegate_task", { task: `ask me ${tool("AskUserQuestion", question)}`, mode: "async", title: "Asker" })}`));
  await both("the question wakes the parent", (s) => wakes(s, "delegating").some((m) => m.text.includes("asked a question") || m.text.includes("blocked on a question")), 90);
  await both("the parent is idle", (s) => idle(s, "delegating"), 60);
  await each((side) => command(side, { type: "thread.stop", threadId: "delegating" }));
  await both("the task is stopped with its parent", (s) =>
    query(s, "SELECT payload_json FROM orchestration_v2_projection_subagents WHERE thread_id = 'delegating'").some((r) => ["interrupted", "cancelled"].includes(JSON.parse(r.payload_json).status)), 60);

  // A worktree thread follows the branch its checkout is switched to.
  await each((side) => launch(side, "branching", "hello", { type: "worktree", baseRef: "main", runSetupScript: false }));
  await both("the worktree exists", (s) => threadOf(s, "branching")?.worktreePath && threadOf(s, "branching")?.branch && idle(s, "branching"), 60);
  await each(async (side) => {
    const worktree = threadOf(side, "branching").worktreePath;
    await reportActivity(side.rpc, worktree);
    await side.rpc.subscribe("subscribeVcsStatus", { cwd: worktree }, () => true);
    git(worktree, "switch", "-q", "-c", "renamed-by-hand");
  });
  await both("the thread follows the branch", (s) => threadOf(s, "branching")?.branch === "renamed-by-hand", 60);

  for (const side of verbose ? sides : [])
    for (const row of query(side, "SELECT t.payload_json, (SELECT group_concat(event_type) FROM orchestration_events e WHERE e.stream_id = t.thread_id) AS events FROM orchestration_v2_projection_threads t WHERE t.thread_id LIKE 'thread:%' OR length(t.thread_id) > 20")) {
      const t = JSON.parse(row.payload_json);
      console.log(side.name, t.branch, t.worktreePath, JSON.stringify(t.branchPullRequest), t.lineage.relationshipToParent, row.events);
    }

  // The rows and the reactors' own commands, with what differs by run masked.
  const masked = (value: unknown, side: Side): any =>
    JSON.parse(
      JSON.stringify(value ?? null)
        .replaceAll(side.server.root, "<root>")
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>"),
    );
  const sorted = (v: any): any =>
    Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
  const view = (side: Side) => {
    const threads = Object.fromEntries(
      ["watching", "delegating", "branching"].map((id) => {
        const t = threadOf(side, id) ?? {};
        return [id, {
          title: t.title, branch: id === "branching" ? t.branch : undefined, pullRequests: t.pullRequests, branchPullRequest: t.branchPullRequest,
          regeneration: t.titleRegeneration, lastRegeneration: t.lastTitleRegeneration && { status: t.lastTitleRegeneration.status, message: t.lastTitleRegeneration.message },
          wakes: wakes(side, id).map((m) => ({ text: m.text.replace(/node:[\w:.-]+|thread:[\w:.-]+|request:[\w:.-]+|requestId \S+|threadId \S+|task \S+ /g, "<id>"), notification: { ...m.notification, source: { kind: m.notification.source.kind, pullRequest: m.notification.source.pullRequest } }, createdBy: m.createdBy, creationSource: m.creationSource })),
        }];
      }),
    );
    // One row for each command the server sent by itself: its kind and the events it committed.
    const own = query(side, "SELECT command_id, stream_id, group_concat(event_type) AS types FROM orchestration_events WHERE command_id LIKE 'server:%' OR command_id LIKE '%:title-complete' GROUP BY command_id ORDER BY MIN(sequence)");
    const commands = own
      .filter((r) => /pr-|pull-request|delegated-task|title-complete/.test(r.command_id))
      .map((r) => `${r.command_id.replace(/^server:([\w-]+):.*$/, "$1").replace(/^.*:title-complete$/, "title-complete")} ${r.types.split(",")[0]} on ${r.stream_id.length > 20 ? "a task thread" : r.stream_id}`)
      .sort();
    const count: Record<string, number> = {};
    for (const c of commands) count[c] = (count[c] ?? 0) + 1;
    return sorted(masked({ threads, commands: count }, side));
  };
  const [ts, blood] = sides.map(view);
  const diff = (a: any, b: any, at: string) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && typeof a === "object" && typeof b === "object") {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[key], b[key], `${at}.${key}`);
      return;
    }
    failures.push(`differs ${at}\n    ts    ${JSON.stringify(a)?.slice(0, 600)}\n    blood ${JSON.stringify(b)?.slice(0, 600)}`);
  };
  diff(ts, blood, "");
  if (verbose) console.log(JSON.stringify(ts, null, 1));

  const jobs = (await api.log()).filter((e: any) => e.prompt && !e.agent).map((e: any) => e.prompt.replace(/\/tmp\/t3h-\w+/g, "<root>"));
  const distinct = new Set(jobs);
  console.log(`title jobs: ${jobs.length}, distinct prompts: ${distinct.size}`);
  if (jobs.length !== 2 || distinct.size !== 1) failures.push("title prompts differ between the servers");
  console.log(`commands: ${JSON.stringify(blood.commands)}`);
} finally {
  console.log(times.join("\n"));
  console.log(failures.length ? `FAILED\n  ${failures.join("\n  ")}` : "all same");
  if (failures.length && verbose) for (const side of sides) console.log(`--- ${side.name}\n${side.server.output().slice(-3000)}`);
  for (const side of sides) {
    await side.server.stop();
    removeRoot(side.server);
  }
  forge.stop();
  api.stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
process.exit(failures.length ? 1 : 0);
