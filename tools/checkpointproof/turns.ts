// Whole turns of a thread that reaches several repositories, run with the TypeScript server's
// checkpoint services and with this server's over copies of one database: baseline, the turn's edits,
// the capture effect, turn and thread diffs, and a rewind. What is recorded, every ref and every
// folder have to be the same. Pulls and merges are here too, since what they bring in is not the
// turn's work.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  repositoryRewindCheckpoint,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as SqlClient from "effect/sql/SqlClient";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { DatabaseSync } from "node:sqlite";

import { bin, commit, folder, git, init, layerProcess, write } from "./kit.ts";
import * as CheckpointDiffQuery from "./src/checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "./src/checkpointing/CheckpointStore.ts";
import * as ServerConfig from "./src/config.ts";
import * as CheckpointCaptureService from "./src/orchestration-v2/CheckpointCaptureService.ts";
import * as CheckpointService from "./src/orchestration-v2/CheckpointService.ts";
import * as EventSink from "./src/orchestration-v2/EventSink.ts";
import * as EventStore from "./src/orchestration-v2/EventStore.ts";
import * as ProjectionStore from "./src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./src/orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "./src/orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "./src/orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "./src/persistence/Sqlite.ts";
import * as GitVcsDriver from "./src/vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./src/vcs/VcsDriverRegistry.ts";
import * as TaskFolderStore from "./src/workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "./src/workspace/WorkspaceFolders.ts";

const TURNS = 6;
const threadId = ThreadId.make("proof");
const projectId = ProjectId.make("project-proof");
const providerThreadId = ProviderThreadId.make("provider-thread-proof");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" } as const;
const now = DateTime.makeUnsafe("2026-07-28T00:00:00.000Z");
const at = "2026-07-28T00:00:00.000Z";

const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const servicesFor = (database: string) => {
  const layerSql = SqlitePersistence.layerFromPath(database).pipe(Layer.provide(layerNode));
  const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "turns-" }).pipe(
    Layer.provide(layerNode),
  );
  const layerStores = Layer.mergeAll(
    ProjectionStore.layer,
    ProjectStore.layer,
    TaskFolderStore.layer,
    EventStore.layer,
    IdAllocator.layer,
    ThreadCommandExecutor.layer,
  ).pipe(Layer.provideMerge(layerSql), Layer.provideMerge(layerNode));
  const layerGit = GitVcsDriver.layer.pipe(Layer.provide(layerConfig), Layer.provide(layerNode));
  const layerCheckpointStore = CheckpointStore.layer.pipe(
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(layerProcess))),
    Layer.provide(layerProcess),
    Layer.provide(layerConfig),
    Layer.provide(layerNode),
  );
  const layerCheckpoints = CheckpointService.layer.pipe(
    Layer.provide(WorkspaceFolders.layer.pipe(Layer.provide(layerGit))),
    Layer.provideMerge(layerCheckpointStore),
  );
  return CheckpointCaptureService.layer.pipe(
    Layer.provideMerge(layerCheckpoints),
    Layer.provideMerge(
      CheckpointDiffQuery.layer.pipe(
        Layer.provide(layerCheckpointStore),
        Layer.provide(
          Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.map(ProjectionStore.ProjectionStoreV2, (store) => ({
              getCheckpointContext: store.getCheckpointContext,
            })) as never,
          ),
        ),
      ),
    ),
    Layer.provideMerge(EventSink.layer),
    Layer.provideMerge(layerStores),
    Layer.provideMerge(
      Layer.succeed(References.MinimumLogLevel, process.env.PROOF_VERBOSE ? "All" : "None"),
    ),
  );
};

type Server = {
  name: string;
  baseline: (ordinal: number, source?: number) => Promise<string>;
  capture: (ordinal: number) => Promise<string>;
  diff: (from: number, to: number) => Promise<string>;
  rewind: (ordinal: number) => Promise<string>;
  close: () => Promise<void>;
};

