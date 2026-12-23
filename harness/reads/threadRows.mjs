// Random stored threads: every collection of a projection with the columns the servers select by, and the events
// that would have produced it. Rows go straight into the database, so any state can be compared, also ones a
// restart would settle.
const P = "orchestration_v2_projection_";
const EVENT_OF = { runs: "run.updated", run_attempts: "run-attempt.updated", nodes: "node.updated", subagents: "subagent.updated", provider_threads: "provider-thread.updated", provider_turns: "provider-turn.updated", runtime_requests: "runtime-request.updated", messages: "message.updated", plans: "plan.updated", turn_items: "turn-item.updated", checkpoint_scopes: "checkpoint-scope.created", checkpoints: "checkpoint.captured", context_handoffs: "context-handoff.updated", context_transfers: "context-transfer.updated" };

export const random = (seedValue) => {
  let seed = seedValue;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
  const int = (n) => Math.floor(rnd() * n);
  return { rnd, int, pick: (xs) => xs[int(xs.length)], chance: (p) => rnd() < p };
};

/**
 * One thread's rows. Options: runs, items (most per run), work (rows of finished work in some runs), live (the last
 * run is at work), wakes, big (long texts), fork ({ thread, run } of its source), imported, deleted, sideChat.
 */
export const randomThread = (r, id, o = {}) => {
  const { int, pick, chance } = r;
  const rows = [];
  const events = [];
  let clock = Date.parse("2026-11-01T00:00:00.000Z") + int(1e9);
  const time = () => new Date((clock += chance(0.1) ? 0 : 1 + int(900))).toISOString();
  const maybe = (key, make, p = 0.5) => (chance(p) ? { [key]: make() } : {});
  const ref = () => pick([null, { driver: "codex", nativeId: `n${int(99)}`, strength: "strong" }]);
  const text = () => pick(["", "short", "é進👍 \"quoted\" \\ \n\t\u0001 end", "x".repeat(200 + int(3000)), o.big && chance(0.3) ? "ab進".repeat(int(30_000)) : "line\n".repeat(int(60))]);
  const model = { instanceId: "codex", model: "gpt-5.4" };
  const put = (table, columns, payload, runId, threadColumn = "thread_id") => {
    rows.push([table, { ...(threadColumn ? { [threadColumn]: id } : {}), ...columns, payload_json: JSON.stringify(payload) }]);
    if (EVENT_OF[table]) events.push({ type: EVENT_OF[table], at: time(), payload, runId });
  };

  const created = time();
  const thread = {
    createdBy: "user", creationSource: "web", id, projectId: "p", title: `Thread ${id}`, providerInstanceId: "codex", modelSelection: model, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
    activeProviderThreadId: null, ...(o.imported ? { historyOrigin: "v1_import" } : {}),
    lineage: { parentThreadId: o.fork?.thread ?? null, relationshipToParent: o.fork ? "fork" : null, rootThreadId: o.fork?.thread ?? id, ...(o.sideChat ? { sideChat: true } : {}) },
    forkedFrom: o.fork ? { type: "run", threadId: o.fork.thread, runId: o.fork.run } : null,
    createdAt: created, updatedAt: created, archivedAt: null, autoSettleDisabledAt: created, deletedAt: o.deleted ? created : null,
  };
  let ordinal = 0;
  // Unique, and in no order that a server could lean on.
  let made = 0;
  const token = () => `${int(1e6)}-${++made}`;
  const base = (runId, nodeId, providerThreadId, providerTurnId, status) => ({ id: `${id}:item:${++ordinal}`, threadId: id, runId, nodeId, providerThreadId, providerTurnId, nativeItemRef: ref(), parentItemId: null, ordinal, status, title: pick([null, "A title"]), startedAt: pick([null, time()]), completedAt: status === "completed" ? time() : null, updatedAt: time() });
  const item = (payload, inline = 0) => put("turn_items", { turn_item_id: payload.id, run_id: payload.runId, node_id: payload.nodeId, provider_thread_id: payload.providerThreadId, provider_turn_id: payload.providerTurnId, parent_item_id: payload.parentItemId, ordinal: payload.ordinal, type: payload.type, status: payload.status, updated_at: payload.updatedAt, inline_work_output: inline }, payload, payload.runId);
  const message = (runId, nodeId, role, body, extra = {}) => {
    const m = { ...extra, createdBy: extra.createdBy ?? (role === "user" ? "user" : "agent"), creationSource: extra.creationSource ?? "web", id: `${id}:message:${token()}`, threadId: id, runId, nodeId, role, text: body, attachments: [], streaming: extra.streaming ?? false, createdAt: time(), updatedAt: time() };
    put("messages", { message_id: m.id, run_id: runId, node_id: nodeId, role, streaming: m.streaming ? 1 : 0, created_at: m.createdAt, updated_at: m.updatedAt, search_text: body }, m, runId);
    return m;
  };
  const output = () => pick([() => text(), () => ({ content: [{ type: "text", text: JSON.stringify({ threadId: "t9", taskId: "k", status: "rolled_back", linkedCount: 2, created: true, state: "open" }) }] }), () => ({ structuredContent: { thread: { threadId: "t1", title: " T ", link: "https://a.b" }, threads: [{ threadId: "a" }, { status: "rolled_back" }] } }), () => ({ isError: true, content: "broken" }), () => ({ guides: [{ outcome: "started" }], checks: [{ rerun: true }], sentMessage: "hello" }), () => null, () => [], () => ({ htmlRender: { attachmentId: "a", title: " Page ", height: 90.5, heights: [[640, 300.4], [320, 5000]] } }), () => ({ error: null, output: "x\nCommand output:\n{\"messageId\":\"m\"}" })])();
  const files = () => Array.from({ length: chance(0.1) ? 190 + int(30) : int(5) }, (_, i) => ({ path: `src/f${i}.ts`, kind: "modified", additions: int(9), deletions: int(9) }));
  const work = (b) => pick([
    () => ({ ...b, type: "command_execution", input: pick(["ls", text()]), ...maybe("output", () => pick([text(), "Exit code: 2", "zsh: command not found: x", "exit code 0", "exited with exit code 12a", "The term 'x' is not recognized"])), ...maybe("exitCode", () => int(3)) }),
    () => ({ ...b, type: "reasoning", text: text(), streaming: false }),
    () => ({ ...b, type: "file_change", fileName: "a.ts", ...maybe("diffStr", text), ...maybe("oldStr", text), ...maybe("newStr", text), ...maybe("additions", () => int(5)) }),
    () => ({ ...b, type: "file_search", pattern: "*.ts", results: [{ fileName: "a.ts" }] }),
    () => ({ ...b, type: "web_search", patterns: ["q"] }),
    () => ({ ...b, type: "dynamic_tool", toolName: pick([null, "mcp__t3-code__t3_thread_read", "t3-code.t3_thread_read", "mcp__other__thing"]), input: pick([{ a: 1 }, text(), { long: "  many   words\t here ".repeat(1200) }, null]), ...maybe("output", output, 0.8) }),
  ])();

  const runIds = [];
  const providerThreads = [`${id}:pt:1`, `${id}:pt:2`];
  const session = `${id}:session`;
  put("checkpoint_scopes", { scope_id: `${id}:scope`, run_id: null, node_id: `${id}:scope-node`, kind: "manual", ordinal_within_parent: 0, advances_app_run_count: 1, created_at: created }, { id: `${id}:scope`, threadId: id, runId: null, nodeId: `${id}:scope-node`, parentScopeId: null, providerThreadId: null, kind: "manual", ordinalWithinParent: 0, advancesAppRunCount: true, cwd: "/tmp", createdAt: created });
  if (o.imported)
    for (let i = 0; i < 3 + int(6); i++) {
      const b = { ...base(null, null, null, null, "completed") };
      const m = message(null, null, i % 2 ? "assistant" : "user", text());
      item(i % 2 ? { ...b, type: "assistant_message", messageId: m.id, text: m.text, streaming: false } : { ...b, type: "user_message", createdBy: "user", creationSource: "import", messageId: m.id, inputIntent: "turn_start", text: m.text, attachments: [] });
    }
  const count = o.runs ?? 6;
  for (let n = 1; n <= count; n++) {
    const runId = `${id}:run:${n}`;
    runIds.push(runId);
    const last = n === count;
    const status = last && o.live ? pick(["running", "waiting", "running", "starting"]) : last && chance(0.2) ? "queued" : pick(["completed", "completed", "completed", "completed", "failed", "interrupted", "cancelled", "rolled_back"]);
    const neverStarted = status === "queued" || (status === "cancelled" && chance(0.5));
    const live = status === "running" || status === "waiting" || status === "starting";
    const root = `${id}:node:${n}`;
    const pt = pick(providerThreads);
    const wake = (o.wakes && chance(0.4)) || false;
    const by = wake ? "agent" : pick(["user", "user", "user", "agent"]);
    const intent = neverStarted ? "queued_turn" : pick(["turn_start", "turn_start", "queued_turn"]);
    const requested = time();
    const m = message(runId, root, "user", wake ? "A task finished" : text(), { createdBy: by, ...(chance(0.05) ? { workflowScript: true } : {}), ...(chance(0.05) ? { delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [root] } } : {}) });
    const attempts = [];
    const twice = !neverStarted && chance(0.2);
    for (let a = 1; a <= (twice ? 2 : 1); a++) {
      const attemptRoot = a === 1 ? root : `${root}:retry`;
      const replaced = twice && a === 1;
      const at = { id: `${runId}:attempt:${a}`, runId, attemptOrdinal: a, rootNodeId: attemptRoot, providerInstanceId: "codex", providerThreadId: pt, providerTurnId: `${runId}:pturn:${a}`, reason: a === 1 ? "initial" : "steering_restart", status: replaced ? "superseded" : live ? "running" : status === "cancelled" || status === "rolled_back" ? pick(["cancelled", "completed"]) : "completed", startedAt: neverStarted ? null : time(), completedAt: null };
      attempts.push(at);
      put("run_attempts", { attempt_id: at.id, run_id: runId, attempt_ordinal: a, root_node_id: attemptRoot, provider: "codex", provider_instance_id: "codex", provider_thread_id: pt, provider_turn_id: at.providerTurnId, status: at.status }, at, runId);
      const node = { id: attemptRoot, threadId: id, runId, parentNodeId: null, rootNodeId: attemptRoot, kind: "root_turn", status: live && !replaced ? "running" : "completed", countsForRun: true, providerThreadId: pt, providerTurnId: null, nativeItemRef: null, runtimeRequestId: null, checkpointScopeId: null, startedAt: at.startedAt, completedAt: null };
      put("nodes", { node_id: node.id, run_id: runId, parent_node_id: null, root_node_id: attemptRoot, kind: node.kind, status: node.status, started_at: node.startedAt }, node, runId);
      const turn = { id: at.providerTurnId, providerThreadId: pt, nodeId: attemptRoot, runAttemptId: at.id, nativeTurnRef: null, ordinal: n * 10 + a, status: live && !replaced ? "running" : "completed", startedAt: at.startedAt, completedAt: null };
      put("provider_turns", { provider_turn_id: turn.id, provider_thread_id: pt, node_id: attemptRoot, run_attempt_id: at.id, ordinal: turn.ordinal, status: turn.status, started_at: turn.startedAt }, turn, runId);
    }
    if (wake) item({ ...base(runId, root, pt, null, "completed"), type: "notification", source: pick([{ kind: "monitor" }, { kind: "subagent" }, { kind: "background_command" }]), outcome: "completed", summary: "Done", ...maybe("detail", text) });
    if (!wake || chance(0.3)) item({ ...base(runId, root, pt, null, "completed"), type: "user_message", createdBy: by, creationSource: "web", messageId: m.id, inputIntent: intent, text: m.text, attachments: [] });
    const long = o.work && chance(0.5);
    const total = neverStarted ? 0 : long ? 140 + int(o.work) : int((o.items ?? 12) + 1);
    let node = root;
    for (let i = 0; i < total; i++) {
      const at = attempts[twice && i < total / 2 ? 0 : attempts.length - 1];
      const parent = at.rootNodeId;
      if (chance(long ? 0.05 : 0.4)) {
        node = `${runId}:n${i}`;
        const kind = pick(["tool_call", "assistant_message", "reasoning", "todo_list"]);
        const nodeStatus = live && chance(0.2) ? "running" : kind === "todo_list" ? "running" : "completed";
        const x = { id: node, threadId: id, runId, parentNodeId: parent, rootNodeId: parent, kind, status: nodeStatus, countsForRun: true, providerThreadId: pt, providerTurnId: at.providerTurnId, nativeItemRef: null, runtimeRequestId: null, checkpointScopeId: null, startedAt: pick([null, time()]), completedAt: null };
        put("nodes", { node_id: node, run_id: runId, parent_node_id: parent, root_node_id: parent, kind, status: nodeStatus, started_at: x.startedAt }, x, runId);
      } else node = chance(0.05) ? null : chance(0.1) ? "gone:node" : parent;
      const b = base(runId, node, pt, at.providerTurnId, live && i === total - 1 ? pick(["running", "waiting"]) : chance(0.97) ? "completed" : pick(["failed", "cancelled", "interrupted", "running"]));
      if (long ? chance(0.96) : chance(0.55)) {
        item(work(b), chance(long ? 0.005 : 0.05) ? 1 : 0);
        continue;
      }
      pick([
        () => { const s = message(runId, node, "assistant", text()); item({ ...b, type: "assistant_message", messageId: s.id, text: chance(0.9) ? s.text : "other", streaming: false }); },
        () => { const s = message(runId, node, "assistant", text()); item({ ...b, type: "assistant_message", messageId: s.id, text: s.text, streaming: false }); },
        () => { const s = message(runId, node, "user", text()); item({ ...b, type: "user_message", createdBy: pick(["user", "agent"]), creationSource: "web", messageId: s.id, inputIntent: pick(["steer", "promoted_queued_to_steer"]), text: s.text, attachments: [] }); },
        () => {
          const plan = pick([{ kind: "proposed_plan", markdown: text() }, { kind: "todo_list", steps: [{ id: "s1", text: "Step", status: "completed" }], explanation: "why" }]);
          const p = { id: `${id}:plan:${token()}`, threadId: id, runId, nodeId: node ?? root, status: pick(["active", "completed", "superseded"]), ...plan };
          put("plans", { plan_id: p.id, run_id: runId, node_id: p.nodeId, kind: p.kind, status: p.status }, p, runId);
          item(plan.kind === "todo_list" ? { ...b, type: "todo_list", planId: p.id, steps: plan.steps } : { ...b, type: "proposed_plan", planId: p.id, markdown: plan.markdown, streaming: false });
        },
        () => {
          const c = { id: `${id}:checkpoint:${token()}`, threadId: id, scopeId: `${id}:scope`, runId, nodeId: node ?? root, parentCheckpointId: null, ordinalWithinScope: ++made, appRunOrdinal: pick([null, n]), ref: `refs/t3/${ordinal}`, status: pick(["ready", "ready", "missing", "error"]), files: files(), capturedAt: time() };
          put("checkpoints", { checkpoint_id: c.id, scope_id: c.scopeId, run_id: runId, node_id: c.nodeId, ordinal_within_scope: c.ordinalWithinScope, app_run_ordinal: c.appRunOrdinal, status: c.status, captured_at: c.capturedAt }, c, runId);
          item({ ...b, type: "checkpoint", checkpointId: c.id, scopeId: c.scopeId, files: c.files });
        },
        () => {
          const s = { id: `${id}:sub:${token()}`, threadId: id, runId, parentNodeId: node ?? root, origin: "provider_native", createdBy: "agent", driver: "codex", providerInstanceId: "codex", providerThreadId: null, childThreadId: null, nativeTaskRef: null, prompt: text(), title: null, model: null, status: live && chance(0.4) ? "running" : pick(["completed", "failed"]), ...maybe("progress", text), result: pick([null, text()]), startedAt: pick([null, time()]), completedAt: null, updatedAt: time() };
          put("subagents", { subagent_id: s.id, run_id: runId, parent_node_id: s.parentNodeId, provider: "codex", driver: "codex", provider_instance_id: "codex", origin: s.origin, status: s.status, started_at: s.startedAt, updated_at: s.updatedAt, completion_delivery_state: pick([null, "delivered", "pending"]) }, s, runId);
          item({ ...b, type: "subagent", subagentId: s.id, origin: s.origin, driver: "codex", providerInstanceId: "codex", childThreadId: null, prompt: chance(0.8) ? s.prompt : "other", ...(s.progress ? { progress: s.progress } : {}), result: s.result });
        },
        () => {
          const waits = live && chance(0.6);
          const nodeId = node ?? root;
          const q = { id: `${id}:request:${token()}`, nodeId, providerTurnId: at.providerTurnId, nativeRequestRef: null, kind: pick(["user_input", "command"]), status: waits ? "pending" : "resolved", responseCapability: { type: "live", providerSessionId: session }, createdAt: time(), resolvedAt: null };
          put("runtime_requests", { runtime_request_id: q.id, node_id: nodeId, provider_turn_id: q.providerTurnId, kind: q.kind, status: q.status, created_at: q.createdAt }, q, runId);
          item(q.kind === "user_input" ? { ...b, nodeId, type: "user_input_request", requestId: q.id, questions: [] } : { ...b, nodeId, type: "approval_request", requestId: q.id, requestKind: "command", prompt: "Run it?" });
        },
        () => {
          const h = { id: `${id}:handoff:${token()}`, threadId: id, targetRunId: runId, fromProviderThreadIds: [providerThreads[0]], toProviderThreadId: pt, coveredRunOrdinals: { from: 1, to: n }, strategy: "full_thread_summary", status: pick(["pending", "ready", "failed", "superseded"]), summaryMessageId: null, summaryText: text(), ...maybe("history", () => ({ messages: [], coverage: "c", omittedItems: 0 })), createdByProviderInstanceId: null, createdAt: time(), updatedAt: time() };
          put("context_handoffs", { context_handoff_id: h.id, target_run_id: runId, to_provider_thread_id: pt, strategy: h.strategy, status: h.status, updated_at: h.updatedAt }, h, runId);
          const t = { id: `${id}:transfer:${token()}`, type: "provider_handoff", sourceThreadId: id, targetThreadId: id, sourcePoint: { type: "run", threadId: id, runId }, basePoint: null, sourceProviderInstanceId: null, targetProviderInstanceId: null, targetRunId: pick([null, runId]), status: pick(["pending", "consumed"]), resolution: null, createdBy: "system", error: null, createdAt: time(), updatedAt: time(), consumedAt: null };
          put("context_transfers", { context_transfer_id: t.id, source_thread_id: id, target_thread_id: id, target_run_id: t.targetRunId, type: t.type, status: t.status, updated_at: t.updatedAt }, t, runId, null);
          item({ ...b, type: "handoff", contextHandoffId: h.id, fromProviderThreadIds: h.fromProviderThreadIds, toProviderThreadId: pt, fromProviderInstanceIds: ["codex"], toProviderInstanceId: "codex", strategy: h.strategy, summary: "Summary" });
        },
        () => item({ ...b, type: "system_notice", message: "Notice" }),
        () => item({ ...b, type: "compaction", driver: "codex", ...maybe("summary", text) }),
        () => item({ ...b, type: "thread_created", targetThreadId: "other", targetRunId: null, targetProviderInstanceId: "codex", targetModel: "m" }),
        () => item({ ...b, type: "error", failure: { class: "unknown", message: "It broke", code: null, retryable: false } }),
      ])();
    }
    if (!neverStarted && chance(status === "interrupted" ? 0.9 : twice ? 0.6 : 0.05)) {
      const nodeId = twice ? attempts[0].rootNodeId : root;
      if (chance(0.7)) item({ ...base(runId, nodeId, pt, null, pick(["completed", "cancelled", "completed"])), type: "run_interrupt_request", message: "Stop" });
      item({ ...base(runId, nodeId, pt, null, "completed"), type: "run_interrupt_result", message: "Stopped" });
    }
    const run = { id: runId, threadId: id, ordinal: n, providerInstanceId: "codex", modelSelection: model, providerThreadId: pick([pt, pt, null]), userMessageId: m.id, rootNodeId: root, activeAttemptId: attempts.at(-1).id, status, requestedAt: requested, startedAt: neverStarted ? null : requested, completedAt: live || status === "queued" ? null : time(), checkpointId: null, contextHandoffId: null };
    put("runs", { run_id: runId, ordinal: n, provider: "codex", provider_instance_id: "codex", provider_thread_id: run.providerThreadId, status, requested_at: requested, completed_at: run.completedAt }, run, runId);
  }
  // Rows from before some fields existed.
  const capabilities = o.capabilities;
  if (capabilities) {
    const s = { id: session, driver: "codex", providerInstanceId: "codex", status: o.live ? "running" : "stopped", cwd: "/tmp", model: null, capabilities, createdAt: created, updatedAt: time(), lastError: null };
    put("provider_sessions", { provider_session_id: session, provider: "codex", driver: "codex", provider_instance_id: "codex", status: s.status, updated_at: s.updatedAt }, s);
    rows.push(["provider_session_bindings", { provider_session_id: session, thread_id: id }]);
  }
  for (const [i, pt] of providerThreads.entries()) {
    const x = { id: pt, driver: "codex", providerInstanceId: "codex", providerSessionId: capabilities ? session : null, appThreadId: id, ownerNodeId: i === 1 && chance(0.5) ? `${id}:node:1` : null, nativeThreadRef: null, nativeConversationHeadRef: null, status: i === 0 && chance(0.7) ? "active" : "idle", firstRunOrdinal: pick([null, 1 + i]), lastRunOrdinal: null, handoffIds: [], forkedFrom: null, createdAt: created, updatedAt: time() };
    put("provider_threads", { provider_thread_id: pt, owner_node_id: x.ownerNodeId, provider: "codex", driver: "codex", provider_instance_id: "codex", provider_session_id: x.providerSessionId, status: x.status, first_run_ordinal: x.firstRunOrdinal, updated_at: x.updatedAt }, x);
  }
  rows.unshift(["threads", { thread_id: id, project_id: "p", title: thread.title, default_provider: "codex", provider_instance_id: "codex", runtime_mode: "full-access", interaction_mode: "default", created_at: created, updated_at: created, deleted_at: thread.deletedAt, fork_run_ids_json: o.fork?.runs ? JSON.stringify(o.fork.runs) : null, payload_json: JSON.stringify(thread) }]);
  return { id, thread, runIds, rows, events };
};

