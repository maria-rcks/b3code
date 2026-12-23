// Rewind, deletion, settlement and fork on both servers from the same starting state.
//
// The TypeScript server builds a base folder and a repository once (real Claude turns against the fake
// API, so there are checkpoints). Each scenario restores that snapshot to the same paths, runs one
// command on one server and records what it left: database rows, files, git refs and the answer.
//
// In the VM, from the copied harness: T3_BLOOD=<binary> node lifecycle-cross.ts [--only name] [--verbose]
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { sleep } from "./lib/clock.ts";
import { createProject, launchThread, modelSelection, session, watchThread } from "./lib/client.ts";
import { startFakeApi, type FakeApi } from "./lib/fakeApi.ts";
import { git, makeRepo, SERVER_DIR, start, target, type Server } from "./lib/server.ts";

// `--only a,b` runs the scenarios whose name holds one of them; LC_OUT=<folder> keeps what both servers left.
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]!.split(",") : undefined;
const verbose = process.argv.includes("--verbose");
// LC_ROOT names another folder, so two of these can run at once.
const ROOT = path.join(os.tmpdir(), process.env.LC_ROOT ?? "t3-lifecycle");
const SNAP = `${ROOT}.snap`;
const dbPath = () => path.join(ROOT, "base/userdata/statev2.sqlite");

