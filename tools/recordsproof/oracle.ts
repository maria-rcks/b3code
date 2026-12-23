// node oracle.ts <file>...: makes up reads for each database (`<file>.cases.jsonl`) and writes the
// TypeScript store's answers (`<file>.ts.jsonl`). Runs from the checkout's apps/server/<dir>.
import * as fs from "node:fs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";

const json = (schema: any) => Schema.encodeEffect(Schema.toCodecJson(schema)) as (value: unknown) => Effect.Effect<any>;
const projection = json(OrchestrationV2ThreadProjection);
const messages = json(Schema.Array(OrchestrationV2ConversationMessage));
const sessions = json(Schema.Array(OrchestrationV2ProviderSession));
const providerThreads = json(Schema.Array(OrchestrationV2ProviderThread));
const run = json(OrchestrationV2Run);

const FIELDS = ["runs", "attempts", "nodes", "subagents", "providerSessions", "providerThreads", "providerTurns", "runtimeRequests", "messages", "plans", "turnItems", "checkpointScopes", "checkpoints", "contextHandoffs", "contextTransfers"];
const TABLES: Record<string, [string, string]> = {
  provider: ["provider_threads", "provider_thread_id"], turn: ["provider_turns", "provider_turn_id"], attempt: ["run_attempts", "attempt_id"],
  checkpoint: ["checkpoints", "checkpoint_id"], message: ["messages", "message_id"], run: ["runs", "run_id"], node: ["nodes", "node_id"], subagent: ["subagents", "subagent_id"],
};

let state = Number(process.env.SEED ?? 1);
const random = () => ((state = (state * 48271) % 2147483647) / 2147483647);
const chance = (p: number) => random() < p;
const pick = <A>(all: ReadonlyArray<A>) => all[Math.floor(random() * all.length)]!;
const some = <A>(all: ReadonlyArray<A>, p = 0.4) => all.filter(() => chance(p));

const RUN = ["preparing", "queued", "starting", "running", "waiting", "completed", "interrupted", "failed", "cancelled", "rolled_back"];
const ITEM = ["idle", "pending", "running", "waiting", "completed", "failed", "cancelled", "interrupted"];
const TYPES = ["user_message", "assistant_message", "error", "command_execution", "dynamic_tool", "subagent", "compaction", "todo_list", "notification", "handoff"];

const makeFilter = (ids: Record<string, ReadonlyArray<string>>) => {
  const makers: Array<[string, () => unknown]> = [
    ["providerThreadIds", () => some(ids.provider!)], ["providerTurnIds", () => some(ids.turn!)], ["providerTurnAttemptIds", () => some(ids.attempt!)],
    ["attemptIds", () => some(ids.attempt!)], ["checkpointIds", () => some(ids.checkpoint!)], ["messageRoles", () => some(["user", "assistant", "system"], 0.6)],
    ["recentMessageLimit", () => 1 + Math.floor(random() * 4)], ["monitorNotificationsOnly", () => true], ["delegatedTaskMessagesOnly", () => true],
    ["turnItemRunId", () => pick([...ids.run!, "none"])], ["messageIds", () => some(ids.message!)], ["messageRunIds", () => some(ids.run!)],
    ["turnItemRunIds", () => some([...ids.run!, null])], ["turnItemNodeIds", () => some(ids.node!)], ["runIds", () => some(ids.run!)], ["stopRunIds", () => some(ids.run!)],
    ["includeRestartContinuations", () => true], ["runStatuses", () => some(RUN)], ["includeLatestRun", () => true], ["latestRunLimit", () => 1 + Math.floor(random() * 3)],
    ["includeLatestExecutedRun", () => true], ["providerTurnThreadIds", () => some(ids.provider!)], ["latestProviderTurnOnly", () => true], ["latestProviderTurnUsageOnly", () => true],
    ["runtimeRequestStatuses", () => some(["pending", "resolved", "cancelled", "expired"])], ["contextTransferStatuses", () => some(["pending", "ready", "consumed", "failed"])],
    ["subagentIds", () => some(ids.subagent!)], ["subagentRunIds", () => some(ids.run!)], ["subagentChildThreadIds", () => some(ids.child!)], ["nodeIds", () => some(ids.node!)],
    ["nodeRunId", () => pick([...ids.run!, "none"])], ["turnItemRequestIds", () => some(ids.request!)], ["turnItemTypes", () => some(TYPES)], ["turnItemStatuses", () => some(ITEM)],
    ["omitSettledLeafNodes", () => true], ["omitSettledSubagents", () => (chance(0.5) ? true : { except: some(ids.subagent!, 0.6) })], ["omitSettledSubagentRecords", () => true],
    ["recentCommandRuns", () => ({ keepRunIds: some(ids.run!, 0.2), ...(chance(0.4) && ids.message!.length ? { keepMessageId: pick(ids.message!) } : {}), ...(chance(0.6) ? { omitOlderCompletedRuns: true } : {}) })],
  ];
  // Few at a time, or everything comes back empty.
  return Object.fromEntries(some(makers, pick([0.03, 0.06, 0.12])).map(([key, make]) => [key, make()]));
};
const COMMAND = {
  turnItemTypes: ["user_message", "error"], messageRoles: ["user"], omitSettledLeafNodes: true, omitSettledSubagents: true, omitSettledSubagentRecords: true, contextTransferStatuses: ["pending"],
};