/**
 * Turns rows and events into what an older build could have left: fields that have a default today are gone, legacy
 * spellings are back, and there are members nobody reads.
 */
export const ageThreads = (r, threads) => {
  const optional = ["extensionStatuses", "pendingBackgroundTasks", "contextUsage", "nativeMetadata", "goal", "historyOrigin", "sideChat", "detailInTurnItem"];
  const age = (payload) => {
    const p = { ...payload };
    for (const key of optional) if (key in p && key !== "historyOrigin" && r.chance(0.5)) delete p[key];
    if (r.chance(0.3)) p.someFieldOfYesterday = { a: [1, null, "x"] };
    if (p.type === "notification" && p.source?.kind === "subagent") p.source = { kind: "background_task", work: "subagent" };
    if (p.type === "notification" && p.source?.kind === "monitor" && r.chance(0.5)) p.source = { ...p.source, extra: true };
    // Members in an order no build writes today.
    return r.chance(0.3) ? Object.fromEntries(Object.entries(p).reverse()) : p;
  };
  for (const t of threads) {
    for (const [table, row] of t.rows) if (row.payload_json) row.payload_json = JSON.stringify(age(JSON.parse(row.payload_json), table));
    for (const e of t.events) e.payload = age(e.payload);
  }
};

/** Writes threads into a database; the newest events of each are kept (`keep`), as after pruning. */
export const insertThreads = (db, threads, keep = Infinity) => {
  const statements = new Map();
  const insert = (table, row) => {
    const names = Object.keys(row);
    const sql = `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`;
    let statement = statements.get(sql);
    if (!statement) statements.set(sql, (statement = db.prepare(sql)));
    statement.run(...names.map((n) => row[n]));
  };
  db.exec("BEGIN IMMEDIATE");
  for (const t of threads) {
    for (const [table, row] of t.rows) insert(P + table, row);
    const from = Math.max(0, t.events.length - keep);
    for (let i = from; i < t.events.length; i++) {
      const e = t.events[i];
      insert("orchestration_events", { event_id: `${t.id}:event:${i}`, aggregate_kind: "thread", stream_id: t.id, stream_version: i, event_type: e.type, occurred_at: e.at, actor_kind: "server", payload_json: JSON.stringify(e.payload), metadata_json: e.runId ? JSON.stringify({ runId: e.runId }) : "{}", application_event_version: 2 });
    }
  }
  db.exec("COMMIT");
};
