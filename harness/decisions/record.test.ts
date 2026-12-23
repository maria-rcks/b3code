// Runs scenarios.mjs on the TypeScript orchestrator and writes what each command stored to
// golden.json, queue.json, threads.json, stops.json and delegation.json.
// record.sh copies it into apps/server/src/orchestration-v2 of a T3 Code checkout first.
import { it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { OrchestrationV2Command, OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { writeFileSync } from "node:fs";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/DecisionsHarness.ts";
import { instances, queue, scenarios } from "./decisions-scenarios.mjs";
import { threads } from "./decisions-threads.mjs";
import { stops } from "./decisions-stops.mjs";
import { delegation } from "./decisions-delegation.mjs";

const plan = (target: { model: string }) =>
  target.model === "restart" ? { type: "restart_session" }
    : target.model === "handoff" ? { type: "create_with_handoff" }
      : target.model === "reject" ? { type: "reject", reason: "This model needs a new thread." }
        : { type: "apply_on_next_turn" };
const adapterOf = (x: any) => ({ instanceId: x.id, driver: x.driver, getCapabilities: () => Effect.succeed(x.capabilities), planSelectionTransition: ({ target }: any) => Effect.succeed(plan(target)), openSession: () => Effect.die("no provider here") });
const registry = Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
  get: (id: string) => {
    const x = instances.find((i: any) => i.id === id);
    return x === undefined ? Effect.fail(new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId: id as never })) : Effect.succeed(adapterOf(x));
  },
  list: () => Effect.succeed(instances.map((i: any) => i.id)),
  getMetadata: (id: string) => {
    const x = instances.find((i: any) => i.id === id);
    return x === undefined ? Effect.fail(new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId: id as never })) : Effect.succeed({ driver: x.driver, continuationKey: x.key, enabled: true, capabilities: x.capabilities });
  },
} as never);

const decodeEvent = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2DomainEvent));
const decodeClientCommand = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2Command));
/** The server's own commands have no exported schema; a scenario marks them and they are used as written,
 * but for the times a settled subagent brings. */
const decodeCommand = ({ internal, ...command }: any): any => {
  if (internal !== true) return decodeClientCommand(command);
  if (command.subagent?.stoppedAt === undefined) return command;
  const { stoppedAt, outcome, ...subagent } = command.subagent;
  return { ...command, subagent: { ...subagent, stoppedAt: DateTime.makeUnsafe(stoppedAt), outcome: { ...outcome, completedAt: DateTime.makeUnsafe(outcome.completedAt) } } };
};

/** Keys sorted, random ids numbered in order of appearance, times of this run as `T`. */
const normalizer = () => {
  const ids = new Map<string, string>();
  const text = (s: string) =>
    /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s) && !s.startsWith("2026-01-0") && !s.startsWith("2099")
      ? "T"
      : s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
          if (!ids.has(id)) ids.set(id, `#${ids.size + 1}`);
          return ids.get(id)!;
        });
  const value = (v: any): any =>
    typeof v === "string" ? text(v)
      : Array.isArray(v) ? v.map(value)
        : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, value(v[k])]))
          : typeof v === "number" && v > 1.76e12 ? "T"
            : v;
  return value;
};

