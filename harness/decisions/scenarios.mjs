// Threads and the commands sent to them. `"capabilities":"@codex"` stands for that instance's, and a
// command's text `x*N` for N times x. record.ts runs them on the TypeScript orchestrator and
// writes golden.json; pkg/orch_core/golden_tests.blood runs the same ones and compares what is stored.
const AT = "2026-01-02T03:04:05.678Z";
const at = (s) => new Date(Date.parse(AT) + s * 1000).toISOString();

const codexCaps = {
  sessions: { supportsMultipleProviderThreadsPerSession: true, supportsModelSwitchInSession: true, supportsProviderSwitchingViaHandoff: true, supportsRuntimeModeSwitchInSession: true, pendingRequestsSurviveRestart: false },
  threads: { canCreateEmptyThread: true, canReadThreadSnapshot: true, canRollbackThread: true, canForkThread: true, canForkFromTurn: true, canForkWhileSourceRunning: true, canForkFromSubagentThread: true, exposesNativeThreadId: true },
  turns: { exposesNativeTurnId: true, emitsTurnStarted: true, emitsTurnCompleted: true, supportsInterrupt: true, supportsNativeResume: true, supportsActiveSteering: true, activeSteeringDuringCompaction: true, supportsSteeringByInterruptRestart: true, supportsQueuedMessages: true, terminalStatusQuality: "strong" },
  streaming: { streamsAssistantText: true, streamsReasoning: true, streamsToolOutput: true, streamsPlanText: true, emitsMessageCompleted: true },
  tools: { exposesToolItemIds: true, emitsToolStarted: true, emitsToolCompleted: true, emitsToolOutput: true, supportsMcpTools: true, supportsDynamicToolCallbacks: true },
  approvals: { supportsCommandApproval: true, supportsFileReadApproval: true, supportsFileChangeApproval: true, supportsApplyPatchApproval: true, approvalsHaveNativeRequestIds: true, approvalCallbacksAreLiveOnly: true, approvalsCanOriginateFromSubagents: true },
  planning: { emitsPlanUpdated: true, emitsTodoList: true, emitsProposedPlan: true, supportsStructuredQuestions: true, planDeltasHaveItemIds: true },
  subagents: { supportsSubagents: true, exposesSubagentThreadIds: true, emitsSubagentLifecycle: true, canWaitForSubagents: true, canCloseSubagents: true, canForkSubagentThread: true },
  context: { acceptsSystemContext: true, acceptsDeveloperContext: true, acceptsSyntheticUserContext: true, canGenerateSummaries: true, canConsumeHandoffSummaries: true, supportsDeltaHandoff: true, supportsFullThreadHandoff: true, maxRecommendedHandoffChars: null },
  checkpointing: { appCanCheckpointFilesystem: true, supportsNestedCheckpointScopes: true, providerCanRollbackConversation: true, providerRollbackReturnsSnapshot: true, providerCanReadConversationSnapshot: true },
  identity: { nativeThreadIds: "strong", nativeTurnIds: "strong", nativeItemIds: "strong", nativeRequestIds: "strong" },
  runtimePolicy: { enforcement: "native" },
};
const claudeCaps = { ...codexCaps, sessions: { ...codexCaps.sessions, supportsMultipleProviderThreadsPerSession: false }, turns: { ...codexCaps.turns, exposesNativeTurnId: false, activeSteeringAcceptsAttachments: false } };
const slowCaps = { ...claudeCaps, turns: { ...claudeCaps.turns, supportsActiveSteering: false, supportsSteeringByInterruptRestart: false }, threads: { ...claudeCaps.threads, canForkThread: false } };

/** `codex2` shares codex's native history; `slow` can only stop its turn or queue behind it. */
export const instances = [
  { id: "codex", driver: "codex", key: "codex:home", capabilities: codexCaps },
  { id: "codex2", driver: "codex", key: "codex:home", capabilities: codexCaps },
  { id: "claude", driver: "claudeAgent", key: "claude:home", capabilities: claudeCaps },
  { id: "slow", driver: "kiro", key: "kiro:home", capabilities: slowCaps },
];
const instance = (id) => instances.find((x) => x.id === id);
const model = (id = "codex", name = "gpt") => ({ instanceId: id, model: name });