const typescript = async (database: string): Promise<Server> => {
  let runtime = ManagedRuntime.make(servicesFor(database));
  const scopes = Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const thread = yield* store.getThread(threadId);
    const records = yield* store.getThreadRecords(threadId, ["checkpointScopes", "checkpoints"]);
    const root = records.checkpointScopes.find((scope) => scope.kind === "root_run")!;
    return { thread, root, checkpoints: records.checkpoints };
  });
  return {
    name: "ts",
    baseline: (ordinal, source) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const { thread, root } = yield* scopes;
          yield* CheckpointService.CheckpointServiceV2.use((service) =>
            service.captureBaseline({
              scope: root,
              ordinalWithinScope: ordinal,
              sourceOrdinalWithinScope: source,
              thread,
            }),
          ).pipe(Effect.ignore);
          return "done";
        }),
      ),
    capture: (ordinal) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const { root } = yield* scopes;
          yield* CheckpointCaptureService.CheckpointCaptureServiceV2.use((service) =>
            service.execute({ threadId, runId: RunId.make(`run-${ordinal}`), scopeId: root.id }),
          );
          return "done";
        }),
      ),
    diff: (fromTurnCount, toTurnCount) =>
      runtime.runPromise(
        CheckpointDiffQuery.CheckpointDiffQuery.use((query) =>
          query.getTurnDiff({ threadId, fromTurnCount, toTurnCount }),
        ).pipe(
          Effect.map(({ diff, repositories }) => JSON.stringify([diff, repositories ?? null])),
          Effect.orElseSucceed(() => "unavailable"),
        ),
      ),
    rewind: (ordinal) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const { thread, root, checkpoints } = yield* scopes;
          const service = yield* CheckpointService.CheckpointServiceV2;
          const repositories =
            (yield* service.repositoryScopesIfReadable({ rootScope: root, ...thread })) ?? [];
          const own = checkpoints.filter(
            (checkpoint) =>
              checkpoint.scopeId === root.id &&
              checkpoint.ordinalWithinScope === ordinal &&
              checkpoint.status === "ready",
          );
          const targets = [
            ...own.map((checkpoint) => ({ scope: root, checkpoint })),
            ...repositories.flatMap((scope) => {
              const checkpoint = repositoryRewindCheckpoint(
                checkpoints.filter((candidate) => candidate.scopeId === scope.id),
                ordinal,
              );
              return checkpoint === null ? [] : [{ scope, checkpoint }];
            }),
          ];
          return yield* service.restore({ targets, scopes: [root, ...repositories] }).pipe(
            Effect.as(`restored ${targets.length}`),
            Effect.orElseSucceed(() => "failed"),
          );
        }),
      ),
    close: () => runtime.dispose(),
  };
};

const blood = async (database: string): Promise<Server> => {
  const child: ChildProcessWithoutNullStreams = spawn(bin, ["turns", database, threadId]);
  if (process.env.PROOF_VERBOSE) child.stderr.pipe(process.stdout);
  else child.stderr.resume();
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (line: string) => {
    child.stdin.write(`${line}\n`);
    const answer = await lines.next();
    if (answer.done) throw new Error("checkpointproof ended");
    return JSON.parse(answer.value) as string;
  };
  return {
    name: "blood",
    baseline: (ordinal, source) => ask(`baseline ${ordinal} ${source ?? "-"}`),
    capture: (ordinal) => ask(`capture ${ordinal}`),
    diff: async (from, to) => {
      const answer = await ask(`diff ${from} ${to}`);
      if (answer === "unavailable") return answer;
      const { diff, repositories } = JSON.parse(answer) as { diff: string; repositories?: unknown };
      return JSON.stringify([diff, repositories ?? null]);
    },
    rewind: (ordinal) => ask(`rewind ${ordinal}`),
    close: () =>
      new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.stdin.end();
      }),
  };
};

type Place = {
  /** Where the thread works; the project's folder when it has no worktree. */
  worktree?: string;
  /** Folders tracked outside the project. */
  tracked?: ReadonlyArray<{ path: string; name: string }>;
  /** A task folder's repositories. */
  taskFolder?: ReadonlyArray<{ name: string; repositoryPath: string; worktreePath: string }>;
};