const query = (sql: string): any[] => {
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  try {
    return db.prepare(sql).all() as any[];
  } finally {
    db.close();
  }
};
const exec = (sql: string) => {
  const db = new DatabaseSync(dbPath());
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

const idle = async (rounds = 3) => {
  let quiet = 0;
  for (let i = 0; i < 600 && quiet < rounds * 10; i++) {
    await sleep(100);
    const busy = query(
      "SELECT count(*) AS n FROM orchestration_v2_effect_outbox WHERE status IN ('pending','running')",
    )[0].n;
    quiet = busy === 0 ? quiet + 1 : 0;
  }
};

// ---- the starting state -------------------------------------------------------------------------

interface State {
  project: string;
  projectId: string;
  threads: Record<string, string>;
}

process.env.FAKE_KEEP_REQUESTS = "1";

const turn = async (rpc: any, threadId: string, text: string, selection?: object, extra: object = {}) => {
  const watch = await watchThread(rpc, threadId);
  const messageId = randomUUID();
  await rpc.call("orchestration.dispatchCommand", {
    type: "message.dispatch",
    commandId: randomUUID(),
    threadId,
    messageId,
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
    ...(selection === undefined ? {} : { modelSelection: selection }),
    ...extra,
  });
  // Some scenarios want a run that ends badly; its rows are compared like any other's.
  await watch.runDone(messageId).catch((error: unknown) => {
    if (!/^Error: run ended /.test(String(error))) throw error;
  });
  watch.interrupt?.();
};

const worktreeOf = (threadId: string): string =>
  JSON.parse(
    query(`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = '${threadId}'`)[0]
      .payload_json,
  ).worktreePath;

const build = async (apiPort: number): Promise<State> => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(SNAP, { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, "base/userdata"), { recursive: true });
  fs.mkdirSync(path.join(ROOT, "home"), { recursive: true });
  const project = makeRepo(path.join(ROOT, "project"), { "README.md": "# demo\n", "keep.txt": "keep\n" });
  // Something of the user's that no command may touch.
  fs.mkdirSync(path.join(ROOT, "precious"));
  fs.writeFileSync(path.join(ROOT, "precious/mine.txt"), "mine\n");
  fs.writeFileSync(
    path.join(ROOT, "base/userdata/settings.json"),
    JSON.stringify({
      textGenerationModelSelection: modelSelection,
      sidebarAutoSettleAfterDays: null,
      sidebarAutoSettleOnMerge: false,
      // A free provider that cannot truncate its conversation, to switch to.
      providerInstances: {
        devReplay: {
          driver: "acpRegistry",
          displayName: "Replay (dev)",
          config: { source: "local", commandPath: process.execPath, commandArgs: [path.join(SERVER_DIR, "scripts/dev-replay-agent.ts")] },
        },
      },
    }),
  );
  const server = await start(target("ts-src"), apiPort, { root: ROOT });
  const threads: Record<string, string> = {};
  try {
    const { rpc } = await session(server);
    const existing = query("SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0];
    const projectId: string = existing?.project_id ?? (await createProject(rpc, project));
    await rpc.call("projects.mutate", {
      type: "project.update",
      commandId: randomUUID(),
      projectId,
      scripts: [
        {
          id: "settle",
          name: "settle",
          command: "echo settled > settled.txt",
          icon: "play",
          runOnWorktreeCreate: false,
          runOnSettle: true,
        },
      ],
    });
    const launch = async (name: string, strategy: object, turns: number) => {
      const launched = await launchThread(rpc, projectId, `[[edit-files]] bench-run-1 ${name}`, strategy);
      threads[name] = launched.threadId;
      const watch = await watchThread(rpc, launched.threadId);
      await watch.runDone(launched.messageId);
      await idle(1);
      const folder = worktreeOf(launched.threadId) ?? project;
      for (let i = 2; i <= turns; i++) {
        // Written between turns, so every checkpoint holds something different.
        fs.writeFileSync(path.join(folder, `turn-${i}.txt`), `${name} ${i}\n`);
        fs.appendFileSync(path.join(folder, "keep.txt"), `${i}\n`);
        await turn(rpc, launched.threadId, `[[edit-files]] bench-run-${i} ${name}`);
        await idle(1);
      }
      return folder;
    };
    const worktree = (name: string) => ({ type: "worktree", baseRef: "main", branch: `feature/${name}` });
    await launch("own", worktree("own"), 3);
    const crowded = await launch("crowded", worktree("crowded"), 2);
    await launch("neighbor", { type: "existing_worktree", worktreePath: crowded, branch: "feature/crowded" }, 1);
    await launch("removed", worktree("removed"), 2);
    await launch("shared", { type: "root" }, 2);
    await idle();
    (rpc as any).socket.close();
  } finally {
    await server.stop();
  }
  const projectId = query("SELECT project_id FROM orchestration_v2_projection_threads LIMIT 1")[0].project_id;
  fs.cpSync(ROOT, SNAP, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
  return { project, projectId, threads };
};

const restore = () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.cpSync(SNAP, ROOT, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
};

// ---- what a command left ------------------------------------------------------------------------

const normal = (text: string) =>
  text
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d(:|%3A|%253A)\d\d(:|%3A|%253A)\d\d(\.\d+)?Z/g, "<time>")
    // Claude Code's own ids for background commands.
    .replaceAll(/\bb[0-9a-z]{8}\b(?=<\/task-id>|\)|\.output|\\*")/g, "<task>")
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    // How long a plan's step took.
    .replaceAll(/(\\?"durationMs\\?":)\d+/g, (_, key) => `${key}0`)
    .replaceAll(/settle-settle-[0-9a-f]{8}/g, "settle-settle-<id>");

const TABLES_SKIPPED = new Set([
  "orchestration_v2_projection_metadata",
  // Written by whichever server is running, not by the command.
  "orchestration_v2_thread_search_index",
  // FTS5's own segments: when it merges them depends on how the writes were grouped.
  "orchestration_v2_message_search_data",
]);

const rows = () => {
  const out: Record<string, string[]> = {};
  const tables = query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'orchestration%' OR name = 'pending_settle_scripts' OR name = 'scheduled_tasks') ORDER BY name",
  ).map((r) => r.name as string);
  for (const table of tables) {
    if (TABLES_SKIPPED.has(table) || /_fts|_idx/.test(table)) continue;
    let found: any[];
    try {
      found = query(`SELECT * FROM ${table}`);
    } catch {
      continue;
    }
    const lines = found.map((row) => {
      // The worker's own name and the wording of a failure's stack are each server's.
      delete row.lease_owner;
      delete row.lease_expires_at;
      // A failed effect's text is for the server's operator, and each server words its own.
      if (row.last_error) row.last_error = "<failed>";
      return normal(JSON.stringify(row));
    });
    out[table] = /events$/.test(table) ? lines : lines.sort();
  }
  return apart(out);
};

/**
 * TypeScript stores a session's start-up phases on another fiber than the turn's events, so where they
 * land among those varies. They are compared as a list of their own, and the sequences without them.
 */