const program = (file: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const cases: Array<string> = [];
    const out: Array<string> = [];
    const column = (query: string, ...args: ReadonlyArray<unknown>) => Effect.map(sql.unsafe<{ id: string }>(query, args as never), (rows) => rows.map((r) => r.id));
    const ask = (kind: string, threadId: string, input: object, answer: Effect.Effect<any, any, any>) =>
      Effect.gen(function* () {
        const name = String(cases.length);
        cases.push(JSON.stringify({ name, kind, threadId, ...input }));
        const value = yield* answer.pipe(Effect.catchCause((cause) => Effect.sync(() => { if (process.env.WHY) console.error(kind, JSON.stringify(input), String(cause).slice(0, 400)); return "error"; })));
        out.push(JSON.stringify([name, value]));
      });
    const threads = (yield* column("SELECT thread_id AS id FROM orchestration_v2_projection_threads ORDER BY thread_id")).slice(0, 25);
    for (const threadId of threads) {
      const ids: Record<string, ReadonlyArray<string>> = {};
      for (const [key, [table, col]] of Object.entries(TABLES)) ids[key] = (yield* column(`SELECT ${col} AS id FROM orchestration_v2_projection_${table} WHERE thread_id = ? ORDER BY ${col}`, threadId)).slice(0, 40);
      ids.child = yield* column("SELECT DISTINCT child_thread_id AS id FROM orchestration_v2_projection_subagents WHERE thread_id = ? AND child_thread_id IS NOT NULL ORDER BY 1", threadId);
      ids.request = yield* column("SELECT runtime_request_id AS id FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ? ORDER BY 1", threadId);
      const read = (fields: ReadonlyArray<string>, filter: object | undefined) =>
        ask("records", threadId, { fields, filter: filter ?? {} }, store.getThreadRecords(threadId as never, fields as never, filter as never).pipe(
          Effect.flatMap((r: any) => projection({ ...Object.fromEntries([...FIELDS, "visibleTurnItems"].map((f) => [f, []])), ...r, updatedAt: r.thread.updatedAt })),
        ));
      yield* read(FIELDS, undefined);
      const command = FIELDS.filter((f) => !["plans", "checkpoints", "contextHandoffs"].includes(f));
      yield* read(command, COMMAND);
      for (const recentCommandRuns of [{ keepRunIds: [] }, { keepRunIds: [], omitOlderCompletedRuns: true }]) yield* read(command, { ...COMMAND, recentCommandRuns });
      for (let i = 0; i < Number(process.env.CASES ?? 40); i++) yield* read(some(FIELDS, 0.4), makeFilter(ids));
      const messageIds = some(ids.message!);
      yield* ask("messagesById", threadId, { ids: messageIds }, Effect.flatMap(store.getMessagesById(threadId as never, messageIds as never), (m) => messages([...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1)))));
      yield* ask("nested", threadId, {}, store.listLiveNestedThreads(threadId as never));
      for (const shown of [false, true]) yield* ask("files", threadId, { shown }, store.getThreadAttachmentIds(threadId as never, { includeShownByLiveFork: shown }));
      yield* ask("threadFiles", threadId, {}, store.getThreadAttachmentIds(threadId as never));
      const instances = yield* column("SELECT DISTINCT provider_instance_id AS id FROM orchestration_v2_projection_provider_threads ORDER BY 1 LIMIT 3");
      for (const instance of [undefined, ...instances]) {
        yield* ask("context", threadId, instance === undefined ? {} : { instance }, Effect.flatMap(store.getThreadProviderContext(threadId as never, instance as never), (c) => Effect.all([sessions(c.providerSessions), providerThreads(c.providerThreads)])));
      }
      const taskIds = yield* column("SELECT DISTINCT json_extract(payload_json, '$.delegatedTaskId') AS id FROM orchestration_v2_projection_runs WHERE thread_id = ? AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL ORDER BY 1", threadId);
      for (const window of [1, 3, 50]) {
        yield* ask("controls", threadId, { ids: some(taskIds, 0.7), window }, Effect.gen(function* () {
          const c = yield* store.getDelegatedChildControls(threadId as never, { taskIds: JSON.parse(cases.at(-1)!).ids, windowSize: window });
          const p = yield* projection({ ...Object.fromEntries([...FIELDS, "visibleTurnItems"].map((f) => [f, []])), ...c, runsFloor: undefined, updatedAt: (c as any).thread.updatedAt });
          return [p, c.runsFloor === undefined ? null : yield* run(c.runsFloor)];
        }));
      }
      for (const task of ids.subagent!.slice(0, 5)) yield* ask("owner", threadId, { task }, store.findAppOwnedTaskThreadId(task as never));
    }
    fs.writeFileSync(`${file}.cases.jsonl`, cases.join("\n") + "\n");
    fs.writeFileSync(`${file}.ts.jsonl`, out.join("\n") + "\n");
  });

for (const file of process.argv.slice(2)) {
  const layer = ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provideMerge(Sqlite.layerFromPath(file)), Layer.provide(NodeServices.layer));
  try {
    await Effect.runPromise(program(file).pipe(Effect.provide(layer), Effect.scoped) as never);
  } catch (error) {
    console.error(file, String(error).slice(0, 300));
  }
}