/** One database with the project, the thread and `TURNS` ended runs that wait for their capture. */
const seed = async (database: string, project: string, place: Place) => {
  const cwd = place.worktree ?? project;
  const runtime = ManagedRuntime.make(servicesFor(database));
  await runtime.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projection_projects (project_id, title, has_custom_title, workspace_root, auto_pull, scripts_json, tracked_folders_json, created_at, updated_at)
        VALUES (${projectId}, 'Proof', 0, ${project}, 0, '[]', ${JSON.stringify(place.tracked ?? [])}, ${at}, ${at})`;
      if (place.taskFolder !== undefined)
        yield* TaskFolderStore.TaskFolderStore.use((store) =>
          store.put({
            root: cwd,
            projectId,
            projectRoot: project,
            anchor: project,
            projectPath: cwd,
            projectIsWorktree: true,
            repositories: place.taskFolder!,
          } as never),
        );
      const service = yield* CheckpointService.CheckpointServiceV2;
      const event = { threadId, providerInstanceId, occurredAt: now };
      const events: OrchestrationV2DomainEvent[] = [
        {
          ...event,
          id: EventId.make("seed-thread"),
          type: "thread.created",
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId,
            title: "Proof",
            providerInstanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: place.worktree ?? null,
            activeProviderThreadId: providerThreadId,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        {
          ...event,
          id: EventId.make("seed-provider-thread"),
          type: "provider-thread.updated",
          driver,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
      ];
      const scope = yield* service.prepareRootRunScope({
        threadId,
        runId: RunId.make("run-1"),
        rootNodeId: NodeId.make("node-1"),
        providerThreadId,
        cwd,
        createdAt: now,
      });
      for (let ordinal = 1; ordinal <= TURNS; ordinal++) {
        const runId = RunId.make(`run-${ordinal}`);
        const nodeId = NodeId.make(`node-${ordinal}`);
        events.push(
          {
            ...event,
            id: EventId.make(`seed-run-${ordinal}`),
            type: "run.created",
            runId,
            payload: {
              id: runId,
              threadId,
              ordinal,
              providerInstanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make(`message-${ordinal}`),
              rootNodeId: nodeId,
              activeAttemptId: RunAttemptId.make(`attempt-${ordinal}`),
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            ...event,
            id: EventId.make(`seed-node-${ordinal}`),
            type: "node.updated",
            runId,
            payload: {
              id: nodeId,
              threadId,
              runId,
              parentNodeId: null,
              rootNodeId: nodeId,
              kind: "root_turn",
              status: "completed",
              countsForRun: true,
              providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: null,
              checkpointScopeId: scope.id,
              startedAt: now,
              completedAt: now,
            },
          },
        );
      }
      events.push({
        ...event,
        id: EventId.make("seed-scope"),
        type: "checkpoint-scope.created",
        payload: scope,
      });
      yield* EventSink.EventSinkV2.use((sink) => sink.write({ events }));
    }) as Effect.Effect<void, unknown, never>,
  );
  await runtime.dispose();
  const plain = new DatabaseSync(database);
  plain.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  plain.close();
};

/** The events a server recorded and the rows they left, without ids and the time of the capture. */
const recorded = (database: string) => {
  const plain = new DatabaseSync(database, { readOnly: true });
  const clean = (json: unknown) =>
    JSON.stringify(
      JSON.parse(String(json), (key, value: unknown) =>
        ["capturedAt", "occurredAt", "updatedAt", "startedAt", "completedAt"].includes(key) && value !== at && value !== null
          ? "later"
          : typeof value === "string" && value.startsWith("event:")
            ? "event"
            : value,
      ),
    );
  const rows = (query: string) =>
    plain.prepare(query).all().map((row) => Object.values(row).map((value) => (String(value).startsWith("{") ? clean(value) : value)).join(" "));
  const result = [
    ...rows("SELECT event_type, command_id, actor_kind, payload_json, metadata_json FROM orchestration_events WHERE event_id NOT LIKE 'seed-%' ORDER BY sequence"),
    ...rows("SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes ORDER BY scope_id"),
    ...rows("SELECT payload_json FROM orchestration_v2_projection_checkpoints ORDER BY scope_id, ordinal_within_scope"),
    ...rows("SELECT payload_json FROM orchestration_v2_projection_runs ORDER BY ordinal"),
  ];
  plain.close();
  return result;
};

type Turns = {
  name: string;
  /** Builds the folders below `root` and says where the thread works. */
  setup: (root: string, scratch: string) => Place;
  /** Repositories whose refs and files are compared, from `root`. */
  repositories: string[];
  turns: Array<(root: string, scratch: string) => void>;
  /** Turn whose end the files go back to last. */
  rewind: number;
};

const repository = (dir: string) => {
  init(dir);
  write(dir, "README.md", "# start\n");
  write(dir, "kept.txt", "one\ntwo\nthree\n");
  commit(dir, "initial");
};

/** A repository other people push to, and a clone of it at `dir`. */
const cloned = (dir: string, scratch: string) => {
  const upstream = NodePath.join(scratch, "upstream");
  repository(upstream);
  git(scratch, "clone", "-q", upstream, dir);
};
const pushed = (scratch: string, file: string, text: string) => {
  const upstream = NodePath.join(scratch, "upstream");
  write(upstream, file, text);
  // After any checkpoint, as a real push during a turn is.
  const later = `${Math.floor(Date.now() / 1000) + 1} +0000`;
  dated(later, () => commit(upstream, `upstream ${file}`));
};
const dated = (date: string, work: () => void) => {
  const { GIT_AUTHOR_DATE: author, GIT_COMMITTER_DATE: committer } = process.env;
  process.env.GIT_AUTHOR_DATE = date;
  process.env.GIT_COMMITTER_DATE = date;
  try {
    work();
  } finally {
    process.env.GIT_AUTHOR_DATE = author;
    process.env.GIT_COMMITTER_DATE = committer;
  }
};

const cases: Turns[] = [
  {
    name: "a plain folder that holds repositories",
    repositories: ["api", "web", "docs"],
    setup: (root) => {
      for (const name of ["api", "web"]) repository(NodePath.join(root, name));
      write(root, "notes/todo.md", "plain folder\n");
      write(root, "web/dirty.txt", "work in progress\n");
      return {};
    },
    turns: [
      (root) => write(root, "api/README.md", "# first\n"),
      (root) => {
        write(root, "api/src/main.ts", "export {};\n");
        commit(NodePath.join(root, "api"), "the turn's own commit");
        repository(NodePath.join(root, "docs"));
        write(root, "docs/README.md", "# docs\n");
      },
      () => {},
      (root) => {
        write(root, "web/dirty.txt", "more\n");
        write(root, "docs/new.txt", "new\n");
      },
      (root) => NodeFs.rmSync(NodePath.join(root, "docs"), { recursive: true }),
      (root) => write(root, "api/README.md", "# last\n"),
    ],
    rewind: 2,
  },
  {
    name: "a repository that holds a clone, a submodule and an ignored clone",
    repositories: [".", "vendor/lib", "sub", "ignored/clone"],
    setup: (root, scratch) => {
      repository(root);
      const library = NodePath.join(scratch, "library");
      repository(library);
      write(root, ".gitignore", "ignored/\n");
      git(root, "submodule", "add", "-q", library, "sub");
      commit(root, "add a submodule");
      repository(NodePath.join(root, "vendor/lib"));
      repository(NodePath.join(root, "ignored/clone"));
      return {};
    },
    turns: [
      (root) => {
        write(root, "README.md", "# project\n");
        write(root, "vendor/lib/README.md", "# clone\n");
      },
      (root) => {
        write(root, "sub/kept.txt", "in the submodule\n");
        write(root, "ignored/clone/kept.txt", "in the ignored clone\n");
      },
      (root) => {
        commit(NodePath.join(root, "sub"), "submodule work");
        write(root, "mine.txt", "mine\n");
      },
      (root) => commit(NodePath.join(root, "vendor/lib"), "commit what was there"),
      (root) => git(root, "checkout", "-qb", "elsewhere"),
      (root) => write(root, "vendor/lib/new.txt", "new\n"),
    ],
    rewind: 1,
  },
  {
    name: "pulls and merges: what they bring in is not the turn's",
    repositories: ["app"],
    setup: (root, scratch) => {
      NodeFs.mkdirSync(root, { recursive: true });
      cloned(NodePath.join(root, "app"), scratch);
      return {};
    },
    turns: [
      (root, scratch) => {
        pushed(scratch, "pulled.txt", "pulled\n");
        git(NodePath.join(root, "app"), "pull", "-q", "--ff-only");
        write(root, "app/mine.txt", "mine\n");
      },
      (root, scratch) => {
        const app = NodePath.join(root, "app");
        pushed(scratch, "merged.txt", "merged\n");
        dated(`${Math.floor(Date.now() / 1000) + 2} +0000`, () => {
          commit(app, "my own commit");
          git(app, "pull", "-q", "--no-rebase", "--no-edit");
        });
      },
      (root, scratch) => {
        pushed(scratch, "kept.txt", "one\ntwo\nthree\nupstream\n");
        git(NodePath.join(root, "app"), "fetch", "-q");
      },
      (root) => {
        const app = NodePath.join(root, "app");
        dated(`${Math.floor(Date.now() / 1000) + 3} +0000`, () => {
          write(app, "kept.txt", "mine\ntwo\nthree\n");
          commit(app, "conflicting work");
          try {
            git(app, "merge", "-q", "--no-edit", "origin/main");
          } catch {
            write(app, "kept.txt", "mine\ntwo\nthree\nupstream\n");
            commit(app, "resolved");
          }
        });
      },
      (root, scratch) => {
        const app = NodePath.join(root, "app");
        pushed(scratch, "rebased-onto.txt", "upstream again\n");
        dated(`${Math.floor(Date.now() / 1000) + 4} +0000`, () => {
          write(app, "rebased.txt", "mine\n");
          commit(app, "to be rebased");
          git(app, "pull", "-q", "--rebase");
        });
      },
      () => {},
    ],
    rewind: 1,
  },
  {
    name: "the same pulls in the thread's own folder",
    repositories: ["."],
    setup: (root, scratch) => {
      cloned(root, scratch);
      return {};
    },
    turns: [
      (root, scratch) => {
        pushed(scratch, "pulled.txt", "pulled\n");
        git(root, "pull", "-q", "--ff-only");
        write(root, "mine.txt", "mine\n");
      },
      (root, scratch) => {
        pushed(scratch, "merged.txt", "merged\n");
        dated(`${Math.floor(Date.now() / 1000) + 2} +0000`, () => {
          commit(root, "my own commit");
          git(root, "pull", "-q", "--no-rebase", "--no-edit");
        });
      },
      (root, scratch) => {
        for (let i = 0; i < 400; i++) write(NodePath.join(scratch, "upstream"), `bulk/${i}`, `${i}\n`);
        pushed(scratch, "bulk.txt", "bulk\n");
        git(root, "pull", "-q", "--no-rebase", "--no-edit");
        write(root, "after-bulk.txt", "mine\n");
      },
      () => {},
      (root) => {
        git(root, "checkout", "-qb", "topic");
        write(root, "topic.txt", "topic\n");
      },
      () => {},
    ],
    rewind: 2,
  },
  {
    name: "a task folder's worktrees and a folder tracked outside the project",
    repositories: ["task", "task/api", "project", "project/api"],
    setup: (root) => {
      const project = NodePath.join(root, "project");
      repository(project);
      write(project, ".gitignore", "api/\n");
      commit(project, "ignore the other repository");
      repository(NodePath.join(project, "api"));
      git(project, "worktree", "add", "-q", "-b", "task", NodePath.join(root, "task"));
      git(NodePath.join(project, "api"), "worktree", "add", "-q", "-b", "task", NodePath.join(root, "task/api"));
      return {
        worktree: NodePath.join(root, "task"),
        taskFolder: [
          { name: "api", repositoryPath: NodePath.join(project, "api"), worktreePath: NodePath.join(root, "task/api") },
        ],
      };
    },
    turns: [
      (root) => write(root, "task/api/README.md", "# task\n"),
      (root) => write(root, "task/README.md", "# task\n"),
      (root) => write(root, "project/api/README.md", "not the thread's\n"),
      (root) => commit(NodePath.join(root, "task/api"), "the task's commit"),
      () => {},
      (root) => write(root, "task/api/more.txt", "more\n"),
    ],
    rewind: 1,
  },
  {
    name: "a folder tracked outside the project",
    repositories: ["project", "elsewhere"],
    setup: (root) => {
      repository(NodePath.join(root, "project"));
      repository(NodePath.join(root, "elsewhere"));
      return { tracked: [{ path: NodePath.join(root, "elsewhere"), name: "Elsewhere" }] };
    },
    turns: [
      (root) => write(root, "elsewhere/README.md", "# elsewhere\n"),
      (root) => write(root, "project/README.md", "# project\n"),
      (root) => {
        git(NodePath.join(root, "elsewhere"), "checkout", "-q", "--", ".");
      },
      () => {},
      () => {},
      (root) => write(root, "elsewhere/last.txt", "last\n"),
    ],
    rewind: 0,
  },
];

/** A git in front of the real one that waits 1.2 seconds before every command while `slow` exists. */
const slowGit = (scratch: string) => {
  const slow = NodePath.join(scratch, "slow");
  const real = git(scratch, "--exec-path").trim();
  const dir = NodePath.join(scratch, "bin");
  NodeFs.mkdirSync(dir);
  NodeFs.writeFileSync(
    NodePath.join(dir, "git"),
    `#!/bin/sh\n[ -e '${slow}' ] && sleep 1.2\nPATH='${process.env.PATH}' exec '${real}/git' "$@"\n`,
    { mode: 0o755 },
  );
  return {
    path: `${dir}:${process.env.PATH}`,
    set: (on: boolean) => (on ? NodeFs.writeFileSync(slow, "") : NodeFs.rmSync(slow, { force: true })),
  };
};

