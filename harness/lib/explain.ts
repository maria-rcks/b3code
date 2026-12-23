// Why a run did not complete: what the server stored about it and what it logged about its thread.
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Server } from "./server.ts";

export class RunFailed extends Error {
  threadId: string;
  constructor(status: string, threadId: string) {
    super(`run ended ${status} (thread ${threadId})`);
    this.threadId = threadId;
  }
}

export const explain = (server: Server, threadId: string) => {
  const out: string[] = [];
  try {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    const rows = (table: string, more = "") =>
      (db.prepare(`select payload_json p from orchestration_v2_projection_${table} where thread_id = ? ${more}`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
    for (const run of rows("runs", "order by ordinal").slice(-4)) {
      out.push(`run ${run.ordinal} ${run.status} requested ${run.requestedAt} started ${run.startedAt} ended ${run.completedAt}`);
      for (const item of rows("turn_items", "order by ordinal").filter((i) => i.runId === run.id))
        out.push(`  ${item.type} ${item.status} ${item.updatedAt} ${JSON.stringify(item.failure ?? item.text ?? item.title ?? "").slice(0, 700)}`);
    }
    for (const e of db.prepare("select effect_type, status, attempt_count, last_error, updated_at from orchestration_v2_effect_outbox where thread_id = ? order by rowid desc limit 8").all(threadId) as any[])
      out.push(`effect ${e.effect_type} ${e.status} attempts ${e.attempt_count} ${e.updated_at} ${e.last_error ?? ""}`);
    for (const s of db.prepare("select payload_json p from orchestration_v2_projection_provider_sessions where provider_session_id in (select provider_session_id from orchestration_v2_projection_provider_session_bindings where thread_id = ?)").all(threadId) as any[]) {
      const session = JSON.parse(s.p);
      out.push(`session ${session.status} ${session.updatedAt} ${session.lastError ?? ""}`);
    }
    db.close();
  } catch (error) {
    out.push(`the database could not be read: ${error}`);
  }
  const log = fs.existsSync(server.logFile) ? fs.readFileSync(server.logFile, "utf8").split("\n") : [];
  out.push(...log.filter((line) => line.includes(threadId)).slice(-30), "last lines of the log:", ...log.slice(-12));
  return out.map((line) => `    ${line.slice(0, 1200)}`).join("\n");
};