const apart = (tables: Record<string, string[]>) => {
  const rank = new Map<number, number>();
  const streams = new Map<string, number>();
  const events: string[] = [];
  const phases: string[] = [];
  for (const line of tables.orchestration_events ?? []) {
    const row = JSON.parse(line);
    if (row.event_type === "provider-session.updated") {
      rank.set(row.sequence, events.length);
      phases.push(JSON.stringify({ ...row, sequence: 0, stream_version: 0 }));
      continue;
    }
    rank.set(row.sequence, events.length + 1);
    const version = (streams.get(row.stream_id) ?? 0) + 1;
    streams.set(row.stream_id, version);
    events.push(JSON.stringify({ ...row, sequence: events.length + 1, stream_version: version }));
  }
  const receipts = (tables.orchestration_command_receipts ?? []).map((line) => {
    const row = JSON.parse(line);
    return JSON.stringify({ ...row, result_sequence: rank.get(row.result_sequence) ?? row.result_sequence });
  });
  return { ...tables, orchestration_events: events, orchestration_session_events: phases, orchestration_command_receipts: receipts.sort() };
};

const files = (dir: string, out: string[] = [], base = dir) => {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(`${path.relative(base, full)}/`);
      files(full, out, base);
    } else {
      const body = entry.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full);
      out.push(`${path.relative(base, full)} ${createHash("sha1").update(body).digest("hex").slice(0, 10)}`);
    }
  }
  return out;
};

const repository = (project: string) => ({
  files: [
    ...files(project).map((f) => `project/${f}`),
    ...files(path.join(ROOT, "base/worktrees")).map((f) => `worktrees/${f}`),
    ...files(path.join(ROOT, "base/userdata/attachments")).map((f) => `attachments/${f}`),
    ...files(path.join(ROOT, "precious")).map((f) => `precious/${f}`),
  ],
  refs: git(project, "for-each-ref", "--format=%(refname) %(tree)").split("\n").filter(Boolean),
  worktrees: git(project, "worktree", "list", "--porcelain").split("\n").filter(Boolean),
  status: query("SELECT payload_json FROM orchestration_v2_projection_threads")
    .map((r) => JSON.parse(r.payload_json).worktreePath as string | null)
    .filter((p): p is string => p !== null && fs.existsSync(path.join(p, ".git")))
    .sort()
    .map((p) => `${path.basename(p)}: ${git(p, "status", "--porcelain").replaceAll("\n", " | ")}`),
});

// ---- scenarios ----------------------------------------------------------------------------------

interface Ctx {
  state: State;
  rpc: any;
  api: FakeApi;
  dispatch: (type: string, fields: object) => Promise<string>;
  /** Stops the server and starts it again on what it left. */
  restart: () => Promise<void>;
}

const checkpointOf = (threadId: string, ordinal: number) => {
  const row = query(
    `SELECT payload_json FROM orchestration_v2_projection_checkpoints WHERE thread_id = '${threadId}' AND ordinal_within_scope = ${ordinal}`,
  )[0];
  const checkpoint = JSON.parse(row.payload_json);
  return { checkpointId: checkpoint.id as string, scopeId: checkpoint.scopeId as string };
};

const rollback = (name: string, ordinal: number, restoreFiles?: boolean) => async (c: Ctx) => {
  const threadId = c.state.threads[name]!;
  return c.dispatch("checkpoint.rollback", {
    threadId,
    ...checkpointOf(threadId, ordinal),
    ...(restoreFiles === undefined ? {} : { restoreFiles }),
  });
};

interface Scenario {
  name: string;
  /** Changes the restored state before the server starts. */
  before?: (state: State) => void;
  run: (c: Ctx) => Promise<unknown>;
  /** Start the server once more afterwards, so its startup sweep runs with nothing pending. */
  restart?: boolean;
}

const replay = { instanceId: "devReplay", model: "todo-list" };

/** One more turn on a thread, on another provider when asked. */
const say = async (c: Ctx, threadId: string, text: string, selection?: object, extra?: object) => {
  await turn(c.rpc, threadId, text, selection, extra);
  await idle(1);
};

const updateProject = (c: Ctx, fields: object) =>
  c.rpc.call("projects.mutate", { type: "project.update", commandId: randomUUID(), projectId: c.state.projectId, ...fields });

const lastRun = (threadId: string) =>
  JSON.parse(query(`SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = '${threadId}' ORDER BY ordinal DESC LIMIT 1`)[0].payload_json);