/**
 * The five seconds a baseline may take cover all of its git commands, for the thread's folder and
 * its repositories at once, and two that ran out leave the next turn without a try.
 */
const budgets = async (start: (database: string) => Promise<Server>) => {
  const scratch = NodePath.join(NodeOs.tmpdir(), "turns");
  NodeFs.rmSync(scratch, { recursive: true, force: true });
  NodeFs.mkdirSync(scratch);
  const root = NodePath.join(scratch, "work");
  repository(root);
  repository(NodePath.join(root, "clone"));
  write(root, "clone/dirty.txt", "work in progress\n");
  const database = NodePath.join(scratch, "state.sqlite");
  await seed(database, root, {});
  const slow = slowGit(scratch);
  const before = process.env.PATH;
  process.env.PATH = slow.path;
  const server = await start(database);
  const log: Array<[string, string]> = [];
  const refs = () =>
    [root, NodePath.join(root, "clone")].map((dir) => git(dir, "for-each-ref", "--format=%(refname) %(tree)", "refs/t3")).join("--\n");
  const step = async (what: string, isSlow: boolean, work: () => Promise<string>) => {
    slow.set(isSlow);
    const started = Date.now();
    const answer = await work();
    const seconds = (Date.now() - started) / 1000;
    slow.set(false);
    log.push([what, `${answer}, ${seconds < 4 ? "quick" : seconds < 10 ? "one budget" : `${seconds} s`}\n${refs()}`]);
  };
  await step("a slow baseline", true, () => server.baseline(0));
  await step("a second one", true, () => server.baseline(1));
  await step("the third is not tried", false, () => server.baseline(2));
  await step("a capture is", false, () => server.capture(3));
  await step("and clears the count", false, () => server.baseline(3));
  await server.close();
  process.env.PATH = before;
  recorded(database).forEach((line, i) => log.push([`record ${i}`, line]));
  return log;
};

