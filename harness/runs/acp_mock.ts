// The TypeScript adapter tests' own mock agent (apps/server/scripts/acp-mock-agent.ts) through both
// running servers, as a local ACP Registry agent, comparing what each stored. A row of the table is
// the env the TypeScript test sets; the expected rows are whatever TypeScript stores.
//   [ONLY=name,name] node runs/acp_mock.ts <server> [<other>]     (default: ts-src blood)
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createProject, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { CHECKOUT, removeRoot, start, target } from "../lib/server.ts";

const names = process.argv.slice(2);
const [left = "ts-src", right = "blood"] = names;

interface Row {
  env?: Record<string, string>;
  mode?: string;
  plan?: boolean;
  prompts?: string[];
  decision?: string;
  restart?: boolean;
  /** Never stopped for being quiet. */
  patient?: boolean;
  /** Plan mode from the second prompt on. */
  planAfter?: boolean;
  /** The scripted Claude agent (acp/claude.mjs) under the name T3 knows it by. */
  claude?: boolean;
  /** Runs the agent starts by itself after the prompt's. */
  wakes?: number;
}
const hang = { T3_ACP_HANG_PROMPT_FOREVER: "1" };
const table: Record<string, Row> = {
  plain: { prompts: ["hello", "again"] },
  toolCalls: { env: { T3_ACP_EMIT_TOOL_CALLS: "1" } },
  toolCallsApproval: { env: { T3_ACP_EMIT_TOOL_CALLS: "1" }, mode: "approval-required" },
  toolCallsDeclined: { env: { T3_ACP_EMIT_TOOL_CALLS: "1" }, mode: "approval-required", decision: "decline" },
  toolCallsAlways: { env: { T3_ACP_EMIT_TOOL_CALLS: "1" }, mode: "approval-required", decision: "acceptForSession" },
  interleaved: { env: { T3_ACP_EMIT_INTERLEAVED_ASSISTANT_TOOL_CALLS: "1" } },
  fidelity: { env: { T3_ACP_EMIT_V2_FIDELITY: "1" } },
  notice: { env: { T3_ACP_EMIT_NOTICE: "1" } },
  placeholders: { env: { T3_ACP_EMIT_GENERIC_TOOL_PLACEHOLDERS: "1" } },
  emptyBash: { env: { T3_ACP_EMIT_EMPTY_SUCCESSFUL_BASH: "1" } },
  emptyBashHang: { env: { T3_ACP_EMIT_EMPTY_SUCCESSFUL_BASH_THEN_HANG: "1" } },
  backgroundDuringAnswer: { env: { T3_ACP_EMIT_BACKGROUND_TOOL_DURING_ANSWER: "1" } },
  elicitation: { env: { T3_ACP_EMIT_ELICITATION: "1" } },
  elicitationMcp: { env: { T3_ACP_EMIT_MCP_TOOL_APPROVAL_ELICITATION: "1" } },
  elicitationMcpAsked: { env: { T3_ACP_EMIT_MCP_TOOL_APPROVAL_ELICITATION: "1" }, mode: "approval-required" },
  trackedExecute: { env: { T3_ACP_EMIT_TRACKED_TOOL_CALL_KIND_THEN_HANG: "execute" }, mode: "approval-required" },
  trackedOther: { env: { T3_ACP_EMIT_TRACKED_TOOL_CALL_KIND_THEN_HANG: "other" }, mode: "approval-required" },
  compaction: { env: { T3_ACP_COMPACTION_PROMPT_ORDINALS: "1" }, prompts: ["hello", "again"] },
  openCompaction: { env: { T3_ACP_OPEN_COMPACTION_PROMPT_ORDINALS: "1" }, prompts: ["hello", "again"] },
  compactCommand: { env: { T3_ACP_LOADED_COMMANDS: "compact", T3_ACP_AVAILABLE_COMMANDS: "1" }, prompts: ["hello", "/compact"] },
  failPrompt: { env: { T3_ACP_FAIL_PROMPT: "1" }, prompts: ["hello", "again"] },
  failSecondPrompt: { env: { T3_ACP_FAIL_PROMPT_ORDINAL: "2" }, prompts: ["hello", "again", "more"] },
  foreignUpdates: { env: { T3_ACP_EMIT_FOREIGN_SESSION_UPDATES: "1" } },
  stopHanging: { env: hang, prompts: ["hello", "again"] },
  stopDroppedCancel: { env: { T3_ACP_COMPLETE_FIRST_PROMPT_ON_CANCEL: "1", ...hang } },
  restartLoads: { prompts: ["hello", "again"], restart: true },
  restartLoadFails: { env: { T3_ACP_FAIL_LOAD_SESSION: "1" }, prompts: ["hello", "again"], restart: true },
  restartReplays: { env: { T3_ACP_EMIT_LOAD_REPLAY: "1" }, prompts: ["hello", "again"], restart: true },
  restartLoadsLate: { patient: true, env: { T3_ACP_DELAY_LOAD_SESSION_AFTER_REPLAY: "1", T3_ACP_EMIT_LOAD_REPLAY: "1" }, prompts: ["hello", "again"], restart: true },
  planMode: { plan: true },
  planSwitch: { planAfter: true, prompts: ["hello", "now plan", "more"] },
  terminalTail: { env: { T3_ACP_EMIT_TERMINAL_OUTPUT_BYTES: "400000" } },
  editAsked: { env: { T3_ACP_EMIT_EDIT_UPDATES_THEN_REQUEST: JSON.stringify([{ sessionUpdate: "tool_call", toolCallId: "edit-tracked", title: "Edit", kind: "edit", status: "pending", locations: [{ path: "/etc/elsewhere" }] }, { sessionUpdate: "tool_call_update", toolCallId: "edit-tracked", status: "in_progress" }]) }, mode: "auto-accept-edits" },
  editUnread: { env: { T3_ACP_EMIT_EDIT_UPDATES_THEN_REQUEST: JSON.stringify([{ sessionUpdate: "tool_call", toolCallId: "edit-tracked", title: "Edit", kind: "edit", status: "pending" }, { sessionUpdate: "tool_call_update", toolCallId: "edit-tracked", status: 7, locations: [{ path: "/etc/elsewhere" }] }]) }, mode: "auto-accept-edits" },
  idleError: { env: { T3_ACP_IDLE_ERROR: "model overloaded" }, prompts: ["hello", "again"] },
  hangClose: { env: { T3_ACP_HANG_CLOSE_SESSION: "1" } },
  form: { env: { T3_ACP_EMIT_ELICITATION: "1", T3_ACP_ELICITATION_SCHEMA: JSON.stringify({ type: "object", properties: { name: { type: "string", title: "Name", enum: ["a", "b"] }, many: { type: "array", title: "Many", items: { type: "string", enum: ["x", "y"] } } }, required: ["name"] }) } },
  claudeBackground: { claude: true, prompts: ["BACKGROUND"], wakes: 1 },
  claudeNested: { claude: true, prompts: ["NESTED"], wakes: 1 },
  claudeRefusal: { claude: true, prompts: ["REFUSE"] },
  claudeChildApproval: { claude: true, prompts: ["APPROVAL"], wakes: 1, mode: "approval-required" },
  claudeHandoff: { claude: true, prompts: ["HANDOFF", "AGAIN"] },
  claudeStop: { claude: true, prompts: ["STOPME", "hello"] },
  claudeExit: { claude: true, patient: true, prompts: ["EXIT"] },
  claudeStopRefused: { claude: true, prompts: ["KEEP"], wakes: 0.5 },
  claudeProvisional: { claude: true, prompts: ["PROVISIONAL"] },
};