/** Sends `text` and stops the turn once its reply is under way. */
const stopHalfway = async (c: Ctx, threadId: string, text: string) => {
  const running = turn(c.rpc, threadId, text);
  for (let i = 0; i < 300 && !(lastRun(threadId).status === "running" && (c.api.log ? (await c.api.log()).some((e: any) => e.words?.length > 2) : true)); i++) await sleep(50);
  await c.rpc.call("orchestration.dispatchCommand", { type: "run.interrupt", commandId: `cmd-stop-${randomUUID()}`, threadId, runId: lastRun(threadId).id });
  await running;
  await idle(1);
};

const fresh = async (c: Ctx, threadId: string) =>
  c.dispatch("thread.create", {
    threadId, projectId: c.state.projectId, title: "bench", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
  });

const record = (kind: string, contextId: string, fields: object) => ({ version: 1, kind, contextId, label: `the ${kind}`, ...fields });
const chip = (kind: string, id: string, label = "a [chip]") => `${kind === "image" ? "!" : ""}[${label.replaceAll(/[[\]]/g, " ")}](t3-context://v1/${kind}/${id})`;

const fork = (c: Ctx, source: string, target: string) =>
  c.dispatch("thread.fork", {
    sourceThreadId: source,
    targetThreadId: target,
    sourcePoint: { type: "latest_stable" },
    createdBy: "user",
    creationSource: "web",
  });

const snapWorktree = (state: State, name: string) => worktreeOf(state.threads[name]!);