const refsOf = (dir: string) =>
  NodeFs.existsSync(NodePath.join(dir, ".git"))
    ? git(dir, "for-each-ref", "--format=%(refname) %(tree) %(contents)", "refs/t3")
    : "absent";

let failures = 0;
const only = process.env.PROOF_ONLY ?? "";
/** Prints where two logs part and counts the differences. */
const compare = (name: string, ts: Array<[string, string]>, ours: Array<[string, string]>) => {
  let differences = 0;
  for (let i = 0; i < Math.max(ts.length, ours.length); i++) {
    if (ts[i]?.[1] === ours[i]?.[1]) continue;
    differences++;
    if (differences <= 4) console.log(`  ${ts[i]?.[0] ?? ours[i]?.[0]}\n    ts:    ${JSON.stringify(ts[i]?.[1])}\n    blood: ${JSON.stringify(ours[i]?.[1])}`);
  }
  if (process.env.PROOF_VERBOSE) for (const [what, text] of ts) console.log(`-- ${what}\n${text}`);
  failures += differences;
  const checkpoints = ts.filter(([what, text]) => what.startsWith("record") && text.startsWith("checkpoint.captured")).length;
  console.log(`${differences === 0 ? "same  " : "DIFFER"} ${name} (${ts.length} answers, ${checkpoints} checkpoints recorded)`);
};

