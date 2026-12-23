// Projects written by one server and read by the other, on the same directory: rows, events, receipts and
// settings. Usage: node parity/projects-cross.ts   (T3_BLOOD names the binary)
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { startFakeApi } from "../lib/fakeApi.ts";
import { Rpc, exchange } from "../lib/rpc.ts";
import { makeRepo, removeRoot, start, target } from "../lib/server.ts";

const api = await startFakeApi();
const names = ["ts-src", "blood"];
let failed = 0;
const same = (what: string, a: unknown, b: unknown) => {
  const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
  if (x !== y) failed++;
  console.log(`${x === y ? "same  " : "DIFFER"} ${what}${x === y ? "" : `\n  ${x}\n  ${y}`}`);
};
const table = (db: DatabaseSync, sql: string) => db.prepare(sql).all();
const scrub = (rows: unknown, root: string) =>
  JSON.parse(JSON.stringify(rows).replaceAll(root, "<root>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<uuid>"));
const byId = (list: any[]) => list.map(({ updatedAt: _u, ...p }) => p).sort((a, b) => (a.id < b.id ? -1 : 1));

const stored: Record<string, unknown> = {};
for (const writer of names) {
  const reader = names.find((n) => n !== writer)!;
  const first = await start(target(writer), api.port);
  const root = first.root;
  try {
    const token = await exchange(first.origin, first.credential);
    const rpc = await Rpc.connect(first.origin, token);
    const call = async (payload: any) => (await rpc.request("projects.mutate", payload).done) as any;
    const dirs = ["one", "two", "gone"].map((n) => makeRepo(path.join(root, n)));
    for (const [i, id] of ["one", "two", "gone"].entries()) await call({ type: "project.create", commandId: `c-${id}`, projectId: id, title: id, workspaceRoot: dirs[i], scripts: [{ id: "t", name: "T", command: "x", icon: "test", runOnWorktreeCreate: true }] });
    await call({ type: "project.update", commandId: "u-1", projectId: "one", title: "renamed", pinned: true, projectIcon: { kind: "monogram", text: "ab", color: "red" }, defaultModelSelection: { instanceId: "codex", model: "gpt-5.5" }, trackFolders: [{ path: dirs[1], name: "two" }] });
    await call({ type: "project.create", commandId: "c-dup", projectId: "dup", title: "dup", workspaceRoot: dirs[0] });
    await call({ type: "project.delete", commandId: "d-1", projectId: "gone" });
    const list = async (origin: string, token: string) => byId(((await (await fetch(`${origin}/api/projects`, { headers: { authorization: `Bearer ${token}` } })).json()) as any).projects.map((p: any) => ({ ...p, repositoryIdentity: null })));
    const mine = await list(first.origin, token);
    rpc.close();
    await first.stop();
    const db = new DatabaseSync(path.join(first.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    stored[writer] = scrub(
      {
        rows: table(db, "SELECT * FROM projection_projects WHERE project_id IN ('one','two','gone','dup') ORDER BY project_id"),
        events: table(db, "SELECT aggregate_kind, stream_id, stream_version, event_type, command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json, application_event_version FROM orchestration_events WHERE aggregate_kind = 'project' AND stream_id IN ('one','two','gone','dup') ORDER BY sequence"),
        receipts: table(db, "SELECT command_id, aggregate_kind, aggregate_id, command_type, status, error FROM orchestration_command_receipts WHERE command_id LIKE '_-%' ORDER BY command_id"),
        overrides: JSON.parse(fs.readFileSync(path.join(first.baseDir, "userdata/settings.json"), "utf8")).projectSettingsOverrides,
      },
      root,
    );
    db.close();

    const second = await start(target(reader), api.port, { root });
    try {
      const next = await exchange(second.origin, second.credential);
      const again = await Rpc.connect(second.origin, next);
      same(`${reader} lists what ${writer} wrote`, mine, await list(second.origin, next));
      const replay: any = await again.request("projects.mutate", { type: "project.create", commandId: "c-dup", projectId: "dup", title: "dup", workspaceRoot: dirs[0] }).done;
      same(`${reader} replays ${writer}'s refusal`, "ProjectConflictError", replay.cause?.[0]?.error?.cause?.name);
      const edit: any = await again.request("projects.mutate", { type: "project.update", commandId: "u-2", projectId: "two", title: `by ${reader}` }).done;
      same(`${reader} changes a project of ${writer}`, `by ${reader}`, edit.value?.title);
      again.close();
    } finally {
      await second.stop();
    }
  } finally {
    await first.stop();
    removeRoot(first);
  }
}
for (const part of ["rows", "events", "receipts", "overrides"]) same(`stored ${part}`, (stored["ts-src"] as any)[part], (stored.blood as any)[part]);

// Threads need a server that creates them: TypeScript does, then each server moves them.
const moved: Record<string, unknown> = {};
for (const mover of names) {
  const first = await start(target("ts-src"), api.port);
  const root = first.root;
  try {
    let token = await exchange(first.origin, first.credential);
    let rpc = await Rpc.connect(first.origin, token);
    const dirs = Object.fromEntries(["one", "two", "gone", "free"].map((n) => [n, fs.realpathSync(makeRepo(path.join(root, n)))]));
    for (const id of ["one", "two", "gone"]) await rpc.call("projects.mutate", { type: "project.create", commandId: `c-${id}`, projectId: id, title: id, workspaceRoot: dirs[id] });
    for (const [threadId, projectId] of [["m1", "one"], ["m2", "one"], ["g1", "gone"], ["g2", "gone"], ["d1", "two"], ["d2", "two"]])
      await rpc.call("orchestration.dispatchCommand", { type: "thread.create", commandId: `t-${threadId}`, threadId, projectId, title: `Thread ${threadId}`, createdBy: "user", creationSource: "web", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
    rpc.close();
    await first.stop();

    const second = await start(target(mover), api.port, { root });
    try {
      token = await exchange(second.origin, second.credential);
      rpc = await Rpc.connect(second.origin, token);
      const log: unknown[] = [];
      const ask = async (label: string, method: string, payload: unknown) => {
        const exit: any = await rpc.request(method, payload).done;
        log.push([label, exit._tag === "Success" ? exit.value : (exit.cause?.[0]?.error ?? exit.cause)]);
        return exit.value;
      };
      const move = (label: string, threadId: string, to: object) => ask(label, "threads.moveWorkspace", { threadId, target: to });
      await move("to a folder", "m1", { type: "directory", path: dirs.free });
      await move("to a missing folder", "m1", { type: "directory", path: `${dirs.free}/nope` });
      await move("to another project", "m1", { type: "project", projectId: "two" });
      await move("to a missing project", "m1", { type: "project", projectId: "nope" });
      await move("project folder is there", "m2", { type: "project-directory", path: dirs.free });
      const scratch = await move("to scratch", "m1", { type: "scratch" });
      await move("to scratch again", "m1", { type: "scratch" });
      await move("back out, then its folder as a second thread", "m2", { type: "directory", path: scratch?.cwd ?? "/nope" });
      const promoted = await ask("promote", "projects.createFromThread", { threadId: "m1" });
      await ask("promote again", "projects.createFromThread", { threadId: "m1" });
      await ask("promote a project's thread", "projects.createFromThread", { threadId: "d1" });
      fs.rmSync(dirs.gone, { recursive: true });
      await move("repair the project's folder", "g1", { type: "project-directory", path: dirs.free });
      await ask("delete with threads", "projects.mutate", { type: "project.delete", commandId: "x1", projectId: "two" });
      await ask("delete with threads, forced", "projects.mutate", { type: "project.delete", commandId: "x2", projectId: "two", force: true });
      rpc.close();
      await second.stop();
      const db = new DatabaseSync(path.join(first.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
      const threads = table(db, "SELECT thread_id, project_id, json_extract(payload_json, '$.worktreePath') AS path, json_extract(payload_json, '$.branch') AS branch, deleted_at IS NOT NULL AS deleted FROM orchestration_v2_projection_threads ORDER BY thread_id");
      const events = table(db, "SELECT stream_id, event_type FROM orchestration_events WHERE aggregate_kind = 'thread' ORDER BY stream_id, stream_version");
      db.close();
      // Scratch folders end in the thread's id; projects made here have random ids.
      moved[mover] = scrub({ log, threads, events, promotedIsProject: typeof promoted?.projectId }, root);
    } finally {
      await second.stop();
    }
  } finally {
    await first.stop();
    removeRoot(first);
  }
}
const [mine, theirs] = [moved["ts-src"] as any, moved.blood as any];
mine.log.forEach((entry: any[], i: number) => same(`move: ${entry[0]}`, entry[1], theirs.log[i]?.[1]));
same("threads after the moves", mine.threads, theirs.threads);
same("thread events of the moves", mine.events, theirs.events);
api.stop();
process.exit(failed ? 1 : 0);
