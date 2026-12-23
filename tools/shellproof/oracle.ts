// node oracle.ts <file>...: writes `<file>.ts.jsonl`, what the TypeScript stores answer for the same
// reads main.blood makes. Runs from the checkout's apps/server/<dir>.
import * as fs from "node:fs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { OrchestrationV2ShellSnapshot, OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as EventStore from "../src/persistence/OrchestrationEventStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import { loadSubscriberShellSnapshot } from "../src/orchestration-v2/ShellStream.ts";
import { NodeServices } from "@effect/platform-node";

const encodeSnapshot = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ShellSnapshot));
const encodeShells = Schema.encodeEffect(Schema.toCodecJson(Schema.Array(OrchestrationV2ThreadShell)));

const program = (out: Array<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const events = yield* EventStore.OrchestrationEventStore;
    const line = (name: string, value: unknown) => out.push(JSON.stringify([name, value]));
    const shells = (name: string, read: Effect.Effect<any, any, any>) =>
      read.pipe(
        Effect.flatMap((list) => encodeShells(list)),
        Effect.catchCause(() => Effect.succeed("error" as unknown)),
        Effect.map((value) => line(name, value)),
      );
    const both = (options: ProjectionStore.ShellSnapshotOptions) =>
      Effect.map(store.getShellSnapshot(options), (s) => [...s.threads, ...s.archivedThreads]);
    for (const omitIdleSubagents of [false, true])
      for (const omitOlderSettled of [false, true]) {
        const key = `${omitIdleSubagents}:${omitOlderSettled}`;
        const got = yield* loadSubscriberShellSnapshot({
          sql,
          listShellIndex: store.listActiveShellIndex(),
          readThreads: (threadIds) =>
            store.readShellSnapshot({ location: "active", ...(threadIds === undefined ? {} : { threadIds }) }),
          listProjects: projects.listShells(),
          latestSequence: events.latestApplicationSequence,
          options: { omitIdleSubagents, omitOlderSettled },
        }).pipe(
          Effect.flatMap((s) => Effect.map(encodeSnapshot(s.snapshot), (json) => ({ json, ids: [...s.subagentThreadIds].sort() }))),
          Effect.catchCause((cause) => Effect.sync(() => { if (process.env.WHY) console.error(String(cause)); return null; })),
        );
        if (got === null) line(`active:${key}`, "error");
        else {
          line(`active:${key}`, got.json);
          line(`subagents:${key}`, got.ids);
        }
      }
    yield* shells("archive", Effect.map(store.getShellSnapshot({ location: "archive" }), (s) => s.archivedThreads));
    const ids = (yield* sql<{ id: string }>`SELECT thread_id AS id FROM orchestration_v2_projection_threads ORDER BY thread_id`).map((r) => r.id);
    for (const id of ids.slice(0, 60)) {
      yield* shells(`thread:${id}`, Effect.map(store.getThreadShell(id as never), (s) => (s === null ? [] : [s])));
      yield* shells(`family:${id}`, both({ location: "active", familyOf: id as never }));
    }
    const paths = yield* sql<{ p: string }>`SELECT DISTINCT json_extract(payload_json, '$.worktreePath') AS p FROM orchestration_v2_projection_threads WHERE json_extract(payload_json, '$.worktreePath') IS NOT NULL ORDER BY 1 LIMIT 20`;
    for (const { p } of paths) yield* shells(`worktree:${p}`, both({ worktreePath: p }));
  });

for (const file of process.argv.slice(2)) {
  const out: Array<string> = [];
  const layer = Layer.mergeAll(ProjectionStore.layer, ProjectStore.layer, EventStore.layer).pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(Sqlite.layerFromPath(file)),
    Layer.provide(NodeServices.layer),
  );
  try {
    await Effect.runPromise(program(out).pipe(Effect.provide(layer), Effect.scoped) as never);
    fs.writeFileSync(`${file}.ts.jsonl`, out.join("\n") + "\n");
  } catch (error) {
    console.error(file, String(error).slice(0, 300));
  }
}