const sets = { golden: scenarios, queue, threads, stops, delegation } as Record<string, Array<any>>;
const wanted = Object.keys(sets).filter((name) => !process.env.ONLY || process.env.ONLY.split(",").includes(name));
const golden = Object.fromEntries(wanted.map((name) => [name, [] as Array<unknown>])) as Record<string, Array<unknown>>;
for (const [file, written] of wanted.flatMap((name) => sets[name]!.map((s) => [name, s] as const))) {
  const scenario = JSON.parse(JSON.stringify(written).replace(/"@(\w+)"/g, (_, id) => JSON.stringify(instances.find((x: any) => x.id === id)!.capabilities)).replace(/"x\*(\d+)"/g, (_, n) => `"${"x".repeat(Number(n))}"`));
  const database = SqlitePersistence.layerMemory;
  const live = new Map<string, any>();
  for (const e of scenario.seed) if (e.type === "provider-session.attached" && scenario.live?.includes(e.payload.id)) live.set(e.payload.id, e.payload);
  const layer = Layer.mergeAll(
    database,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database)),
    ProviderReplayHarness.layerWithRegistry({ name: "decisions" }, registry, { databaseLayer: database, runEffectWorker: false, runContinuationWorker: scenario.settles === true, session: (id: string) => {
      const row = live.get(id);
      return row === undefined ? Option.none() : Option.some({ providerSession: row, hasPendingBackgroundWork: Effect.succeed(scenario.busy?.includes(id) ?? false), hasPendingBackgroundWorkForThread: () => Effect.succeed(scenario.busy?.includes(id) ?? false), ...(scenario.applies?.includes(id) ? { applyModelSelection: () => Effect.void } : {}) });
    } } as never),
  );
  it.live(scenario.name, () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      for (const p of scenario.projects ?? []) yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at, archived_at) VALUES (${p.id}, ${p.id}, ${p.root}, '[]', '2026-01-02T03:04:05.678Z', '2026-01-02T03:04:05.678Z', ${p.deletedAt ?? null}, ${p.archivedAt ?? null})`;
      yield* sink.write({ events: scenario.seed.map((e: unknown) => decodeEvent(e)) });
      const value = normalizer();
      const results: Array<unknown> = [];
      let after = (yield* sql<{ n: number }>`SELECT MAX(sequence) AS n FROM orchestration_events`)[0]!.n;
      let effectRow = 0;
      for (const command of scenario.commands) {
        if (command.events !== undefined) {
          yield* sink.write({ events: command.events.map((e: unknown) => decodeEvent(e)) });
        } else {
          const sent = orchestrator.dispatch(decodeCommand(command));
          yield* (scenario.limit === undefined ? sent : sent.pipe(Effect.provideService(DispatchModeLimit, scenario.limit))).pipe(Effect.exit);
        }
        // The server reacts on fibers of its own: done once nothing was written for a while.
        if (command.events !== undefined || scenario.settles === true)
          for (let quiet = 0, last = -1; quiet < 4; ) {
            yield* Effect.sleep("100 millis");
            const { n } = (yield* sql<{ n: number }>`SELECT (SELECT MAX(sequence) FROM orchestration_events) + (SELECT COUNT(*) FROM orchestration_v2_effect_outbox) AS n`)[0]!;
            quiet = n === last ? quiet + 1 : 0;
            last = n;
          }
        const events = yield* sql<any>`SELECT sequence, command_id, event_id, stream_id, event_type, payload_json, metadata_json FROM orchestration_events WHERE sequence > ${after} ORDER BY sequence`;
        after = events.at(-1)?.sequence ?? after;
        const effects = yield* sql<any>`SELECT rowid AS n, effect_id, command_id, thread_id, payload_json FROM orchestration_v2_effect_outbox WHERE rowid > ${effectRow} ORDER BY rowid`;
        effectRow = effects.at(-1)?.n ?? effectRow;
        const receipt = (yield* sql<any>`SELECT status, error FROM orchestration_command_receipts WHERE command_id = ${command.commandId ?? ""}`)[0];
        results.push(value({
          receipt: receipt === undefined ? "none" : (receipt.error ?? receipt.status),
          events: events.map((e: any) => ({ id: e.event_id, command: e.command_id, thread: e.stream_id, type: e.event_type, more: JSON.parse(e.metadata_json), payload: JSON.parse(e.payload_json) })),
          effects: effects.map((e: any) => ({ id: e.effect_id, command: e.command_id, thread: e.thread_id, request: JSON.parse(e.payload_json) })),
        }));
      }
      golden[file]!.push({ ...written, results });
    }).pipe(Effect.provide(layer as never), Effect.scoped) as never,
  );
}
it("writes the golden files", () => {
  for (const file of wanted)
    writeFileSync(`${process.env.GOLDEN!}/${file}.json`, `{"instances":${JSON.stringify(instances)},"scenarios":[\n${golden[file]!.map((g) => JSON.stringify(g)).join(",\n")}\n]}\n`);
});
