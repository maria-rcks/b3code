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
  { name: "threads that take no messages", seed: [thread({ creationSource: "provider", lineage: { parentThreadId: "t0", relationshipToParent: "subagent", rootThreadId: "t0" } }), thread({ id: "t3", handoff: { state: "departed", handoffId: "h1", environmentId: "env", threadId: "t9", label: "Laptop" } })], commands: [send("a"), send("b", { threadId: "t3" }), send("c", { threadId: "t4" })] },
];

function forked(lineage = {}, status = "pending") {
  return [
    thread({ id: "t2", lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1", ...lineage }, forkedFrom: { type: "run", threadId: "t1", runId: "r1" } }),
    event("context-transfer.created", "t2", { id: "f1", type: "fork", sourceThreadId: "t1", targetThreadId: "t2", sourcePoint: { threadId: "t1", runId: "r1" }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status, resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: AT, consumedAt: null }),
  ];
}
function merge(id, n) {
  return event("context-transfer.created", "t1", { id, type: "merge_back", sourceThreadId: "t2", targetThreadId: "t1", sourcePoint: { threadId: "t2", runId: "t2-r1" }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status: "pending", resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: at(n), consumedAt: null });
}