for (const one of cases.filter((c) => c.name.includes(only))) {
  const logs: Array<Array<[string, string]>> = [];
  for (const start of [typescript, blood]) {
    const scratch = NodePath.join(NodeOs.tmpdir(), "turns");
    NodeFs.rmSync(scratch, { recursive: true, force: true });
    NodeFs.mkdirSync(scratch);
    const root = NodePath.join(scratch, "work");
    const place = one.setup(root, scratch);
    const project = NodeFs.existsSync(NodePath.join(root, "project")) ? NodePath.join(root, "project") : root;
    const database = NodePath.join(scratch, "state.sqlite");
    await seed(database, project, place);
    const server = await start(database);
    const log: Array<[string, string]> = [];
    const note = (what: string, text: string) => log.push([what, text.replaceAll(/T3-Head-Moved-At: \d+/g, "T3-Head-Moved-At: then")]);
    const state = (when: string) => {
      for (const dir of one.repositories) note(`${when}, refs of ${dir}`, refsOf(NodePath.join(root, dir)));
    };
    for (let ordinal = 1; ordinal <= TURNS; ordinal++) {
      note(`turn ${ordinal} baseline`, await server.baseline(ordinal - 1, ordinal === 4 ? 3 : undefined));
      one.turns[ordinal - 1]!(root, scratch);
      note(`turn ${ordinal} capture`, await server.capture(ordinal));
      state(`turn ${ordinal}`);
      note(`turn ${ordinal} diff`, await server.diff(ordinal - 1, ordinal));
    }
    // An at-least-once retry of a settled run records nothing more.
    await server.capture(TURNS);
    note("thread diff", await server.diff(0, TURNS));
    note("middle diff", await server.diff(1, 4));
    note("rewind", await server.rewind(one.rewind));
    state("rewound");
    for (const dir of one.repositories) {
      const full = NodePath.join(root, dir);
      note(`files of ${dir} after the rewind`, NodeFs.existsSync(NodePath.join(full, ".git")) ? folder(full) : "absent");
    }
    // A thread that goes on after a restart no longer knows how its folders were.
    await server.close();
    recorded(database).forEach((line, i) => note(`record ${i}`, line));
    logs.push(log);
  }
  const [ts, ours] = logs as [Array<[string, string]>, Array<[string, string]>];
  compare(one.name, ts, ours);
}
if ("budgets".includes(only)) compare("budgets of a baseline", await budgets(typescript), await budgets(blood));
console.log(`${cases.length} threads of ${TURNS} turns, ${failures} differences`);
process.exit(failures === 0 ? 0 : 1);