// ---- rows ----------------------------------------------------------------------------------------
let seedId = 0;
const event = (type, threadId, payload, more = {}) => ({ id: `seed-${(seedId += 1)}`, type, threadId, occurredAt: AT, ...more, payload });
const thread = (p = {}) => {
  const id = p.id ?? "t1";
  const selection = p.modelSelection ?? model();
  return event("thread.created", id, {
    createdBy: "user", creationSource: "web", id, projectId: "p", title: "Named", providerInstanceId: selection.instanceId, modelSelection: selection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: "/w",
    activeProviderThreadId: null, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null, createdAt: AT, updatedAt: AT, archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: AT, deletedAt: null, ...p,
  });
};
const session = (id, on = "codex", p = {}) => event("provider-session.attached", p.threadId ?? "t1", { id, driver: instance(on).driver, providerInstanceId: on, status: "ready", cwd: "/w", model: "gpt", capabilities: `@${on}`, createdAt: AT, updatedAt: AT, lastError: null, ...without(p, "threadId") });
const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
const conversation = (id, sessionId, on = "codex", p = {}) => {
  const threadId = p.appThreadId ?? "t1";
  return event("provider-thread.updated", threadId, {
    id, driver: instance(on).driver, providerInstanceId: on, providerSessionId: sessionId, appThreadId: threadId, ownerNodeId: null, nativeThreadRef: { driver: instance(on).driver, nativeId: `native-${id}`, strength: "strong" }, nativeConversationHeadRef: null,
    status: "active", firstRunOrdinal: 1, lastRunOrdinal: 1, handoffIds: [], forkedFrom: null, createdAt: AT, updatedAt: AT, ...p,
  });
};
/** A run with its attempt, node, message, prompt and, unless `turn` is null, its provider turn. */
const run = (n, p = {}, x = {}) => {
  const threadId = x.thread ?? "t1";
  const id = `${threadId === "t1" ? "" : `${threadId}-`}r${n}`;
  const status = p.status ?? "completed";
  const ended = !["queued", "preparing", "starting", "running", "waiting"].includes(status);
  const times = { startedAt: ["queued", "preparing", "starting"].includes(status) ? null : at(n * 10), completedAt: ended ? at(n * 10 + 5) : null };
  const on = p.modelSelection?.instanceId ?? "codex";
  const scope = { runId: id, nodeId: `n-${id}`, providerInstanceId: on };
  const pt = p.providerThreadId ?? (threadId === "t1" ? "pt" : `${threadId}-pt`);
  const rows = [
    event("run.created", threadId, { id, threadId, ordinal: n, providerInstanceId: on, modelSelection: model(on), providerThreadId: pt, userMessageId: `m-${id}`, rootNodeId: `n-${id}`, activeAttemptId: `a-${id}`, status, queuePosition: null, requestedAt: at(n * 10), ...times, checkpointId: null, contextHandoffId: null, ...p }, scope),
    event("run-attempt.created", threadId, { id: `a-${id}`, runId: id, attemptOrdinal: 1, rootNodeId: `n-${id}`, providerInstanceId: on, providerThreadId: pt, providerTurnId: null, reason: "initial", status: { queued: "pending", preparing: "pending", starting: "pending", waiting: "completed", rolled_back: "completed" }[status] ?? status, startedAt: null, completedAt: null }, scope),
    event("node.updated", threadId, { id: `n-${id}`, threadId, runId: id, parentNodeId: null, rootNodeId: `n-${id}`, kind: "root_turn", status: { queued: "pending", preparing: "pending", starting: "pending" }[status] ?? status, countsForRun: true, providerThreadId: pt, providerTurnId: null, nativeItemRef: null, runtimeRequestId: null, checkpointScopeId: null, startedAt: null, completedAt: null }, scope),
    event("message.updated", threadId, { createdBy: "user", creationSource: "web", id: `m-${id}`, threadId, runId: id, nodeId: `n-${id}`, role: "user", text: `Ask ${n}`, attachments: [], streaming: false, createdAt: at(n * 10), updatedAt: at(n * 10), ...x.message }, scope),
  ];
  if (status !== "queued") rows.push(prompt(`m-${id}`, n * 1_000_000 + 1, { threadId, runId: id, nodeId: `n-${id}`, providerThreadId: pt, text: x.message?.text ?? `Ask ${n}`, ...x.item }));
  if (x.reply !== undefined) rows.push(item(`i-${id}`, "assistant_message", n * 1_000_000 + 2, { threadId, runId: id, nodeId: `n-${id}`, providerThreadId: pt, messageId: `reply-${id}`, text: x.reply, streaming: false }));
  const turn = x.turn === undefined ? { waiting: "completed", cancelled: "cancelled", failed: "failed", interrupted: "interrupted", completed: "completed", running: "running", rolled_back: "completed" }[status] : x.turn;
  if (turn) rows.push(event("provider-turn.updated", threadId, { id: `u-${id}`, providerThreadId: pt, nodeId: `n-${id}`, runAttemptId: `a-${id}`, nativeTurnRef: { driver: instance(on).driver, nativeId: `turn-${id}`, strength: "strong" }, ordinal: n, status: turn, startedAt: at(n * 10), completedAt: turn === "running" ? null : at(n * 10 + 5) }, scope));
  return rows;
};
const item = (id, type, ordinal, p = {}) => {
  const threadId = p.threadId ?? "t1";
  return event("turn-item.updated", threadId, { id, threadId, runId: "r1", nodeId: "n-r1", providerThreadId: "pt", providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal, status: "completed", title: null, startedAt: AT, completedAt: AT, updatedAt: AT, type, ...p }, p.runId === null ? {} : { runId: p.runId ?? "r1" });
};
const prompt = (messageId, ordinal, p = {}) => item(`turn-item:message:${messageId}`, "user_message", ordinal, { createdBy: "user", creationSource: "web", messageId, inputIntent: "turn_start", text: "Hi", attachments: [], ...p });
const stopped = (runId = "r1") => item(`stop-${runId}`, "run_interrupt_request", 1_900_000, { runId, nodeId: `n-${runId}`, message: "Stopped by user", title: "Interrupt requested" });
const task = (id, p = {}) => event("subagent.updated", p.threadId ?? "t1", { id, threadId: "t1", runId: "r1", parentNodeId: "n-r1", origin: "app_owned", createdBy: "agent", driver: "codex", providerInstanceId: "codex", providerThreadId: null, childThreadId: `child-${id}`, nativeTaskRef: null, prompt: "Look into it", title: `Task ${id}`, model: null, status: "completed", result: `Result ${id}`, startedAt: AT, completedAt: AT, updatedAt: AT, completionWake: "always", completionDelivery: { state: "claimed", observedByRunId: null }, ...p }, { runId: "r1" });
const cohort = (taskIds, messageId, p = {}) => ({ disposition: "open", nextGeneration: 2, delivery: { generation: 1, messageId, taskIds }, ...p });
const failure = (p = {}) => ({ class: "usage_limit", message: "Limit reached", code: null, retryable: true, resetAt: AT, ...p });

/** An idle thread whose one conversation answered once. */
const idle = (p = {}) => [thread({ activeProviderThreadId: "pt", ...p }), session("s1"), conversation("pt", "s1"), ...run(1, {}, { reply: "Answer 1" })];
const busy = (p = {}, x = {}, t = {}) => [thread({ activeProviderThreadId: "pt", ...t }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "running", ...p }, x)];

// ---- commands ------------------------------------------------------------------------------------
const mode = (type, targetRunId) => ({ type, ...(targetRunId ? { targetRunId } : {}) });
const send = (id, p = {}) => ({ type: "message.dispatch", commandId: `c-${id}`, threadId: "t1", messageId: `m-${id}`, text: `Do ${id}`, attachments: [], dispatchMode: mode("start_immediately"), createdBy: "user", creationSource: "web", ...p });
const queued = mode("queue_after_active");
const wake = (id, source, p = {}) => send(id, { createdBy: "agent", creationSource: "server", dispatchMode: queued, notification: { source, outcome: "completed", summary: `${source.kind} ended` }, ...p });
const image = { type: "image", id: "img", name: "a.png", mimeType: "image/png", sizeBytes: 5 };

