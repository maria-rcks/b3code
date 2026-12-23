// Reads saved server homes the way the TypeScript server does and reports every row it refuses:
// first each stored row through the schema the server decodes it with, then a running TypeScript
// server over the same home, asked for every thread.
//   (from a copy of harness/) node dbcheck.ts <home>...   where <home>/base/userdata/statev2.sqlite
// run.sh copies it next to the harness's lib/.
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { session } from "./lib/client.ts";
import { startFakeApi } from "./lib/fakeApi.ts";
import { start, target } from "./lib/server.ts";

const t3 = path.join(os.homedir(), "t3code");
const load = (p: string) => import(pathToFileURL(p).href);
const contracts = await load(path.join(t3, "packages/contracts/src/index.ts"));
const Schema = await load(createRequire(path.join(t3, "packages/contracts/src/index.ts")).resolve("effect/Schema"));
const { OrchestrationEffectRequestV2 } = await load(path.join(t3, "apps/server/src/orchestration-v2/EffectOutbox.ts"));

const json = (schema: any) => Schema.decodeUnknownSync(Schema.fromJsonString(schema));
const projections: Record<string, any> = {
  threads: "OrchestrationV2AppThreadJson", runs: "OrchestrationV2RunJson", run_attempts: "OrchestrationV2RunAttemptJson",
  nodes: "OrchestrationV2ExecutionNodeJson", subagents: "OrchestrationV2SubagentJson",
  provider_sessions: "OrchestrationV2ProviderSessionJson", provider_threads: "OrchestrationV2ProviderThreadJson",
  provider_turns: "OrchestrationV2ProviderTurnJson", runtime_requests: "OrchestrationV2RuntimeRequestJson",
  messages: "OrchestrationV2ConversationMessageJson", plans: "OrchestrationV2PlanArtifact",
  turn_items: "OrchestrationV2TurnItemJson", checkpoint_scopes: "OrchestrationV2CheckpointScopeJson",
  checkpoints: "OrchestrationV2CheckpointJson", context_handoffs: "OrchestrationV2ContextHandoffJson",
  context_transfers: "OrchestrationV2ContextTransferJson",
};
const eventSchema = Schema.decodeUnknownSync(contracts.OrchestrationV2DomainEventJson);
const projectEvent = Schema.decodeUnknownSync(contracts.ApplicationProjectEvent);

const totals = { homes: 0, rows: 0, events: 0, effects: 0, threads: 0, deletedThreads: 0, refused: 0 };
const refused: string[] = [];
const refuse = (home: string, what: string, error: unknown) => {
  totals.refused++;
  if (refused.length < 40) refused.push(`${path.basename(home)} ${what}: ${String((error as any)?.message ?? error).slice(0, 300)}`);
};

const rowsOf = (db: DatabaseSync, sql: string): any[] => {
  try {
    return db.prepare(sql).all() as any[];
  } catch (error) {
    if (/no such table/.test(String(error))) return [];
    throw error;
  }
};

const api = await startFakeApi();
for (const home of process.argv.slice(2)) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "dbcheck-"));
  fs.cpSync(home, copy, { recursive: true, verbatimSymlinks: true });
  const db = new DatabaseSync(path.join(copy, "base/userdata/statev2.sqlite"));
  totals.homes++;
  for (const [table, name] of Object.entries(projections)) {
    const decode = json(contracts[name]);
    for (const row of rowsOf(db, `select payload_json p from orchestration_v2_projection_${table}`)) {
      totals.rows++;
      try {
        decode(row.p);
      } catch (error) {
        refuse(home, `${table} ${row.p.slice(0, 160)}`, error);
      }
    }
  }
  for (const row of rowsOf(db, "select * from orchestration_events order by sequence")) {
    if (row.aggregate_kind !== "project" && !(row.application_event_version === 2 && row.aggregate_kind === "thread")) continue;
    totals.events++;
    try {
      const payload = JSON.parse(row.payload_json);
      const metadata = JSON.parse(row.metadata_json);
      if (row.aggregate_kind === "project") {
        projectEvent({
          sequence: row.sequence, eventId: row.event_id, type: row.event_type, aggregateKind: row.aggregate_kind,
          aggregateId: row.stream_id, occurredAt: row.occurred_at, commandId: row.command_id,
          causationEventId: row.causation_event_id, correlationId: row.correlation_id, payload, metadata,
        });
      } else {
        // A repeated prompt is stored as the sequence of the event that holds it.
        if (typeof payload.promptSequence === "number") {
          const anchor = db.prepare("select payload_json p from orchestration_events where sequence = ?").get(payload.promptSequence) as any;
          payload.prompt = JSON.parse(anchor.p).prompt;
          delete payload.promptSequence;
        }
        const event: any = { id: row.event_id, threadId: row.stream_id, type: row.event_type, occurredAt: row.occurred_at, payload };
        for (const key of ["runId", "nodeId", "driver", "providerInstanceId", "rawEventId"]) if (metadata[key] !== undefined) event[key] = metadata[key];
        eventSchema(event);
      }
    } catch (error) {
      refuse(home, `event ${row.event_type} ${row.payload_json.slice(0, 160)}`, error);
    }
  }
  const effect = json(OrchestrationEffectRequestV2);
  for (const row of rowsOf(db, "select payload_json p from orchestration_v2_effect_outbox")) {
    totals.effects++;
    try {
      effect(row.p);
    } catch (error) {
      refuse(home, `effect ${row.p.slice(0, 160)}`, error);
    }
  }
  const threads = rowsOf(db, "select thread_id id, json_extract(payload_json, '$.deletedAt') deleted from orchestration_v2_projection_threads");
  db.close();
  try {
    const server = await start(target("ts-src"), api.port, { root: copy });
    try {
      const { rpc } = await session(server);
      for (const { id, deleted } of threads) {
        if (deleted) totals.deletedThreads++;
        else totals.threads++;
        try {
          await rpc.call("orchestration.getThreadProjection", { threadId: id });
          if (deleted) refuse(home, `thread ${id}`, "a deleted thread was still served");
        } catch (error) {
          // A deleted thread is not found, and nothing else.
          if (!deleted || !String((error as any).message).includes("ProjectionStoreThreadNotFoundError")) refuse(home, `thread ${id}`, error);
        }
      }
      (rpc as any).socket.close();
    } finally {
      await server.stop();
    }
    for (const line of server.output().split("\n")) if (/SchemaError|ParseError|decode.*fail|Failed to decode/i.test(line)) refuse(home, "server log", line);
  } catch (error) {
    refuse(home, "TypeScript server start", error);
  }
  fs.rmSync(copy, { recursive: true, force: true });
}
api.stop();
for (const line of refused) console.log(line);
console.log(JSON.stringify(totals));
process.exit(totals.refused === 0 ? 0 : 1);