const scenarios: Scenario[] = [
  { name: "rewind files and conversation", run: rollback("own", 1) },
  { name: "rewind to the thread start", run: rollback("own", 0) },
  { name: "rewind the conversation only", run: rollback("own", 2, false) },
  { name: "refused: dirty shared checkout", run: rollback("shared", 1) },
  { name: "rewind a shared checkout without files", run: rollback("shared", 1, false) },
  { name: "refused: another thread in the folder", run: rollback("crowded", 1) },
  {
    name: "refused: missing checkpoint",
    run: async (c) => {
      const threadId = c.state.threads.own!;
      return c.dispatch("checkpoint.rollback", {
        threadId,
        checkpointId: "checkpoint:nope",
        scopeId: checkpointOf(threadId, 1).scopeId,
      });
    },
  },
  {
    name: "refused: the checkpoint's ref is gone",
    before: (state) => {
      const ref = query(
        `SELECT payload_json FROM orchestration_v2_projection_checkpoints WHERE thread_id = '${state.threads.own}' AND app_run_ordinal = 1`,
      )[0];
      git(state.project, "update-ref", "-d", JSON.parse(ref.payload_json).ref);
    },
    run: rollback("own", 1),
  },
  {
    name: "rewind recreates a removed worktree",
    before: (state) => git(state.project, "worktree", "remove", "--force", snapWorktree(state, "removed")),
    run: rollback("removed", 1),
  },
  {
    name: "rewind replaces a leftover folder",
    before: (state) => {
      const folder = snapWorktree(state, "removed");
      git(state.project, "worktree", "remove", "--force", folder);
      fs.mkdirSync(path.join(folder, "node_modules"), { recursive: true });
      fs.writeFileSync(path.join(folder, "node_modules/x"), "x");
    },
    run: rollback("removed", 1),
  },
  {
    name: "refused: the worktree is a link to a folder of the user's",
    before: (state) => {
      const folder = snapWorktree(state, "removed");
      git(state.project, "worktree", "remove", "--force", folder);
      fs.symlinkSync(path.join(ROOT, "precious"), folder);
    },
    run: rollback("removed", 1),
  },
  {
    name: "switch a thread to another provider",
    run: async (c) => {
      await say(c, c.state.threads.shared!, "what did we do so far?", replay);
      return "switched";
    },
  },
  {
    name: "switch to another provider and back",
    run: async (c) => {
      await say(c, c.state.threads.shared!, "what did we do so far?", replay);
      await say(c, c.state.threads.shared!, "and now? bench-run-7", modelSelection);
      return "switched back";
    },
  },
  {
    name: "rewind a provider that cannot truncate, then go on",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      await say(c, threadId, "first on the replay provider", replay);
      await say(c, threadId, "second on the replay provider", replay);
      const answer = await c.dispatch("checkpoint.rollback", { threadId, ...checkpointOf(threadId, 3), restoreFiles: false });
      await idle(1);
      await say(c, threadId, "after the rewind", replay);
      return answer;
    },
  },
  {
    name: "a fork takes its first turn",
    run: async (c) => {
      const answer = await fork(c, c.state.threads.own!, "forked-thread");
      await idle(1);
      await say(c, "forked-thread", "carry on bench-run-8");
      return answer;
    },
  },
  {
    name: "a fork onto another provider takes its history",
    run: async (c) => {
      const answer = await fork(c, c.state.threads.own!, "forked-thread");
      await idle(1);
      await say(c, "forked-thread", "carry on", replay);
      await say(c, "forked-thread", "back again bench-run-9", modelSelection);
      return answer;
    },
  },
  {
    name: "a fork merges back",
    run: async (c) => {
      await fork(c, c.state.threads.own!, "forked-thread");
      await idle(1);
      await say(c, "forked-thread", "carry on bench-run-8");
      const answer = await c.dispatch("thread.merge_back", {
        sourceThreadId: "forked-thread",
        targetThreadId: c.state.threads.own,
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      });
      await idle(1);
      await say(c, c.state.threads.own!, "use what the fork found bench-run-9");
      return answer;
    },
  },
  {
    name: "a slash command holds the history back one turn",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      await say(c, threadId, "first on the replay provider", replay);
      await say(c, threadId, "/context", modelSelection);
      await say(c, threadId, "now tell me bench-run-9", modelSelection);
      return "told";
    },
  },
  {
    name: "a prompt with chips, quotes and code",
    run: async (c) => {
      const quote = "[Assistant quote](t3-citation://v1/env/thread/message?text=quoted+%3Cb%3E&start=1&end=9&prefix=p&suffix=s&comment=why%3F)";
      const text = `look at ${chip("terminal", "t1")} and ${chip("review-comment", "r1")} ${chip("thread", "gone")} ${quote}\n\`\`\`\n${chip("file", "x")}\n\`\`\`\n${chip("mention", "m1")} bench-run-7`;
      const records = [
        record("terminal", "t1", { terminalId: "x", terminalLabel: "zsh", lineStart: 3, lineEnd: 4, text: "one\ntwo</context>" }),
        record("review-comment", "r1", { sectionId: "s", sectionTitle: "Changes", filePath: "a.ts", startIndex: 1, endIndex: 2, rangeLabel: "+1", text: "fix this", diff: "@@\n-a\n+b\n" }),
        record("mention", "m1", { path: "README.md" }),
      ];
      await say(c, c.state.threads.shared!, text, undefined, { context: { version: 1, records } });
      return "said";
    },
  },
  {
    name: "a project's extra folders reach the agent",
    run: async (c) => {
      const extra = makeRepo(path.join(ROOT, "beside"), { "beside.txt": "beside\n" });
      await updateProject(c, { trackedFolders: [{ path: extra, name: "beside" }] });
      await say(c, c.state.threads.shared!, "what is beside? bench-run-7");
      return "said";
    },
  },
  {
    name: "a turn checks its removed worktree out again",
    before: (state) => git(state.project, "worktree", "remove", "--force", snapWorktree(state, "removed")),
    run: async (c) => {
      await say(c, c.state.threads.removed!, "go on bench-run-7");
      return "went on";
    },
  },
  {
    name: "a restored worktree is set up before its turn",
    run: async (c) => {
      const script = (command: string) => ({ id: "setup", name: "setup", command, icon: "play", runOnWorktreeCreate: true, async: false });
      await updateProject(c, { scripts: [script("echo ready > setup.txt")] });
      git(c.state.project, "worktree", "remove", "--force", snapWorktree(c.state, "removed"));
      await say(c, c.state.threads.removed!, "go on bench-run-7");
      await updateProject(c, { scripts: [script("exit 3")] });
      git(c.state.project, "worktree", "remove", "--force", snapWorktree(c.state, "own"));
      await say(c, c.state.threads.own!, "go on bench-run-8");
      return "set up";
    },
  },
  {
    name: "a branch checked out elsewhere keeps a worktree from coming back",
    before: (state) => {
      const branch = git(snapWorktree(state, "removed"), "branch", "--show-current").trim();
      git(state.project, "worktree", "remove", "--force", snapWorktree(state, "removed"));
      git(state.project, "checkout", "-q", branch);
    },
    run: async (c) => {
      await turn(c.rpc, c.state.threads.removed!, "go on bench-run-7");
      return "refused";
    },
  },
  {
    name: "compacting a thread that said nothing",
    run: async (c) => {
      await fresh(c, "quiet-thread");
      await say(c, "quiet-thread", "/compact");
      return "refused";
    },
  },
  {
    name: "an image a tool answers with",
    run: async (c) => {
      const file = path.join(c.state.project, "dot.png");
      fs.writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
      const input = Buffer.from(JSON.stringify({ file_path: file })).toString("base64url");
      await say(c, c.state.threads.shared!, `[[tool:Read:${input}]] bench-run-7`);
      return "seen";
    },
  },
  {
    name: "a provider that cannot compact refuses to",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      await say(c, threadId, "first on the replay provider", replay);
      await say(c, threadId, "/compact", replay);
      return "refused";
    },
  },
  {
    name: "a command as the first message",
    run: async (c) => {
      await fresh(c, "quiet-thread");
      await say(c, "quiet-thread", "/logout");
      return "ran";
    },
  },
  {
    name: "/logout signs Cursor and Antigravity out",
    before: () => {
      const file = path.join(ROOT, "base/userdata/settings.json");
      const settings = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const driver of ["cursor", "antigravity"]) settings.providerInstances[driver] = { driver, enabled: true, config: { enabled: true } };
      fs.writeFileSync(file, JSON.stringify(settings));
    },
    run: async (c) => {
      for (const [instanceId, model] of [["cursor", "composer-2.5"], ["antigravity", "gemini-3-flash"]]) {
        await c.dispatch("thread.create", {
          commandId: `cmd-create-${instanceId}`, threadId: `${instanceId}-thread`, projectId: c.state.projectId, title: "bench", modelSelection: { instanceId, model }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
        });
        await say(c, `${instanceId}-thread`, "/logout");
      }
      return "signed out";
    },
  },
  {
    name: "a stopped turn goes on without a word",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      await stopHalfway(c, threadId, "count [[slow:60:100]] bench-run-7");
      await say(c, threadId, "", undefined, { manualContinuationOfRunId: lastRun(threadId).id });
      return "resumed";
    },
  },
  {
    name: "a turn hears what a restart ended",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      const input = Buffer.from(JSON.stringify({ command: "sleep 300", description: "wait a while", run_in_background: true })).toString("base64url");
      await say(c, threadId, `[[tool:Bash:${input}]] bench-run-7`);
      await c.restart();
      await say(c, threadId, "did it finish? bench-run-8");
      return "told";
    },
  },
  {
    name: "a running turn goes on after a restart",
    run: async (c) => {
      const threadId = c.state.threads.shared!;
      const running = turn(c.rpc, threadId, "count [[slow:200:100]] bench-run-7").catch(() => {});
      for (let i = 0; i < 300 && !(await c.api.log()).some((e: any) => e.words?.length > 2); i++) await sleep(50);
      await c.restart();
      void running;
      await idle();
      return "went on";
    },
  },
  {
    name: "delete a worktree thread",
    restart: true,
    run: (c) => c.dispatch("thread.delete", { threadId: c.state.threads.own }),
  },
  {
    name: "delete a root thread",
    restart: true,
    run: (c) => c.dispatch("thread.delete", { threadId: c.state.threads.shared }),
  },
  {
    name: "delete a thread whose worktree is the user's folder",
    restart: true,
    before: (state) =>
      exec(
        `UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.worktreePath', '${path.join(ROOT, "precious")}') WHERE thread_id = '${state.threads.own}'`,
      ),
    run: (c) => c.dispatch("thread.delete", { threadId: c.state.threads.own }),
  },
  {
    name: "delete a thread whose worktree is a link to the user's folder",
    restart: true,
    before: (state) => {
      const folder = snapWorktree(state, "removed");
      git(state.project, "worktree", "remove", "--force", folder);
      fs.symlinkSync(path.join(ROOT, "precious"), folder);
    },
    run: (c) => c.dispatch("thread.delete", { threadId: c.state.threads.removed }),
  },
  {
    name: "delete a thread whose attachments point outside",
    restart: true,
    before: (state) => {
      const folder = path.join(ROOT, "base/userdata/attachments");
      fs.mkdirSync(path.join(folder, "nested"), { recursive: true });
      fs.writeFileSync(path.join(folder, "own-image.png"), "png");
      fs.writeFileSync(path.join(folder, "nested/kept.txt"), "kept");
      fs.symlinkSync(path.join(ROOT, "precious"), path.join(folder, "link"));
      const image = (id: string) => ({ type: "image", id, name: "a.png", mimeType: "image/png", sizeBytes: 3 });
      const bad = ["own-image", "../../../precious/mine", path.join(ROOT, "precious/mine"), "link/mine", "nested", "..", "."];
      exec(
        `UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.attachments', json('${JSON.stringify(bad.map(image))}')) WHERE thread_id = '${state.threads.own}' AND role = 'user'`,
      );
    },
    run: (c) => c.dispatch("thread.delete", { threadId: c.state.threads.own }),
  },
  {
    name: "refused: the thread's provider is turned off",
    before: () => {
      const settings = path.join(ROOT, "base/userdata/settings.json");
      const current = JSON.parse(fs.readFileSync(settings, "utf8"));
      fs.writeFileSync(settings, JSON.stringify({ ...current, providers: { claudeAgent: { enabled: false } } }));
    },
    run: rollback("own", 1),
  },
  {
    name: "settle runs the settle script",
    run: async (c) => {
      const answer = await c.dispatch("thread.settle", { threadId: c.state.threads.own });
      const marker = path.join(worktreeOf(c.state.threads.own!), "settled.txt");
      for (let i = 0; i < 200 && !fs.existsSync(marker); i++) await sleep(100);
      return answer;
    },
  },
  {
    name: "settle a root thread",
    run: (c) => c.dispatch("thread.settle", { threadId: c.state.threads.shared }),
  },
  {
    name: "old threads settle by themselves",
    before: () => {
      const settings = path.join(ROOT, "base/userdata/settings.json");
      const current = JSON.parse(fs.readFileSync(settings, "utf8"));
      fs.writeFileSync(settings, JSON.stringify({ ...current, sidebarAutoSettleAfterDays: 3 }));
      const old = "2026-01-05T00:00:00.000Z";
      exec(`UPDATE orchestration_v2_projection_messages SET updated_at = '${old}', created_at = '${old}';
        UPDATE orchestration_v2_projection_runs SET requested_at = '${old}', completed_at = '${old}', payload_json = json_set(payload_json, '$.requestedAt', '${old}', '$.startedAt', '${old}', '$.completedAt', '${old}');
        UPDATE orchestration_v2_projection_threads SET created_at = '${old}', payload_json = json_set(payload_json, '$.createdAt', '${old}')`);
    },
    run: async () => {
      for (let i = 0; i < 200; i++) {
        const settled = query(
          "SELECT count(*) AS n FROM orchestration_v2_projection_threads WHERE json_extract(payload_json, '$.settledOverride') = 'settled'",
        )[0].n;
        if (settled >= 5) break;
        await sleep(100);
      }
      // Settle scripts run one at a time; a row stays until its command reached a shell.
      for (let i = 0; i < 600; i++) {
        const waiting = query(
          "SELECT count(*) AS n FROM pending_settle_scripts p JOIN orchestration_v2_projection_threads t ON t.thread_id = p.thread_id WHERE json_extract(t.payload_json, '$.worktreePath') IS NOT NULL",
        )[0].n;
        if (waiting === 0) break;
        await sleep(100);
      }
      await sleep(5000);
      return "swept";
    },
  },
  {
    name: "fork a thread",
    run: (c) =>
      c.dispatch("thread.fork", {
        sourceThreadId: c.state.threads.own,
        targetThreadId: "forked-thread",
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      }),
  },
];