export const scenarios = [
  { name: "first message starts a conversation and names the thread", seed: [thread({ title: "New thread", lastVisitedAt: null })], commands: [send("a", { titleSeed: "Do a", creationSource: "mobile" })] },
  { name: "a chosen title stays", seed: [thread({ title: "Chosen" })], commands: [send("a", { titleSeed: "Do a" })] },
  { name: "a title given to a compact is replaced by the first prompt", seed: [thread({ title: "/compact", activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, {}, { message: { text: "/compact" } })], commands: [send("a", { titleSeed: "Do a" })] },
  { name: "the next message continues the conversation, a new model shows a divider", seed: idle(), commands: [send("a", { modelSelection: model("codex", "gpt-large") })] },
  { name: "a compact leaves the thread's read state alone", seed: idle({ lastVisitedAt: null }), commands: [send("a", { text: " /Compact " })] },
  { name: "sending ends a settlement and a snooze", seed: idle({ settledOverride: "settled", settledAt: AT, snoozedUntil: "2099-01-01T00:00:00.000Z", snoozedAt: AT }), commands: [send("a")] },
  { name: "scheduled work leaves the snooze", seed: idle({ settledOverride: "active", unsettledAt: AT, snoozedUntil: "2099-01-01T00:00:00.000Z", snoozedAt: AT }), commands: [send("a", { scheduledTaskId: "task", creationSource: "server" })] },
  { name: "a launch prepares a worktree first", seed: [thread({ worktreePath: null })], commands: [send("a", { dispatchMode: { type: "defer_start", workspaceStrategy: { type: "worktree", baseRef: "main" } } })] },
  { name: "a repeated command answers from its receipt", seed: idle(), commands: [send("a"), send("a")] },
  { name: "a provider nobody configured", seed: idle(), commands: [send("a", { modelSelection: model("gone") })] },

  { name: "messages wait behind a running turn", seed: busy(), commands: [send("a", { dispatchMode: queued }), send("b", { dispatchMode: queued, modelSelection: model("claude", "opus"), explicitQueue: true }), send("c", { dispatchMode: queued }), send("d", { dispatchMode: queued, scheduledTaskId: "task", creationSource: "server" })] },
  { name: "a client's message lets a held queue go", seed: [...busy(), ...run(2, { status: "queued", queueHeld: true, queuePosition: 1 })], commands: [send("a", { dispatchMode: queued, createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" }), send("b", { dispatchMode: queued }), send("c", { dispatchMode: queued, createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" })] },
  { name: "messages after a failed worktree setup are held", seed: [thread({ worktreePath: null, activeProviderThreadId: "pt" }), conversation("pt", null, "codex", { nativeThreadRef: null }), ...run(1, { status: "failed", startedAt: null, workspacePreparation: { type: "worktree", baseRef: "main" } }, { turn: null })], commands: [send("a")] },

  { name: "an automatic message steers", live: ["s1"], seed: busy(), commands: [send("a", { deliveryIntent: "auto" }), send("b", { deliveryIntent: "steer", modelSelection: model("codex", "gpt-large") }), send("c", { deliveryIntent: "auto", text: "/context all" }), send("d", { deliveryIntent: "steer", text: "/compact" })] },
  { name: "an explicit steer is refused in words", live: ["s1"], seed: [...busy(), session("s2", "claude", { status: "running" })], commands: [send("a", { dispatchMode: mode("steer_active", "gone") }), send("b", { dispatchMode: mode("restart_active", "r1"), text: "/compact" }), send("c", { dispatchMode: mode("restart_active", "r1"), text: "/logout" }), send("d", { dispatchMode: mode("steer_active", "r1"), modelSelection: model("codex", "reject") })] },
  { name: "a steer needs a live session", seed: busy(), commands: [send("a", { deliveryIntent: "steer" })] },
  { name: "a steer after Stop", live: ["s1"], seed: [...busy(), stopped()], commands: [send("a", { deliveryIntent: "steer" }), send("b", { deliveryIntent: "auto" }), send("c", { deliveryIntent: "restart" })] },
  { name: "a steer at a finished turn starts one", live: ["s1"], seed: [...idle()], commands: [send("a", { dispatchMode: mode("steer_active", "r1") })] },
  { name: "a steer before the turn runs is parked", live: ["s1"], seed: busy({ status: "starting" }, { turn: null }), commands: [send("a", { deliveryIntent: "steer" }), send("b", { deliveryIntent: "auto" })] },
  { name: "an agent's messages keep their order", live: ["s1"], seed: [...busy(), ...run(2, { status: "queued", queuePosition: 1 }, { message: { createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" } })], commands: [send("a", { deliveryIntent: "auto", createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" }), send("b", { deliveryIntent: "auto", createdBy: "agent", creationSource: "mcp", senderThreadId: "t8" })] },
  { name: "a restart stops the turn and starts it with the message", live: ["s1"], seed: busy(), commands: [send("a", { deliveryIntent: "restart" })] },
  { name: "a restart with a model the session cannot take", live: ["s1"], seed: busy(), commands: [send("a", { deliveryIntent: "restart", modelSelection: model("codex", "restart") })] },
  { name: "a restart with a model that needs a new conversation", live: ["s1"], seed: [...idle(), ...run(2, { status: "running" })], commands: [send("a", { deliveryIntent: "steer", modelSelection: model("codex", "handoff") })] },
  { name: "a restart on another provider hands the conversation over", live: ["s1"], seed: [...idle(), ...run(2, { status: "running" })], commands: [send("a", { deliveryIntent: "restart", modelSelection: model("claude", "opus") })] },
  { name: "a restart on another account keeps the conversation", live: ["s1"], seed: busy(), commands: [send("a", { deliveryIntent: "restart", modelSelection: model("codex2", "gpt") })] },
  { name: "a file restarts a turn that cannot take one", live: ["s1"], seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("claude", "opus") }), session("s1", "claude"), conversation("pt", "s1", "claude"), ...run(1, { status: "running", modelSelection: model("claude", "opus") })], commands: [send("a", { deliveryIntent: "steer", attachments: [image] })] },
  { name: "a restart of a provider that can only stop goes first in the queue", live: ["s1"], needs: "run.interrupt", seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("slow") }), session("s1", "slow"), conversation("pt", "s1", "slow"), ...run(1, { status: "running", modelSelection: model("slow") }), ...run(2, { status: "queued", queuePosition: 1, modelSelection: model("slow") })], commands: [send("a", { deliveryIntent: "restart" })] },
  { name: "a steer that switches provider waits for a turn that cannot restart", live: ["s1"], seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("slow") }), session("s1", "slow"), conversation("pt", "s1", "slow"), ...run(1, { status: "running", modelSelection: model("slow") })], commands: [send("a", { dispatchMode: mode("steer_active", "r1"), modelSelection: model("codex") })] },

  { name: "a delegated result joins the running turn", live: ["s1"], seed: [...busy({ delegatedCompletion: cohort(["k1", "k2"], "m-a") }), task("k1"), task("k2", { status: "failed", title: null })], commands: [send("a", { createdBy: "agent", creationSource: "server", dispatchMode: queued, delegatedCompletion: { parentRunId: "r1", generation: 1, taskIds: ["k1", "k2"] }, text: "" })] },
  { name: "a delegated result starts a turn on an idle thread", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { delegatedCompletion: cohort(["k1"], "m-a") }), task("k1")], commands: [send("a", { createdBy: "agent", creationSource: "server", dispatchMode: queued, delegatedCompletion: { parentRunId: "r1", generation: 1, taskIds: ["k1"] }, text: "" }), send("b", { createdBy: "agent", creationSource: "server", dispatchMode: queued, delegatedCompletion: { parentRunId: "r1", generation: 7, taskIds: ["k1"] }, text: "" })] },
  { name: "notices wait or join by kind", live: ["s1"], seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1", "codex", { goal: { objective: "Ship", status: "active" } }), ...run(1, { status: "running" })], commands: [wake("a", { kind: "monitor" }), wake("b", { kind: "command" }), wake("c", { kind: "background_task" }, { creationSource: "provider" }), wake("d", { kind: "command" }, { createdBy: "user" })] },
  { name: "a question nobody waits on is dropped", seed: [...busy(), task("k1", { status: "running", result: null, completedAt: null }), thread({ id: "child-k1" })], commands: [wake("a", { kind: "delegated_task", taskIds: ["k1"] }, { notification: { source: { kind: "delegated_task", taskIds: ["k1"] }, outcome: "updated", summary: "A question" } })] },
  { name: "a provider's wake starts a turn that continues earlier work", seed: idle(), commands: [wake("a", { kind: "command" }, { creationSource: "provider" })] },

  { name: "a stopped run is resumed", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "interrupted", outputSchema: { type: "object" } })], commands: [send("a", { manualContinuationOfRunId: "r1", text: "x" }), send("b", { manualContinuationOfRunId: "r1", text: "x" })] },
  { name: "a restart's continuation follows its run once", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "cancelled", delegatedTaskId: "task-node" })], commands: [wake("a", { kind: "system" }, { restartContinuationOfRunId: "r1", dispatchMode: mode("start_immediately") })] },
  { name: "a continuation other work overtook is dropped", seed: [...idle(), ...run(2, { status: "completed" })], commands: [wake("a", { kind: "system" }, { restartContinuationOfRunId: "r1", dispatchMode: mode("start_immediately") })] },
  { name: "a usage limit's planned resume", seed: [thread({ activeProviderThreadId: "pt", limitRecovery: { requestId: "plan", runId: "r1", resetAt: AT, autoResume: true } }), session("s1", "codex", { lastError: "Limit reached" }), conversation("pt", "s1"), ...run(1, { status: "failed" }), item("e1", "error", 1_000_005, { status: "failed", failure: failure() })], commands: [send("a", { createdBy: "agent", creationSource: "server", usageLimitContinuationOfRunId: "r1", usageLimitRecoveryRequestId: "other" }), send("b", { createdBy: "agent", creationSource: "server", usageLimitContinuationOfRunId: "r1", usageLimitRecoveryRequestId: "plan" })] },
  { name: "a snoozed thread plans its resume again", seed: [thread({ activeProviderThreadId: "pt", snoozedUntil: "2099-01-01T00:00:00.000Z", limitRecovery: { requestId: "plan", runId: "r1", resetAt: AT, autoResume: true } }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "failed" }), item("e1", "error", 1_000_005, { status: "failed", failure: failure() })], commands: [send("a", { createdBy: "agent", creationSource: "server", usageLimitContinuationOfRunId: "r1", usageLimitRecoveryRequestId: "plan" })] },
  { name: "an idle compaction that is too late is dropped", seed: [...idle(), ...run(2, { status: "running" })], commands: [send("a", { text: "/compact", createdBy: "agent", creationSource: "server", idleCompaction: "beforeCacheExpires", dispatchMode: mode("start_immediately") })] },
  { name: "a declined steer takes its place in the queue", seed: [...idle(), ...run(2, { status: "running" }), event("message.updated", "t1", { createdBy: "user", creationSource: "web", id: "m-a", threadId: "t1", runId: "r1", nodeId: "n-r1", role: "user", text: "Do a", attachments: [], streaming: false, createdAt: AT, updatedAt: AT }), prompt("m-a", 1_000_003, { inputIntent: "steer", text: "Do a" }), ...run(3, { status: "queued", queuePosition: 1 }), ...run(4, { status: "queued", queuePosition: 2 })], commands: [send("a", { dispatchMode: queued, steerFollowUpOfRunId: "r1", steerFollowUpAfterRunOrdinal: 3 })] },
  { name: "a declined steer of a stopped run is dropped", seed: [...idle(), stopped(), event("message.updated", "t1", { createdBy: "user", creationSource: "web", id: "m-a", threadId: "t1", runId: "r1", nodeId: "n-r1", role: "user", text: "Do a", attachments: [], streaming: false, createdAt: AT, updatedAt: AT })], commands: [send("a", { dispatchMode: queued, steerFollowUpOfRunId: "r1" })] },

  { name: "a fresh session", seed: idle(), commands: [send("a", { freshContext: true })] },
  { name: "a fresh session ends a session of its own", seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("claude", "opus") }), session("s1", "claude"), conversation("pt", "s1", "claude"), ...run(1, { modelSelection: model("claude", "opus") })], commands: [send("a", { freshContext: true })] },
  { name: "a fresh session does not end running work", live: ["s1"], busy: ["s1"], seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("claude", "opus") }), session("s1", "claude"), conversation("pt", "s1", "claude"), ...run(1, { modelSelection: model("claude", "opus") })], commands: [send("a", { freshContext: true }), send("b", { freshContext: true, scheduledTaskId: "task", creationSource: "server" })] },
  { name: "another provider is told everything", seed: [...idle(), ...run(2, { status: "failed" }, { reply: "Half" }), ...run(3, { status: "cancelled", startedAt: null })], commands: [send("a", { modelSelection: model("claude", "opus") })] },
  { name: "a provider that was here before is told what it missed", seed: [thread({ activeProviderThreadId: "pt2", modelSelection: model("claude", "opus") }), session("s1"), session("s2", "claude"), conversation("pt", "s1"), conversation("pt2", "s2", "claude", { firstRunOrdinal: 2, lastRunOrdinal: 2 }), ...run(1, {}, { reply: "One" }), ...run(2, { providerThreadId: "pt2", modelSelection: model("claude", "opus") }, { reply: "Two" })], commands: [send("a", { modelSelection: model("codex") })] },
  { name: "another account continues the native conversation", seed: idle(), commands: [send("a", { modelSelection: model("codex2") })] },
  { name: "another account waits for running work", live: ["s1"], busy: ["s1"], seed: idle(), commands: [send("a", { modelSelection: model("codex2") }), send("b", { modelSelection: model("claude", "opus") })] },
  { name: "imported history reaches the first turn", seed: [thread({ historyOrigin: "v1_import" }), prompt("old", 1, { runId: null, nodeId: null, providerThreadId: null, text: "Before" }), item("old-reply", "assistant_message", 2, { runId: null, nodeId: null, providerThreadId: null, messageId: "old-reply", text: "Sure", streaming: false })], commands: [send("a")] },

  { name: "a fork's first run is forked by the provider", seed: [...idle(), ...forked()], commands: [send("a", { threadId: "t2" })] },
  { name: "a fork on another provider is told the parent's conversation", seed: [...idle(), ...forked()], commands: [send("a", { threadId: "t2", modelSelection: model("claude", "opus") })] },
  { name: "a side chat is told what the main thread did since", seed: [...idle(), ...run(2, { status: "running" }, { reply: "Working" }), ...forked({ sideChat: true })], commands: [send("a", { threadId: "t2" })] },
  { name: "a fork merges back", seed: [...idle(), ...forked({}, "consumed"), conversation("t2-pt", "s1", "codex", { appThreadId: "t2" }), ...run(1, {}, { thread: "t2", reply: "Fork answer" }), merge("x1", 1), merge("x2", 2)], commands: [send("a"), send("b", { dispatchMode: queued })] },
  { name: "a fresh start leaves the fork's context behind", seed: [...idle(), ...forked()], commands: [send("a", { threadId: "t2", freshContext: true })] },

  { name: "a plan is carried out", seed: [...idle(), event("plan.updated", "t1", { id: "plan1", kind: "proposed_plan", threadId: "t1", runId: "r1", nodeId: "n-r1", status: "active", markdown: "# Plan" }, { runId: "r1" })], commands: [send("a", { sourcePlanRef: { threadId: "t1", planId: "none" } }), send("b", { sourcePlanRef: { threadId: "t1", planId: "plan1" } })] },
  { name: "a goal starts or is refused", seed: idle(), commands: [send("a", { text: "/goal Ship it" })] },
  { name: "Claude's goals only clear", seed: [thread({ modelSelection: model("claude", "opus") })], commands: [send("a", { text: "/goal pause" })] },
  { name: "a goal that shows waits behind the turn", live: ["s1"], seed: busy(), commands: [send("a", { text: "/goal", deliveryIntent: "auto" })] },
  { name: "a goal stops the turn in its way", live: ["s1"], needs: "run.interrupt", seed: busy(), commands: [send("a", { text: "/goal Ship it", deliveryIntent: "auto" })] },
  { name: "a result is asked of a whole turn", live: ["s1"], seed: busy(), commands: [send("a", { deliveryIntent: "auto", outputSchema: { type: "object", properties: { ok: { type: "boolean" } } } }), send("b", { outputSchema: { type: "object", contains: {} } }), send("c", { text: "/compact", outputSchema: { type: "object" } })] },
  { name: "a message that is too long", seed: idle(), commands: [send("a", { text: "x*120001" })] },
  // Mode limits: what an agent may do to a thread its user raised.
  { name: "a limited caller on a thread above it", limit: { runtimeMode: "approval-required", interactionMode: "default" }, seed: idle(), commands: [send("a")] },
  { name: "a limited caller cannot steer a turn that started broader", live: ["s1"], limit: { runtimeMode: "approval-required", interactionMode: "default" }, seed: busy({}, {}, { runtimeMode: "approval-required" }), commands: [send("a", { deliveryIntent: "steer" })] },
  { name: "a limited caller's early steer waits for its own turn", live: ["s1"], limit: { runtimeMode: "approval-required", interactionMode: "default" }, seed: busy({ status: "starting" }, { turn: null }, { runtimeMode: "approval-required" }), commands: [send("a", { deliveryIntent: "steer" })] },
  { name: "a guest's message is sent once, by the owner", seed: idle({ guestShare: { id: "share", host: "h", createdAt: AT, expiresAt: "2099-01-01T00:00:00.000Z", guestName: "Ada", messages: [{ id: "g1", text: "/run it", status: "pending", submittedAt: AT }] } }), commands: [send("a", { guestMessageId: "g1" }), send("b", { guestMessageId: "g1" }), send("c", { context: { version: 1, records: [], guest: { guestMessageId: "g1", name: "Eve", text: "x" } } })] },
  { name: "an agent's message continues the work of the child it came from", seed: [...idle(), task("k1", { childThreadId: "t9" })], commands: [send("a", { createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" })] },
  { name: "a declined steer of a cancelled run waits for a person", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "cancelled" }), event("message.updated", "t1", { createdBy: "user", creationSource: "web", id: "m-a", threadId: "t1", runId: "r1", nodeId: "n-r1", role: "user", text: "Do a", attachments: [], streaming: false, createdAt: AT, updatedAt: AT })], commands: [send("a", { dispatchMode: queued, steerFollowUpOfRunId: "r1", steerFollowUpAfterRunOrdinal: 1 })] },
  { name: "a limited run is resumed by hand", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "failed" }), item("e1", "error", 1_000_005, { status: "failed", failure: failure() })], commands: [send("a", { manualContinuationOfRunId: "r1", text: "x" })] },
  { name: "a wake passes a held queue unless Stop came first", seed: [...busy(), ...run(2, { status: "queued", queueHeld: true, queuePosition: 1 })], commands: [wake("a", { kind: "background_task" }, { creationSource: "provider" }), wake("b", { kind: "monitor" })] },
  { name: "a wake behind a stopped run is held", seed: [...busy(), stopped(), ...run(2, { status: "queued", queueHeld: true, queuePosition: 1 })], commands: [wake("a", { kind: "background_task" }, { creationSource: "provider" })] },
  { name: "work a restart cut short continues", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { restartCancelledBackgroundWork: [{ kind: "subagent", label: "Look" }] })], commands: [wake("a", { kind: "system" }, { restartContinuationOfRunId: "r1", dispatchMode: mode("start_immediately") })] },
  { name: "a lost dev server is no reason to continue", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { restartCancelledBackgroundWork: [{ kind: "shell", label: "vite" }] })], commands: [wake("a", { kind: "system" }, { restartContinuationOfRunId: "r1", dispatchMode: mode("start_immediately") })] },
  { name: "an active goal ends for another", live: ["s1"], needs: "run.interrupt", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1", "codex", { goal: { objective: "Ship", status: "active" } }), ...run(1, { status: "running" })], commands: [send("a", { text: "/goal clear", deliveryIntent: "steer" })] },
  { name: "a goal sent to the queue only waits", live: ["s1"], seed: busy(), commands: [send("a", { text: "/goal Ship it", dispatchMode: queued })] },
  { name: "a merge comes with a provider change", seed: [...idle(), ...forked({}, "consumed"), conversation("t2-pt", "s1", "codex", { appThreadId: "t2" }), ...run(1, {}, { thread: "t2", reply: "Fork answer" }), merge("x1", 1)], commands: [send("a", { modelSelection: model("claude", "opus") })] },
  { name: "a fresh session waits for a merge", seed: [...idle(), ...forked({}, "consumed"), conversation("t2-pt", "s1", "codex", { appThreadId: "t2" }), ...run(1, {}, { thread: "t2", reply: "Fork answer" }), merge("x1", 1)], commands: [send("a", { freshContext: true })] },
  { name: "a side chat opened during the first turn has only its digest", seed: [...busy({}, { reply: "Working" }), thread({ id: "t2", lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1", sideChat: true } }), event("context-transfer.created", "t2", { id: "f1", type: "fork", sourceThreadId: "t1", targetThreadId: "t2", sourcePoint: { threadId: "t1" }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status: "pending", resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: AT, consumedAt: null })], commands: [send("a", { threadId: "t2" })] },
  { name: "a fork from a run the parent went past", seed: [...idle(), ...run(2, { status: "rolled_back" }, { reply: "Undone" }), ...run(3, {}, { reply: "Later" }), ...forked()], commands: [send("a", { threadId: "t2" }), send("b", { threadId: "t2", dispatchMode: queued })] },
  { name: "a fork from a failed run is told", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "failed" }, { reply: "Half" }), ...forked()], commands: [send("a", { threadId: "t2" })] },
  { name: "a fork another provider cannot make", seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("slow") }), session("s1", "slow"), conversation("pt", "s1", "slow"), ...run(1, { modelSelection: model("slow") }, { reply: "One" }), thread({ id: "t2", modelSelection: model("slow"), lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1" }, forkedFrom: { type: "run", threadId: "t1", runId: "r1" } }), { ...forked()[1], payload: { ...forked()[1].payload, sourceProviderInstanceId: "slow" } }], commands: [send("a", { threadId: "t2" })] },
  { name: "imported history follows a provider change before the first turn", seed: [thread({ historyOrigin: "v1_import", activeProviderThreadId: "pt" }), conversation("pt", null, "codex", { nativeThreadRef: null, firstRunOrdinal: null, lastRunOrdinal: null }), prompt("old", 1, { runId: null, nodeId: null, providerThreadId: null, text: "Before" })], commands: [send("a", { modelSelection: model("claude", "opus") })] },
  { name: "a cleared conversation is not told again", seed: [...idle(), ...run(2, { freshContext: true, providerThreadId: "pt2" }, { reply: "After" }), conversation("pt2", "s1", "codex", { firstRunOrdinal: 2, lastRunOrdinal: 2 })], commands: [send("a", { modelSelection: model("claude", "opus") })] },
  { name: "a message after a scheduled side conversation continues the thread's own", seed: [...idle(), ...run(2, { freshContext: true, providerThreadId: "pt2" }, { item: { scheduledTaskId: "task" }, message: { scheduledTaskId: "task" } }), conversation("pt2", "s1", "codex", { firstRunOrdinal: 2, lastRunOrdinal: 2 })], commands: [send("a")] },
  { name: "a thread is created with its first message", seed: [thread({ id: "t0" })], commands: [create("a", { initialMessage: { messageId: "m-a", text: "Do a", attachments: [], titleSeed: "Do a" } }), create("b", { threadId: "t5", initialMessage: { messageId: "m-b", text: "Do b", attachments: [], titleSeed: "Do b", workspaceStrategy: { type: "worktree", baseRef: "main" } } })] },
  { name: "work sent to a finished child is a new task of its parent", seed: [...idle(), ...child()], commands: [send("a", { threadId: "t2" }), send("b", { threadId: "t2", text: "/compact" })] },
  { name: "a chained send after another", seed: idle(), commands: [send("a"), send("b"), send("c", { deliveryIntent: "auto" }), send("d", { freshContext: true })] },
  { name: "threads that take no messages", seed: [thread({ creationSource: "provider", lineage: { parentThreadId: "t0", relationshipToParent: "subagent", rootThreadId: "t0" } }), thread({ id: "t3", handoff: { state: "departed", handoffId: "h1", environmentId: "env", threadId: "t9", label: "Laptop" } })], commands: [send("a"), send("b", { threadId: "t3" }), send("c", { threadId: "t4" })] },
];

function create(id, p) {
  return { type: "thread.create", commandId: `c-${id}`, threadId: "t1", projectId: "p", title: "New thread", modelSelection: model(), runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: "/w", createdBy: "user", creationSource: "web", ...p };
}
function child() {
  return [
    task("k1", { childThreadId: "t2", completionDelivery: { state: "delivered", observedByRunId: null } }),
    thread({ id: "t2", creationSource: "mcp", createdBy: "agent", activeProviderThreadId: "t2-pt", lineage: { parentThreadId: "t1", relationshipToParent: "subagent", rootThreadId: "t1" }, forkedFrom: { type: "node", threadId: "t1", nodeId: "k1" } }),
    conversation("t2-pt", "s1", "codex", { appThreadId: "t2" }), ...run(1, {}, { thread: "t2", reply: "Result k1" }),
  ];
}
function forked(lineage = {}, status = "pending") {
  return [
    thread({ id: "t2", lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1", ...lineage }, forkedFrom: { type: "run", threadId: "t1", runId: "r1" } }),
    event("context-transfer.created", "t2", { id: "f1", type: "fork", sourceThreadId: "t1", targetThreadId: "t2", sourcePoint: { threadId: "t1", runId: "r1" }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status, resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: AT, consumedAt: null }),
  ];
}
function merge(id, n) {
  return event("context-transfer.created", "t1", { id, type: "merge_back", sourceThreadId: "t2", targetThreadId: "t1", sourcePoint: { threadId: "t2", runId: "t2-r1" }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status: "pending", resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: at(n), consumedAt: null });
}

// ---- the queue ------------------------------------------------------------------------------------
// Recorded into queue.json. A held queue keeps the TypeScript server's own reaction to the seeded rows out
// of the way: only the commands start something. It also releases held messages nobody typed once a later
// run completed, so threads with such messages end their last run by a stop.
const held = (n, p = {}, x = {}) => run(n, { status: "queued", queueHeld: true, queuePosition: n, ...p }, x);
const act = (type, id = "c", p = {}) => ({ type, commandId: `c-${id}`, threadId: "t1", ...p });
const resume = act("queue.resume");
const on = (id, name) => ({ modelSelection: model(id, name) });
const halted = (p = {}) => [thread({ activeProviderThreadId: "pt", ...p }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "interrupted" }, { reply: "Answer 1" })];
const place = (p = {}) => [
  event("checkpoint-scope.created", "t1", { id: "checkpoint-scope:thread:t1:name:root", threadId: "t1", runId: "r1", nodeId: "n-r1", parentScopeId: null, providerThreadId: "pt", kind: "root_run", ordinalWithinParent: 0, advancesAppRunCount: true, cwd: "/w", createdAt: AT, ...p }),
  event("node.updated", "t1", { id: "n-r2", threadId: "t1", runId: "r2", parentNodeId: null, rootNodeId: "n-r2", kind: "root_turn", status: "pending", countsForRun: true, providerThreadId: "pt", providerTurnId: null, nativeItemRef: null, runtimeRequestId: null, checkpointScopeId: "checkpoint-scope:thread:t1:name:root", startedAt: null, completedAt: null }, { runId: "r2" }),
];
const note = { createdBy: "agent", creationSource: "server", notification: { source: { kind: "command" }, outcome: "completed", summary: "Command ended" } };
const told = (taskIds) => ({ createdBy: "agent", creationSource: "server", text: "", delegatedCompletion: { parentRunId: "r1", generation: 1, taskIds } });
const watch = (n, p = {}) => ({ startedAt: AT, headSha: `sha${n}`, failedChecks: [], passed: false, passedChecks: [], remarksThrough: AT, remarkIds: [], conflicting: false, wakes: 0, ...p });
const pull = (n, p = {}) => ({ host: "github.com", repository: "o/r", number: n, url: `https://github.com/o/r/pull/${n}`, source: "agent", linkedAt: AT, snapshot: null, stack: null, watch: watch(n), ...p });
const stamp = (n, p = {}) => ({ host: "github.com", repository: "o/r", number: n, watchStartedAt: AT, headSha: `sha${n}`, section: { text: `News on ${n}`, outcome: n === 2 ? "failed" : "completed", summary: `#${n}: passed` }, ...p });
const news = (...stamps) => ({ createdBy: "agent", creationSource: "server", text: "News on several", notification: { source: { kind: "monitor", pullRequest: stamps[0], ...(stamps.length > 1 ? { otherPullRequests: stamps.slice(1) } : {}) }, outcome: "updated", summary: "several" } });
const preparation = (p = {}) => item("prep", "command_execution", 1_000_002, { input: "Preparing workspace", title: "Preparing workspace", status: "running", completedAt: null, output: "old", exitCode: 3, ...p });
const preparing = (p = {}, x = {}) => [thread({ activeProviderThreadId: "pt" }), conversation("pt", null, "codex", { nativeThreadRef: null, status: "not_loaded" }), ...run(1, { status: "preparing", workspacePreparation: { type: "worktree", baseRef: "main" }, ...p }, { turn: null, ...x })];
const promote = (id = "c", p = {}) => act("queued-message.promote-to-steer", id, { queuedRunId: "r2", targetRunId: "r1", ...p });

export const queue = [
  { name: "resume starts the first message, and a repeat starts nothing", seed: [...idle(), ...held(2), ...held(3)], commands: [resume, resume] },
  { name: "one message is sent now", seed: [...idle(), ...held(2), ...held(3)], commands: [act("queued-run.start", "c", { runId: "r3" })] },
  { name: "a message overtaken by another run moves behind it", seed: [...idle(), ...held(2), ...run(3, {}, { reply: "Answer 3" })], commands: [resume] },
  { name: "a run cancelled before it started overtakes nothing", seed: [...idle(), ...held(2), ...run(3, { status: "cancelled", startedAt: null }, { turn: null })], commands: [resume] },
  { name: "the thread moved while the message waited", seed: [...idle({ worktreePath: "/moved" }), ...held(2), ...place()], commands: [resume] },
  { name: "the same place is used again", seed: [...idle(), ...held(2), ...place()], commands: [resume] },
  { name: "a new model for the session", seed: [...idle(), ...held(2, on("codex", "gpt-large"))], commands: [resume] },
  { name: "a new model that needs a new session", live: ["s1"], seed: [...idle(), ...held(2, on("codex", "restart"))], commands: [resume] },
  { name: "and waits while the old one works", live: ["s1"], busy: ["s1"], seed: [...idle(), ...held(2, on("codex", "restart")), ...held(3)], commands: [resume] },
  { name: "a new model that needs a new conversation", live: ["s1"], seed: [...idle(), ...held(2, on("codex", "handoff"))], commands: [resume] },
  { name: "a model its provider refuses fails the run", seed: [...idle(), ...held(2, on("codex", "reject")), ...held(3)], commands: [resume] },
  { name: "another provider is handed the conversation", live: ["s1"], seed: [...idle(), ...held(2, on("claude", "opus")), ...held(3)], commands: [resume] },
  { name: "another provider while the first still works", live: ["s1"], busy: ["s1"], seed: [...idle(), ...held(2, on("claude", "opus"))], commands: [resume] },
  { name: "a provider that saw part of it gets the rest", seed: [...idle(), session("s2", "claude"), conversation("pt2", "s2", "claude", { firstRunOrdinal: 2, lastRunOrdinal: 3 }), ...run(2, { ...on("claude", "opus"), providerThreadId: "pt2" }, { reply: "Answer 2" }), ...run(3, { ...on("claude", "opus"), providerThreadId: "pt2", status: "failed" }, { reply: "Answer 3" }), ...held(4)], commands: [resume] },
  { name: "another account goes on in the native conversation", live: ["s1"], seed: [...idle(), ...held(2, on("codex2"))], commands: [resume] },
  { name: "another account waits for the busy session", live: ["s1"], busy: ["s1"], seed: [...idle(), ...held(2, on("codex2"))], commands: [resume] },
  { name: "a provider nobody configured fails the run", seed: [...idle(), ...held(2, on("gone")), ...held(3)], commands: [resume] },
  { name: "a failed start keeps the prompt of a steer that fell back", seed: [...idle(), ...held(2, on("gone")), prompt("m-r2", 2_000_001, { runId: "r2", nodeId: "n-r2", inputIntent: "steer", status: "pending" })], commands: [resume] },
  { name: "a prompt stored when it was queued keeps its row", seed: [...idle(), ...held(2), prompt("m-r2", 2_000_001, { runId: "r2", nodeId: "n-r2", inputIntent: "queued_turn", status: "pending", startedAt: null, completedAt: null })], commands: [resume] },
  { name: "a fresh start", live: ["s1"], seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("claude", "opus") }), session("s1", "claude"), conversation("pt", "s1", "claude"), ...run(1, on("claude", "opus"), { reply: "Answer 1" }), ...held(2, { ...on("claude", "opus"), freshContext: true }), ...held(3, on("claude", "opus"))], commands: [resume] },
  { name: "a message queued before a fresh start follows it", seed: [...idle(), session("s2"), conversation("pt2", "s2", "codex", { firstRunOrdinal: 3, lastRunOrdinal: 3 }), ...held(2), ...run(3, { freshContext: true, providerThreadId: "pt2" }, { reply: "Answer 3" })], commands: [resume] },
  { name: "a fresh start in a fork drops what it inherits", seed: [...idle(), thread({ id: "t2", activeProviderThreadId: "t2-pt", lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1" }, forkedFrom: { type: "run", threadId: "t1", runId: "r1" } }), conversation("t2-pt", null, "codex", { appThreadId: "t2", nativeThreadRef: null, firstRunOrdinal: null, lastRunOrdinal: null, status: "not_loaded" }), forked()[1], ...held(1, { freshContext: true }, { thread: "t2" })], commands: [act("queue.resume", "c", { threadId: "t2" })] },
  { name: "history from before the import", seed: [thread({ historyOrigin: "v1_import" }), item("old1", "user_message", 1, { runId: null, nodeId: null, providerThreadId: null, createdBy: "user", creationSource: "web", messageId: "o1", inputIntent: "turn_start", text: "Old question", attachments: [] }), item("old2", "assistant_message", 2, { runId: null, nodeId: null, providerThreadId: null, messageId: "o2", text: "Old answer", streaming: false }), conversation("pt", null, "codex", { nativeThreadRef: null, firstRunOrdinal: null, lastRunOrdinal: null, status: "not_loaded" }), ...held(1)], commands: [resume] },
  { name: "a notice follows the thread's model and the active session", seed: [...halted(on("codex", "gpt-large")), ...held(2, {}, { message: note })], commands: [resume] },
  { name: "a monitor's notice follows the thread to another provider", live: ["s1"], seed: [...halted(on("claude", "opus")), ...held(2, {}, { message: { ...note, notification: { ...note.notification, source: { kind: "monitor" } } } })], commands: [resume] },
  { name: "delegated results count their whole cohort", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "interrupted", delegatedCompletion: cohort(["k1", "k2"], "m-r2") }), task("k1"), task("k2", { status: "failed", title: null }), task("k3", { completionDelivery: { state: "delivered", observedByRunId: null } }), ...held(2, {}, { message: told(["k1", "k2"]) })], commands: [resume] },
  { name: "an agent's message sent by hand starts its own work", seed: [...halted(), ...held(2, {}, { message: { createdBy: "agent", creationSource: "mcp", senderThreadId: "t9" } })], commands: [resume] },
  { name: "a scheduled goal the provider cannot pause fails", seed: [...halted(on("claude", "opus")), ...held(2, on("claude", "opus"), { message: { text: "/goal pause", scheduledTaskId: "task", creationSource: "server" } })], commands: [resume] },
  { name: "news on a watch that ended leaves the queue", seed: [...halted({ pullRequests: [pull(1), pull(2, { watch: watch(2, { headSha: "pushed" }) })] }), ...held(2, {}, { message: news(stamp(2)) }), ...held(3, {}, { message: news(stamp(9)) }), ...held(4)], commands: [resume] },
  { name: "news on several tells the ones still current", seed: [...halted({ pullRequests: [pull(1), pull(2, { snapshot: { state: "merged", title: "T", headBranch: "h", baseBranch: "main", isDraft: false, updatedAt: AT, syncedAt: AT } }), pull(3)] }), ...held(2, {}, { message: news(stamp(1), stamp(2), stamp(3)) })], commands: [resume] },
  { name: "news on two tells the one left without its section", seed: [...halted({ pullRequests: [pull(1), pull(2, { watch: undefined })] }), ...held(2, {}, { message: news(stamp(1), stamp(2)) })], commands: [resume] },
  { name: "a question already answered leaves the queue", seed: [...halted(), task("k1", { status: "running", result: null, completedAt: null, childThreadId: "t3" }), thread({ id: "t3" }), ...held(2, {}, { message: { ...note, id: "m-r2", notification: { source: { kind: "delegated_task", taskIds: ["k1"] }, outcome: "updated", summary: "A question" } } }), ...held(3)], commands: [resume] },
  { name: "why a queue does not resume", seed: [...idle(), ...run(2, { status: "failed" }), item("e1", "error", 2_000_009, { runId: "r2", nodeId: "n-r2", status: "failed", failure: failure() }), ...held(3), thread({ id: "t4", archivedAt: AT }), thread({ id: "t5", worktreePath: null }), ...run(1, { status: "failed", startedAt: null, workspacePreparation: { type: "worktree", baseRef: "main" } }, { thread: "t5", turn: null }), ...held(2, {}, { thread: "t5" }), thread({ id: "t6" })], commands: [resume, act("queued-run.start", "d", { runId: "r3" }), act("queued-run.start", "e", { runId: "r9" }), act("queue.resume", "f", { threadId: "t4" }), act("queue.resume", "g", { threadId: "t5" }), act("queue.resume", "h", { threadId: "t6" })] },
  { name: "reordering", seed: [...halted(), ...held(2, {}, { message: told([]) }), ...held(3), ...held(4), ...held(5)], commands: [["r5", "r3"], ["r3", null], ["r4", "r2"], ["r2", null], ["r4", "r9"], ["r1", null], ["r4", "r4"]].map(([runId, beforeRunId], i) => act("queued-run.reorder", `${i}`, { runId, beforeRunId })) },
  { name: "cancelling a message and a wake", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "interrupted", delegatedCompletion: cohort(["k1", "k2"], "m-r2") }), task("k1"), task("k2"), task("k3", { completionDelivery: { state: "pending", observedByRunId: null } }), ...held(2, {}, { message: told(["k1", "k2"]) }), ...held(3)], commands: [act("queued-run.cancel", "a", { runId: "r3" }), act("queued-run.cancel", "b", { runId: "r2" }), act("queued-run.cancel", "c", { runId: "r2" })] },
  { name: "editing", seed: [...idle(), ...held(2, { steerWhenReadyRunId: "r9" }, { message: { followsThreadSelection: true, attachments: [image] } }), ...held(3, { outputSchema: { type: "object" } }), prompt("m-r3", 3_000_001, { runId: "r3", nodeId: "n-r3", inputIntent: "queued_turn", status: "pending" })], commands: [["r2", { text: "New" }], ["r2", { text: "/plan", ...on("claude", "opus") }], ["r2", { text: "Bare", attachments: [] }], ["r3", { text: "New", context: { version: 1, records: [] } }], ["r3", { text: "/goal ship" }], ["r2", { text: " " }], ["r1", { text: "x" }], ["r2", { text: "/goal pause" }]].map(([runId, p], i) => act("queued-run.edit", `${i}`, { runId, ...p })) },
  { name: "a promoted message joins the turn", live: ["s1"], seed: [...busy(), ...held(2, on("codex", "gpt-large")), ...held(3)], commands: [promote(), promote("d", { queuedRunId: "r3" }), promote("e")] },
  { name: "a promoted message restarts a turn that takes no files", live: ["s1"], seed: [thread({ activeProviderThreadId: "pt", modelSelection: model("claude", "opus") }), session("s1", "claude"), conversation("pt", "s1", "claude"), ...run(1, { status: "running", ...on("claude", "opus") }), ...held(2, on("claude", "opus"), { message: { attachments: [image] } })], commands: [promote()] },
  { name: "a promoted message is parked until the turn runs", live: ["s1"], seed: [...busy({ status: "starting" }, { turn: null }), ...held(2), ...held(3, {}, { message: { text: "/plan it" } })], commands: [promote(), promote("d", { queuedRunId: "r3" }), promote("e", { queuedRunId: "r3" })] },
  { name: "a caller held to supervised parks nothing", live: ["s1"], limit: { runtimeMode: "approval-required", interactionMode: "default" }, seed: [...busy({ status: "starting" }, { turn: null }, { runtimeMode: "approval-required" }), ...held(2)], commands: [promote()] },
  { name: "a promoted goal stops the turn in its way", live: ["s1"], seed: [...busy(), ...held(2, {}, { message: { text: "/goal ship it" } }), ...held(3)], commands: [promote("c", { queuedRunId: "r2" })] },
  { name: "a promoted message skips a compaction", live: ["s1"], seed: [...busy({}, { message: { text: "/compact" } }), ...held(2), ...held(3)], commands: [promote("c", { queuedRunId: "r3" })] },
  { name: "messages that cannot be promoted", live: ["s1"], seed: [...busy(), ...held(2, { freshContext: true }), ...held(3, { outputSchema: { type: "object" } }), ...held(4, {}, { message: note })], commands: [promote("a"), promote("b", { queuedRunId: "r3" }), promote("c", { queuedRunId: "r4" }), promote("d", { queuedRunId: "r9" })] },
  { name: "a prepared run is released", seed: [...preparing(), preparation()], commands: [act("prepared-run.progress", "a", { runId: "r1", phase: "worktree" }), act("prepared-run.progress", "b", { runId: "r1", phase: "setup" }), act("prepared-run.release", "c", { runId: "r1" }), act("prepared-run.release", "d", { runId: "r1" })] },
  { name: "a prepared run fails and is tried again", seed: [...preparing(), preparation(), ...held(2)], commands: [act("prepared-run.fail", "a", { runId: "r1", failure: failure({ class: "validation_error", message: "No such branch", retryable: false, resetAt: undefined }) }), act("prepared-run.retry", "b", { runId: "r1" }), act("prepared-run.retry", "c", { runId: "r1" })] },
  { name: "a stopped preparation is tried again", seed: [...preparing({ status: "interrupted", startedAt: null }), preparation({ status: "interrupted" }), stopped(), item("stop-2", "run_interrupt_result", 1_900_001, { message: "Stopped", title: "Stopped" })], commands: [act("prepared-run.retry", "a", { runId: "r1" })] },

  // Entries with `events` are rows a provider writes; the server's own reaction to them follows.
  { name: "a finished run starts the next one", seed: [...busy(), ...held(2, { queueHeld: undefined }), ...held(3, { queueHeld: undefined })], commands: [ends("completed")] },
  { name: "a provider failure holds what people sent, not the provider's own wake", seed: [...busy(), ...held(2, { queueHeld: undefined }), ...held(3, { queueHeld: undefined }, { message: { ...note, creationSource: "provider" } })], commands: [ends("failed", { class: "provider_error" })] },
  { name: "a refused request holds nothing", seed: [...busy(), ...held(2, { queueHeld: undefined })], commands: [ends("failed", { class: "validation_error" })] },
  { name: "a usage limit leaves the queue waiting", seed: [...busy(), ...held(2, { queueHeld: undefined })], commands: [ends("failed", { resetAt: "2099-01-01T00:00:00.000Z" })] },
  { name: "a worktree that was never made holds the queue", seed: [...preparing(), thread({ activeProviderThreadId: "pt", worktreePath: null }), preparation(), ...held(2, { queueHeld: undefined })], commands: [act("prepared-run.fail", "a", { runId: "r1", failure: failure({ class: "unknown", resetAt: undefined }) }), { events: [] }] },
  { name: "a later run releases what nobody will review", seed: [...busy(), ...held(2), ...held(3, {}, { message: { createdBy: "agent", creationSource: "server" } }), ...held(4, {}, { message: { scheduledTaskId: "task" } })], commands: [ends("completed")] },
  { name: "but not a stopped one", seed: [...busy(), stopped(), ...held(2, {}, { message: { createdBy: "agent", creationSource: "server" } })], commands: [ends("completed")] },
  { name: "steers a run never read go back in front", seed: [...busy(), steer("s1", 1_000_010), steerMessage("s1"), ...held(2, { queueHeld: undefined }), steer("s2", 1_000_011, { inputIntent: "promoted_queued_to_steer" }), steerMessage("s2", { followsThreadSelection: true })], commands: [ends("completed")] },
  { name: "a stop drops the steers it reached, in words", seed: [...busy(), stopped(), steer("s1", 1_000_010), steerMessage("s1")], commands: [ends("interrupted")] },
  { name: "a restarted turn that took no prompt is tried again", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "interrupted" }), ...run(2, { status: "running", restartContinuationOfRunId: "r1" }, { turn: null })], commands: [ends("failed", { class: "transport_error" }, 2)] },
  { name: "a parked message goes in once the turn runs", live: ["s1"], seed: [...busy({}, { turn: null }), ...held(2, { queueHeld: undefined, steerWhenReadyRunId: "r1" }), ...held(3, { queueHeld: undefined, steerWhenReadyRunId: "r1" })], commands: [{ events: [event("provider-turn.updated", "t1", { id: "u-r1", providerThreadId: "pt", nodeId: "n-r1", runAttemptId: "a-r1", nativeTurnRef: { driver: "codex", nativeId: "turn-r1", strength: "strong" }, ordinal: 1, status: "running", startedAt: at(10), completedAt: null }, { runId: "r1" })] }] },
];

/** The provider's rows for the end of run `n`, with the error a failed one leaves. */
function ends(status, fail = {}, n = 1) {
  const [created] = run(n, { status, ...(n === 2 ? { restartContinuationOfRunId: "r1" } : {}) }, { turn: null });
  const error = item(`e-r${n}`, "error", n * 1_000_000 + 50, { runId: `r${n}`, nodeId: `n-r${n}`, status: "failed", updatedAt: at(20), failure: failure({ resetAt: undefined, ...fail }) });
  return { events: [...(status === "failed" ? [error] : []), { ...created, type: "run.updated" }] };
}
function steer(id, ordinal, p = {}) {
  return prompt(`m-${id}`, ordinal, { inputIntent: "steer", status: "pending", text: `Steer ${id}`, completedAt: null, ...p });
}
function steerMessage(id, p = {}) {
  return event("message.updated", "t1", { createdBy: "user", creationSource: "web", id: `m-${id}`, threadId: "t1", runId: "r1", nodeId: "n-r1", role: "user", text: `Steer ${id}`, attachments: [], streaming: false, createdAt: AT, updatedAt: AT, ...p }, { runId: "r1" });
}

export { AT, at, model, event, thread, session, conversation, run, item, task, cohort, failure, idle, busy };