const only = process.env.ONLY ? process.env.ONLY.split(",") : undefined;
const mock = path.join(CHECKOUT, "apps/server/scripts/acp-mock-agent.ts");

async function run(name: string, rowName: string, row: Row) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "acp-mock-"));
  const command = path.join(bin, row.claude ? "claude-agent-acp" : "mock-agent");
  if (row.claude) {
    fs.copyFileSync(path.join(import.meta.dirname, "../acp/claude.mjs"), command);
    fs.chmodSync(command, 0o755);
  } else fs.writeFileSync(command, `#!/bin/sh\nexport T3_ACP_REQUEST_LOG_PATH=${bin}/requests.$$\nexec ${process.execPath} ${mock} "$@"\n`, { mode: 0o755 });
  const environment = Object.entries(row.env ?? {}).map(([n, value]) => ({ name: n, value, sensitive: false }));
  const settings = { providerInstances: { acpRegistry: { driver: "acpRegistry", enabled: true, environment, config: { source: "local", commandPath: command } } } };
  const api = await startFakeApi();
  let server = await start(target(name), api.port, { settings });
  let { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  const threadId = randomUUID();
  const rows = (tableName: string): any[] => {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      return (db.prepare(`select payload_json p from orchestration_v2_projection_${tableName} where thread_id = ?`).all(threadId) as any[]).map((r) => JSON.parse(r.p));
    } finally {
      db.close();
    }
  };
  const dispatch = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
  await dispatch("thread.create", { threadId, projectId, title: "acp", modelSelection: { instanceId: "acpRegistry", model: "default" }, runtimeMode: row.mode ?? "full-access", interactionMode: row.plan ? "plan" : "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" });
  const notes: string[] = [];
  const prompts = row.prompts ?? ["hello"];
  for (const [at, text] of prompts.entries()) {
    if (at === 1 && row.planAfter) await dispatch("thread.interaction-mode.set", { threadId, interactionMode: "plan" });
    if (at > 0 && row.restart) {
      await server.stop();
      server = await start(target(name), api.port, { root: server.root, settings });
      ({ rpc } = await session(server));
      await reportActivity(rpc, server.project);
    }
    const messageId = randomUUID();
    await dispatch("message.dispatch", { threadId, messageId, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
    let seen = "";
    let since = Date.now();
    let stopped = false;
    const answered = new Set<string>();
    for (const end = Date.now() + 40_000; ; await sleep(50)) {
      const current = rows("runs").find((r) => r.userMessageId === messageId);
      if (current && TERMINAL_RUN.has(current.status)) break;
      if (Date.now() > end) {
        notes.push(`prompt ${at + 1} never ended (${current?.status})`);
        break;
      }
      const request = rows("runtime_requests").find((r) => r.status === "pending" && !answered.has(r.id));
      if (request) {
        answered.add(request.id);
        const item = rows("turn_items").find((i) => i.requestId === request.id);
        const answers = Object.fromEntries((item?.questions ?? []).map((q: any) => [q.id, q.multiSelect ? [q.options?.[0]?.value ?? q.options?.[0]?.label] : (q.options?.[0]?.value ?? q.options?.[0]?.label ?? "x")]));
        await dispatch("runtime-request.respond", { threadId, requestId: request.id, ...(request.kind === "user_input" ? { answers } : { decision: row.decision ?? "accept" }) });
        since = Date.now();
        continue;
      }
      const now = JSON.stringify(rows("turn_items").map((i) => [i.type, i.status, i.text]));
      if (now !== seen) {
        seen = now;
        since = Date.now();
      } else if (!row.patient && !stopped && current?.status === "running" && Date.now() - since > 5000) {
        stopped = true;
        await dispatch("run.interrupt", { threadId, runId: current.id });
        notes.push(`prompt ${at + 1} stopped`);
      }
    }
    await sleep(1000);
  }
  // Turns the agent starts by itself, and what they leave.
  if (row.wakes) {
    if (row.wakes < 1) await sleep(12_000);
    const end = Date.now() + 25_000;
    const answered = new Set<string>();
    let quiet = 0;
    let seen = "";
    while (Date.now() < end && quiet < 60) {
      await sleep(50);
      const request = rows("runtime_requests").find((r) => r.status === "pending" && !answered.has(r.id));
      if (request) {
        answered.add(request.id);
        await dispatch("runtime-request.respond", { threadId, requestId: request.id, decision: row.decision ?? "accept" });
      }
      const runs = rows("runs");
      const now = JSON.stringify([runs.map((r) => r.status), rows("turn_items").map((i) => [i.type, i.status])]);
      const settled = runs.length > row.wakes && runs.every((r) => TERMINAL_RUN.has(r.status));
      quiet = settled && now === seen ? quiet + 1 : 0;
      seen = now;
    }
  }
  const roots = [server.root, server.project, bin, CHECKOUT];
  const keep = ["type", "status", "title", "text", "input", "output", "changes", "pattern", "results", "message", "steps", "markdown", "questions", "requestKind", "prompt", "toolName", "level", "streaming", "phase", "fileName", "exitCode", "viewedImagePath", "options", "inputIntent", "summary"];
  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") return roots.reduce((s, r) => s.split(r).join("<root>"), value).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, scrub(v)]));
    return value;
  };
  const items = rows("turn_items")
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((i) => scrub({ ...Object.fromEntries(keep.filter((k) => i[k] !== undefined && i[k] !== null).map((k) => [k, i[k]])), ...(i.failure ? { failure: [i.failure.class, i.failure.message, i.failure.code] } : {}) }));
  if (process.env.DUMP) console.log("LOG", name, server.output().split("\n").filter((l) => / WARN | ERROR /.test(l)).slice(-12).join("\n"));
  if (process.env.DUMP) console.log("DUMP", name, rowName, JSON.stringify({ plans: rows("plans").map((p) => [p.id, p.status]), turns: rows("provider_turns").map((t) => [t.ordinal, t.status, t.nativeTurnRef?.nativeId]), runs: rows("runs").map((r) => r.status), items: process.env.DUMP === "2" ? rows("turn_items").sort((a, b) => a.ordinal - b.ordinal) : items.map((i: any) => [i.type, i.status, i.text ?? i.message ?? i.failure]) }));
  // What each process that ran a turn was told, in order. Probes never prompt.
  const sent = fs
    .readdirSync(bin)
    .filter((f) => f.startsWith("requests."))
    .map((f) => path.join(bin, f))
    .sort((a, b) => fs.statSync(a).birthtimeMs - fs.statSync(b).birthtimeMs)
    .map((f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
    .filter((lines) => lines.some((m) => m.method === "session/prompt"))
    .map((lines) =>
      lines
        .filter((m) => m.method !== "initialize")
        .map((m) => {
          const { mcpServers, ...params } = m.params ?? {};
          return m.method ? [m.method, params] : ["answer", m.result ?? m.error];
        }),
    );
  const childRows = (childId: string): any[] => {
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      return (db.prepare("select payload_json p from orchestration_v2_projection_turn_items where thread_id = ?").all(childId) as any[]).map((r) => JSON.parse(r.p));
    } finally {
      db.close();
    }
  };
  const children = rows("subagents").map((s) => ({
    status: s.status,
    title: s.title,
    result: s.result,
    items: childRows(s.childThreadId)
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((i) => scrub({ ...Object.fromEntries(keep.filter((k) => i[k] !== undefined && i[k] !== null).map((k) => [k, i[k]])), ...(i.failure ? { failure: [i.failure.class, i.failure.message, i.failure.code] } : {}) })),
  }));
  const out = {
    sent: scrub(sent),
    children,
    wokeBy: rows("messages").filter((m) => m.notification).map((m) => m.notification.summary),
    runs: rows("runs").sort((a, b) => a.ordinal - b.ordinal).map((r) => r.status),
    requests: rows("runtime_requests").map((r) => `${r.kind} ${r.status}`).sort(),
    plans: rows("plans").map((p) => scrub({ kind: p.kind, status: p.status, steps: p.steps, markdown: p.markdown })),
    usage: rows("provider_turns").sort((a, b) => a.ordinal - b.ordinal).map((t) => scrub([t.status, t.turnTokenUsage?.usageStatus, t.turnTokenUsage?.inputTokens])),
    items,
    notes,
  };
  await server.stop();
  api.stop();
  removeRoot(server);
  fs.rmSync(bin, { recursive: true, force: true });
  return out;
}

/** The first place two values differ. */
function difference(a: any, b: any, at = ""): string | undefined {
  if (JSON.stringify(a) === JSON.stringify(b)) return undefined;
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference(a[key], b[key], `${at}.${key}`);
      if (found) return found;
    }
  }
  return `${at}: ${left} ${JSON.stringify(a)?.slice(0, 300)} | ${right} ${JSON.stringify(b)?.slice(0, 300)}`;
}

let failed = 0;
const wanted = Object.entries(table).filter(([n]) => !only || only.includes(n));
const queue = [...wanted];
await Promise.all(
  Array.from({ length: Number(process.env.JOBS ?? 3) }, async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      const [rowName, row] = next;
      try {
        let [a, b] = [await run(left, rowName, row), await run(right, rowName, row)];
        let found = difference(a, b);
        // A loaded machine can end a run before its last write: a difference is measured again.
        if (found) {
          [a, b] = [await run(left, rowName, row), await run(right, rowName, row)];
          found = difference(a, b);
        }
        if (found) failed++;
        if (found && process.env.BOTH) console.log("BOTH", left, JSON.stringify(a), "\nBOTH", right, JSON.stringify(b));
        console.log(found ? `DIFF ${rowName} ${found}` : `same ${rowName}: ${a.runs}, ${a.items.length} items`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${rowName}: ${String(error).slice(0, 300)}`);
      }
    }
  }),
);
console.log(`${wanted.length - failed} of ${wanted.length} the same`);
process.exit(failed ? 1 : 0);