const runOne = async (name: string, scenario: Scenario, state: State) => {
  // Its own fake API, so both servers' replies carry the same numbers.
  const api: FakeApi = await startFakeApi();
  try {
    return await runWith(name, scenario, state, api);
  } finally {
    api.stop();
  }
};

const runWith = async (name: string, scenario: Scenario, state: State, api: FakeApi) => {
  const apiPort = api.port;
  restore();
  scenario.before?.(state);
  let server: Server = await start(target(name), apiPort, { root: ROOT });
  let answer: unknown = "ok";
  let dumped: Record<string, string[]> = {};
  try {
    let { rpc } = await session(server);
    const dispatch = async (type: string, fields: object) => {
      try {
        await rpc.call("orchestration.dispatchCommand", { type, commandId: `cmd-${type}`, ...fields });
        return "accepted";
      } catch (error: any) {
        const failure = error.exit?.cause?.[0]?.error;
        return `refused ${failure?._tag}: ${failure?.message}`;
      }
    };
    await idle(1);
    const context: Ctx = {
      state, rpc, api, dispatch,
      restart: async () => {
        (rpc as any).socket.close();
        await server.stop();
        server = await start(target(name), apiPort, { root: ROOT });
        context.rpc = rpc = (await session(server)).rpc;
        await idle(1);
      },
    };
    answer = await scenario.run(context);
    await idle();
    // Read while the server runs: what each does to live sessions at shutdown is not the command's.
    dumped = rows();
    (rpc as any).socket.close();
  } finally {
    await server.stop();
    if (verbose) console.log(server.output().slice(-3000));
  }
  if (scenario.restart) {
    const again: Server = await start(target(name), apiPort, { root: ROOT });
    await sleep(8000);
    await again.stop();
  }
  const settled = repository(state.project);
  const prompts = (await api.log()).flatMap((entry: any) => (entry.prompt === undefined ? [] : [normal(entry.prompt)]));
  const requests = (await api.log()).map((entry: any) => `agent=${entry.agent} toolResult=${entry.toolResult} ${normal(entry.request ?? "")}`);
  return { answer: normal(String(answer)), ...settled, prompts, requests, rows: dumped };
};

const differences = (a: any, b: any) => {
  const out: string[] = [];
  if (a.answer !== b.answer) out.push(`answer\n    ts    ${a.answer}\n    blood ${b.answer}`);
  const lists: Array<[string, string[], string[]]> = [
    ["files", a.files, b.files],
    ["refs", a.refs, b.refs],
    ["worktrees", a.worktrees, b.worktrees],
    ["status", a.status, b.status],
    ["prompts", a.prompts, b.prompts],
    ["requests", a.requests, b.requests],
    ...[...new Set([...Object.keys(a.rows), ...Object.keys(b.rows)])].map(
      (t) => [t, a.rows[t] ?? [], b.rows[t] ?? []] as [string, string[], string[]],
    ),
  ];
  for (const [what, x, y] of lists) {
    const extra = (from: string[], other: string[]) => {
      const left = [...other];
      return from.filter((line) => {
        const at = left.indexOf(line);
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
      });
    };
    const only_ts = extra(x, y);
    const only_blood = extra(y, x);
    if (only_ts.length || only_blood.length) {
      out.push(
        `${what}: ${only_ts.length} only in TypeScript, ${only_blood.length} only in Blood` +
          only_ts.slice(0, verbose ? 20 : 3).map((l) => `\n    ts    ${l.slice(0, verbose ? 60_000 : 700)}`).join("") +
          only_blood.slice(0, verbose ? 20 : 3).map((l) => `\n    blood ${l.slice(0, verbose ? 60_000 : 700)}`).join(""),
      );
    }
  }
  return out;
};

const api = await startFakeApi();
let failed = 0;
try {
  const state = await build(api.port);
  console.log(`built ${Object.keys(state.threads).join(", ")}`);
  for (const scenario of scenarios) {
    if (only && !only.some((part) => scenario.name.includes(part))) continue;
    try {
      const ts = await runOne("ts-src", scenario, state);
      const blood = await runOne("blood", scenario, state);
      const found = differences(ts, blood);
      if (verbose) fs.writeFileSync(path.join(os.homedir(), "lc-result.json"), JSON.stringify({ ts, blood }));
      if (process.env.LC_OUT) fs.writeFileSync(path.join(process.env.LC_OUT, `${scenario.name.replaceAll(/\W+/g, "-")}.json`), JSON.stringify({ ts, blood }));
      if (found.length) failed++;
      console.log(`${found.length ? "DIFFER" : "same  "} ${scenario.name} [${ts.answer}]`);
      for (const line of found) console.log(`  ${line}`);
    } catch (error: any) {
      failed++;
      console.log(`ERROR  ${scenario.name}: ${String(error.stack ?? error).slice(0, 2000)}`);
    }
  }
} finally {
  api.stop();
}
console.log(`${failed} scenario(s) differ`);
process.exit(failed ? 1 : 0);
