// The commands that act on a thread itself; see scenarios.mjs for how these run. `internal` marks a
// command only the server sends, `projects` are rows both sides start with, and `applies` names the live
// sessions that can change their model during a turn.
import { AT, at, busy, cohort, conversation, event, failure, idle, instances, item, model, run, session, task, thread } from "./scenarios.mjs";

const LATER = "2099-01-01T00:00:00.000Z";
let n = 0;
const c = (type, p = {}) => ({ type: `thread.${type}`, commandId: `c-${(n += 1)}`, threadId: "t1", ...p });
const own = (type, p = {}) => c(type, { internal: true, ...p });
const child = (id, lineage, p = {}) => thread({ id, lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1", ...lineage }, ...p });
const fork = (from, to, runId) => event("context-transfer.created", to, { id: `f-${to}`, type: "fork", sourceThreadId: from, targetThreadId: to, sourcePoint: { threadId: from, runId }, basePoint: null, sourceProviderInstanceId: "codex", targetProviderInstanceId: null, targetRunId: null, status: "consumed", resolution: null, createdBy: "user", error: null, createdAt: AT, updatedAt: AT, consumedAt: AT });
const request = (id, p = {}) => event("runtime-request.updated", "t1", { id, nodeId: `n-${id}`, providerTurnId: null, nativeRequestRef: null, kind: "user_input", status: "pending", responseCapability: { type: "message" }, createdAt: AT, resolvedAt: null, ...p });
const requestNode = (id) => event("node.updated", "t1", { id: `n-${id}`, threadId: "t1", runId: "r1", parentNodeId: "n-r1", rootNodeId: "n-r1", kind: "user_input_request", status: "waiting", countsForRun: false, providerThreadId: "pt", providerTurnId: null, nativeItemRef: null, runtimeRequestId: id, checkpointScopeId: null, startedAt: AT, completedAt: null });
const linkCard = item("card", "link_request", 1_000_050, { status: "waiting", completedAt: null, reason: "Need it", linkStatus: "pending" });
const file = (id) => ({ type: "file", id, name: "a.txt", mimeType: "text/plain", sizeBytes: 5 });

const github = (number, p = {}) => ({ host: "GitHub.com", repository: "Pingdotgg/T3code", number, ...p });
const url = (number) => `https://github.com/pingdotgg/t3code/pull/${number}`;
const legacy = (number) => ({ projectId: "p", repository: "pingdotgg/t3code", number, url: url(number) });
const link = (number, p = {}) => ({ host: "github.com", repository: "pingdotgg/t3code", number, url: url(number), source: "manual", linkedAt: AT, snapshot: null, stack: null, ...p });
const watch = (p = {}) => ({ startedAt: AT, headSha: null, failedChecks: [], passed: false, passedChecks: [], conflicting: false, remarksThrough: AT, remarkIds: [], wakes: 0, ...p });
const snapshot = (p = {}) => ({ state: "open", title: "Change", headBranch: "f", baseBranch: "main", isDraft: false, updatedAt: null, syncedAt: at(60), ...p });
const stack = (numbers) => ({ kind: "native", id: "s", number: 1, url: url(1), base: "main", layers: numbers.map((number) => ({ number, headBranch: `b${number}`, state: "open" })) });
const news = (id, p = {}) => ({ messageId: `m-${id}`, text: `News ${id}`, notification: { source: { kind: "monitor" }, outcome: "updated", summary: "News" }, ...p });
const issue = (p = {}) => ({ tracker: "github", host: "GitHub.com", scope: "Pingdotgg/T3code", key: "42", ...p });
const fixedModes = { sessions: { supportsMultipleProviderThreadsPerSession: false, supportsModelSwitchInSession: false, supportsProviderSwitchingViaHandoff: true, supportsRuntimeModeSwitchInSession: false, pendingRequestsSurviveRestart: false } };
const fixedSession = (id) => session(id, "codex", { capabilities: { ...instances[0].capabilities, ...fixedModes } });
const create = (id, p = {}) => c("create", { threadId: id, createdBy: "user", creationSource: "web", projectId: "p", title: "New", modelSelection: model(), runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...p });
const handoff = (state, p = {}) => ({ state, handoffId: "h", environmentId: "env", label: "Desk", ...p });
const limited = (p = {}) => [thread({ activeProviderThreadId: "pt", ...p }), session("s1"), conversation("pt", "s1"), ...run(1, { status: "failed" }), item("err", "error", 1_000_010, { status: "failed", failure: failure({ resetAt: LATER }) })];
const recovery = (p = {}) => ({ runId: "r1", resetAt: LATER, ...p });

export const threads = [
  { name: "creating a thread, plain and with what only the server sends", seed: [thread()], commands: [
    create("t1"), create("a"), create("b", { titleRenamed: true, toolOverrides: { skills: { x: false } }, delegatedFrom: { environmentId: "e", threadId: "far", title: "Far" } }),
    create("d", { linkOrigin: { sessionId: "s", label: "Laptop" }, delegatedFrom: { environmentId: "e", threadId: "far", title: "Far" }, workflowRun: { environmentId: "e", runId: "w", workflow: "ship", step: "one" } }),
  ] },
  { name: "creating a thread with its first message", seed: [thread()], commands: [
    create("a", { worktreePath: "/w", initialMessage: { messageId: "m-a", text: "Go", attachments: [], titleSeed: "Go" } }),
    create("b", { createdBy: "agent", creationSource: "mcp", initialMessage: { messageId: "m-b", text: "Go", attachments: [], senderThreadId: "t1", workspaceStrategy: { type: "worktree", baseRef: "main" } } }),
  ] },
  { name: "importing a conversation twice", seed: [thread()], commands: [
    create("a", { importedNativeThread: { ref: { driver: "codex", nativeId: "native 1", strength: "strong" } } }), c("delete", { threadId: "a" }), create("b", { importedNativeThread: { ref: { driver: "codex", nativeId: "native 1", strength: "strong" } } }),
  ] },
  { name: "visits", seed: [thread({ id: "gone", deletedAt: AT }), thread()], commands: [
    c("visit", { visitedAt: at(5) }), c("visit", { visitedAt: at(1) }), c("visit", { visitedAt: at(1), opened: true, searchQuery: " \"Café Bar\" " }), c("visit", { visitedAt: "soon" }), c("visit", { threadId: "gone", visitedAt: at(5) }), c("visit", { threadId: "none", visitedAt: at(5) }),
  ] },
  { name: "places in the lists", seed: [thread()], commands: [
    c("tag.set", { tag: "a", tagged: true }), c("tag.set", { tag: "a", tagged: true }), c("tag.set", { tag: "b", tagged: true }), c("tag.set", { tag: "a", tagged: false }), c("active.reorder", { orderKey: "a0" }), c("unsnooze", { reason: "user" }), c("unpin"),
    c("auto-settle.set", { enabled: true }), c("auto-settle.set", { enabled: false }), c("auto-settle.set", { enabled: false }), c("auto-settle.set", { enabled: true }), c("pin.reorder", { orderKey: "x" }), c("pin", { orderKey: "p0" }), c("pin", { orderKey: "p1" }), c("pin.reorder", { orderKey: "p0" }), c("pin.reorder", { orderKey: "p2" }),
    c("active.reorder", { orderKey: "a1" }), c("unpin"), c("snooze", { snoozedUntil: AT }), c("snooze", { snoozedUntil: LATER }), c("snooze", { snoozedUntil: LATER }), c("pin"), c("snooze", { snoozedUntil: LATER }), c("unsnooze", { reason: "user" }), c("interaction-mode.set", { interactionMode: "plan" }), c("mark-unread"),
  ] },
  { name: "settling and back", seed: [thread({ pinnedAt: AT, pinOrderKey: "a", activeOrderKey: "b", limitRecovery: { runId: "r", resetAt: LATER, autoResume: true, snooze: true } })], commands: [
    c("settle", { settledAt: at(9) }), c("settle"), c("active.reorder", { orderKey: "x" }), c("unsettle", { reason: "user", restoreUnsettledAt: "never" }), c("unsettle", { reason: "user", restoreUnsettledAt: at(3) }), c("unsettle", { reason: "user" }), c("settle"), c("unsettle", { reason: "user", restoreUnsettledAt: null }), c("settle"), c("pin"), c("settle"), c("unsettle", { reason: "user" }),
    c("auto-settle", { snapshotAt: LATER }),
  ] },
  { name: "automatic settlement", seed: [thread({ snoozedUntil: LATER, snoozedAt: AT }), thread({ id: "t2", settledOverride: "active" }), thread({ id: "t3", archivedAt: AT })], commands: [
    c("auto-settle", { snapshotAt: "2026-01-01T00:00:00.000Z" }), c("auto-settle", { snapshotAt: AT, settledAt: at(4) }), c("auto-settle", { threadId: "t2", snapshotAt: LATER }), c("auto-settle", { threadId: "t3", snapshotAt: LATER }),
  ] },
  { name: "archived and deleted threads refuse", seed: [thread({ archivedAt: AT }), thread({ id: "t2", deletedAt: AT })], commands: [
    c("archive"), c("pin"), c("settle"), c("snooze", { snoozedUntil: LATER }), c("tag.set", { tag: "a", tagged: true }), c("interaction-mode.set", { interactionMode: "plan" }), c("unarchive"), c("unarchive"), c("pin", { threadId: "t2" }), c("metadata.update", { threadId: "t2", title: "x" }), c("pin", { threadId: "none" }), c("delete", { threadId: "none" }), c("archive", { threadId: "none" }),
  ] },
  { name: "settling with a session, a link card and a question", live: ["s1"], busy: ["s1"], seed: [...idle(), requestNode("q"), request("q"), item("ask", "user_input_request", 1_000_020, { nodeId: "n-q", status: "waiting", completedAt: null, requestId: "q", questions: [] }), linkCard], commands: [c("settle", { expectedLatestRunId: "r0" }), c("settle", { expectedLatestRunId: "r1" })] },
  { name: "settling waits for approvals, runs and typed messages", seed: [...busy(), request("q", { kind: "command", responseCapability: { type: "live", providerSessionId: "s1" } })], commands: [c("settle")] },
  { name: "settling a running thread", seed: busy(), commands: [c("settle")] },
  { name: "settling past automatic messages", seed: [...idle(), ...run(2, { status: "queued", queuePosition: 1 }, { message: { createdBy: "agent", creationSource: "server" } }), ...run(3, { status: "queued", queuePosition: 2 }, { message: { scheduledTaskId: "s" } })], commands: [c("settle")] },
  { name: "settling with a typed message queued", seed: [...idle(), ...run(2, { status: "queued", queuePosition: 1 }, { message: { createdBy: "agent", creationSource: "server" } }), ...run(3, { status: "queued", queuePosition: 2 })], commands: [c("settle"), c("snooze", { snoozedUntil: LATER })] },
  { name: "background work holds settlement", seed: [thread({ activeProviderThreadId: "pt" }), session("s1"), conversation("pt", "s1", "codex", { pendingBackgroundTasks: [{ taskId: "x", kind: "subagent" }] }), ...run(1)], commands: [c("settle")] },
  { name: "snoozing behind a usage limit", seed: [...limited(), ...run(2, { status: "queued", queuePosition: 1 })], commands: [c("snooze", { snoozedUntil: LATER }), c("mark-unread")] },
  { name: "marking unread retires a due snooze", seed: idle({ snoozedUntil: at(1), snoozedAt: AT }), commands: [c("mark-unread"), c("mark-unread")] },

  { name: "archiving with work, results and side chats", seed: [
    ...idle(), ...run(2, { status: "preparing", delegatedCompletion: cohort(["k1"], "m-x") }), item("prep", "command_execution", 2_000_010, { runId: "r2", nodeId: "n-r2", status: "running", completedAt: null, input: "Preparing workspace" }), item("ls", "command_execution", 2_000_011, { runId: "r2", nodeId: "n-r2", status: "running", completedAt: null, input: "ls" }),
    ...run(3, { status: "queued", queuePosition: 1 }), task("k1", { completionDelivery: { state: "pending", observedByRunId: null } }), linkCard,
    child("chat", { sideChat: true }), fork("t1", "chat", "r1"), child("old", { sideChat: true }, { archivedAt: AT }), fork("t1", "old", "r1"), child("forked", {}), fork("t1", "forked", "r1"), child("waits", { sideChat: true }), fork("t1", "waits", "r1"), task("k2", { threadId: "waits", runId: null, status: "running", completedAt: null, result: null }),
  ], commands: [c("archive"), c("unarchive")] },
  { name: "archiving waits for delegated tasks", seed: [...idle(), task("k1", { status: "running", completedAt: null, result: null })], commands: [c("archive")] },
  { name: "archiving ends watches, titles and shares", seed: [thread({ pullRequests: [link(7, { watch: watch() }), link(8, { endedWatch: watch({ wakes: 2 }) })], titleRegeneration: { requestId: "x", startedAt: AT }, guestShare: { id: "g", host: "h", createdAt: AT, expiresAt: LATER, guestName: "Sam", messages: [{ id: "gm", text: "?", status: "pending", submittedAt: AT, attachments: [file("f1")] }] } })], commands: [c("archive")] },
  { name: "deleting a thread with everything", seed: [
    ...idle(), ...run(2, { status: "running", delegatedCompletion: cohort(["k1"], "m-r3", { nextGeneration: 4 }) }, { message: { attachments: [file("shared"), file("two")] } }), ...run(3, { status: "queued", queuePosition: 1 }, { message: { attachments: [file("shared")] } }), requestNode("q"), request("q"), request("q0", { status: "resolved", resolvedAt: AT }),
    task("k1", { runId: "r2", completionDelivery: { state: "claimed", observedByRunId: null } }), task("k2", { runId: "r2", completionDelivery: { state: "delivered", observedByRunId: null } }), task("k3", { runId: "r1" }), session("s2", "codex", { status: "stopped" }), session("s3", "claude", { status: "error" }),
    child("kid", { relationshipToParent: "subagent" }), child("grandkid", { parentThreadId: "kid", relationshipToParent: "subagent" }), child("chat", { sideChat: true }), fork("t1", "chat", "r1"), child("forked", {}), fork("t1", "forked", "r1"),
  ], commands: [c("delete", { onlyIfUnused: true }), c("delete"), c("delete")] },
  { name: "a live fork keeps its source's files", seed: [
    thread(), ...run(1, {}, { message: { attachments: [file("a1")] } }), ...run(2, {}, { message: { attachments: [file("a2")] } }), thread({ id: "t2", forkedFrom: { type: "run", threadId: "t1", runId: "r1" }, lineage: { parentThreadId: "t1", relationshipToParent: "fork", rootThreadId: "t1" } }), fork("t1", "t2", "r1"),
  ], commands: [c("delete"), c("delete", { threadId: "t2" })] },
  { name: "an unused thread goes", seed: [thread()], commands: [c("delete", { onlyIfUnused: true })] },

  { name: "titles", live: ["s1"], seed: idle(), commands: [c("metadata.update", { title: "One" }), c("metadata.update", { title: "One" }), c("metadata.update", { regenerateTitle: true }), c("title.regeneration.complete", { requestId: "other", title: "No" }), c("title.regeneration.complete", { requestId: `c-${n - 1}`, title: "Two", outcome: { status: "renamed" } }), c("metadata.update", { regenerateTitle: true }), c("metadata.update", { regenerateTitle: false }), c("metadata.update", { regenerateTitle: true, title: "Three" })] },
  { name: "another worktree closes the session", live: ["s1"], seed: idle(), commands: [c("metadata.update", { worktreePath: "/w", branch: "b" }), c("metadata.update", { worktreePath: "/x", expectedWorktreePath: null }), c("metadata.update", { branch: "q", expectedBranch: "z" }), c("metadata.update", { worktreePath: "/x", expectedEmpty: true }), c("metadata.update", { worktreePath: "/x", branch: "q", expectedBranch: "b" })] },
  { name: "another worktree while the session works", live: ["s1"], busy: ["s1"], seed: idle(), commands: [c("metadata.update", { worktreePath: "/x" })] },
  { name: "another worktree during a turn", live: ["s1"], seed: busy(), commands: [c("metadata.update", { worktreePath: "/x" }), c("metadata.update", { worktreePath: "/x", expectedWorktreePath: "/w", continuation: { messageId: "m-next", text: "Continue there" } })] },
  { name: "waiting for a usage limit", seed: limited(), commands: [c("metadata.update", { limitRecovery: recovery({ runId: "r9", autoResume: true }) }), c("metadata.update", { limitRecovery: recovery({ resetAt: AT, snooze: true }) }), c("metadata.update", { limitRecovery: recovery({ autoResume: true }) }), c("metadata.update", { limitRecovery: recovery({ snooze: true }) }), c("metadata.update", { limitRecovery: recovery({ snooze: false }) }), c("metadata.update", { limitRecovery: recovery({ snooze: true }) }), c("metadata.update", { limitRecovery: null }), c("settle"), c("metadata.update", { limitRecovery: recovery({ autoResume: true }) })] },

  { name: "models and providers", live: ["s1", "s2"], seed: [...idle(), session("s2", "codex", { updatedAt: at(3) })], commands: [
    c("model-selection.set", { modelSelection: model("codex", "large") }), c("model-selection.set", { modelSelection: model("codex", "reject") }), c("model-selection.set", { modelSelection: model("none") }), c("model-selection.set", { modelSelection: model("codex", "restart") }), c("model-selection.set", { modelSelection: model("codex2") }), { ...c("x", { modelSelection: model("claude", "opus") }), type: "provider.switch" },
  ] },
  { name: "a model during a turn", live: ["s1"], applies: ["s1"], seed: busy(), commands: [c("model-selection.set", { modelSelection: model("codex", "large") }), c("model-selection.set", { modelSelection: model("codex", "restart") }), c("model-selection.set", { modelSelection: model("claude") })] },
  { name: "a model during a turn its session cannot take", live: ["s1"], seed: busy(), commands: [c("model-selection.set", { modelSelection: model("codex", "large") })] },
  { name: "a provider change while work runs in the background", live: ["s1"], busy: ["s1"], seed: idle(), commands: [c("model-selection.set", { modelSelection: model("claude") })] },
  { name: "runtime modes and tools", live: ["s1", "s2"], seed: [...idle(), fixedSession("s2")], commands: [c("runtime-mode.set", { runtimeMode: "approval-required" }), c("tool-overrides.set", { toolOverrides: { skills: {} } }), c("tool-overrides.set", { toolOverrides: { mcpServers: { a: true, b: false } } }), c("tool-overrides.set", { toolOverrides: { mcpServers: { b: false, a: true } } })] },
  { name: "tools wait for the turn", live: ["s1"], seed: busy(), commands: [c("tool-overrides.set", { toolOverrides: { mcpServers: { a: true } } })] },
  { name: "detaching one session", seed: idle(), commands: [{ ...c("x", { providerSessionId: "s1", reason: "Because" }), type: "provider-session.detach" }, { ...c("x", { providerSessionId: "s1" }), type: "provider-session.detach" }] },

  { name: "pull request links", seed: [thread({ branchPullRequest: legacy(1) })], commands: [
    c("pull-request.link", github(2, { url: url(2), source: "manual" })), c("pull-request.link", github(2, { url: url(2), source: "agent" })), c("pull-request.unlink", github(1)), c("pull-request.unlink", github(9)), c("pull-request.link", github(1, { url: url(1), source: "stack" })), c("pull-request.link", github(1, { url: url(1), source: "manual", repositoryWebUrl: "https://github.com/pingdotgg/t3code" })),
    c("pull-request-link.sync", github(2, { url: url(2), snapshot: snapshot(), stack: stack([2, 3]) })), c("pull-request.unlink", github(2)), c("pull-request-link.sync", github(9, { snapshot: snapshot(), stack: null })), c("pull-request.link", { host: "git.cafe", repository: "a/b", number: 7, url: "https://git.cafe/a/b/pull/7", source: "created" }),
  ] },
  { name: "a pull request opened elsewhere keeps the branch's", seed: [thread({ branchPullRequest: legacy(1) }), thread({ id: "t2", branchPullRequest: legacy(1) })], commands: [c("pull-request.link", { host: "github.com", repository: "other/repo", number: 5, url: "https://github.com/other/repo/pull/5", source: "created" }), c("pull-request.link", { threadId: "t2", ...github(5, { url: url(5), source: "created" }) })] },
  { name: "clients that know one linked pull request", seed: [thread({ linkedPullRequest: legacy(3) }), thread({ id: "t2", pullRequests: [link(7, { watch: watch(), repositoryWebUrl: "https://github.com/pingdotgg/t3code" })] })], commands: [
    c("metadata.update", { linkedPullRequest: legacy(4) }), c("pull-request.unlink", github(4)), c("metadata.update", { linkedPullRequest: null }), c("metadata.update", { threadId: "t2", linkedPullRequest: legacy(7) }),
  ] },
  { name: "issue links", seed: [thread()], commands: [
    c("issue.link", issue({ projectId: "p", url: "https://github.com/pingdotgg/t3code/issues/42", displayKey: "T3-42", title: "Bug", source: "manual" })), c("issue.link", issue({ host: "github.com", scope: "pingdotgg/t3code", projectId: "p", url: "https://github.com/pingdotgg/t3code/issues/42", displayKey: "T3-42", title: "Other", source: "agent" })), c("issue.unlink", issue({ key: "7" })), c("issue.unlink", issue()),
  ] },
  { name: "discovered pull requests", projects: [{ id: "p", root: "/repo" }], seed: [thread({ branch: "b" })], commands: [
    c("pull-request.sync", { projectId: "p", snapshotSequence: 1, expected: { workspaceRoot: "/moved", branch: "b", worktreePath: "/w", linkedPullRequest: null, branchPullRequest: null }, branchPullRequest: legacy(1) }),
    c("pull-request.sync", { projectId: "p", snapshotSequence: 1, expected: { workspaceRoot: "/repo", branch: "b", worktreePath: "/w", linkedPullRequest: null, branchPullRequest: null }, branchPullRequest: legacy(1) }),
    c("pull-request.sync", { projectId: "p", snapshotSequence: 1, expected: { workspaceRoot: "/repo", branch: "b", worktreePath: "/w", linkedPullRequest: null, branchPullRequest: legacy(1) }, branchPullRequest: legacy(1), linkedPullRequest: legacy(2) }),
    c("pull-request.sync", { projectId: "p", snapshotSequence: 99, expected: { workspaceRoot: "/repo", branch: "b", worktreePath: "/w", linkedPullRequest: null, branchPullRequest: legacy(1) }, branchPullRequest: null, linkedPullRequest: legacy(2) }),
  ] },

  { name: "watching", seed: [thread()], commands: [
    c("pull-request.watch", github(7, { watching: true })), c("pull-request.watch", github(7, { watching: true, until: "merged", link: { url: url(7), source: "agent" } })), c("pull-request.watch", github(7, { watching: true })), c("pull-request.watch", github(7, { watching: true, until: "checks" })), c("pull-request.watch", github(7, { watching: false })),
    c("pull-request.watch", github(7, { watching: true, expectedEndedWatch: null })), c("pull-request.watch", github(7, { watching: true, checksPending: false })), c("pull-request.watch", github(7, { watching: false })), c("pull-request.watch", github(7, { watching: false })),
  ] },
  { name: "watching again keeps what was told", seed: [thread({ pullRequests: [link(7, { source: "stack-dismissed", repositoryWebUrl: "https://github.com/pingdotgg/t3code", endedWatch: watch({ headSha: "abc", failedChecks: ["lint"], conflicting: true, rebaseRequired: true, owedChecks: ["e2e"], awaitingApproval: ["bot"], approvalAnnounced: true, checksPending: true, checksAwaitedSince: AT, wakes: 5, awaitingBaseline: "checks" }) }), link(8, { snapshot: snapshot({ checksState: "pending" }) })] })], commands: [
    c("pull-request.watch", github(7, { watching: true, link: { url: url(7), source: "manual" } })), c("pull-request.watch", github(8, { watching: true })),
  ] },
  { name: "threads that may not watch", seed: [thread({ settledOverride: "settled", settledAt: AT, pullRequests: [link(7)] }), child("sub", { relationshipToParent: "subagent" }), child("native", { relationshipToParent: "subagent" }, { creationSource: "provider" }), thread({ id: "t4" }), ...run(1, { status: "interrupted" }, { thread: "t4" }), item("stop", "run_interrupt_request", 1_900_000, { threadId: "t4", runId: "t4-r1", nodeId: "n-t4-r1", message: "Stopped by user" })], commands: [
    c("pull-request.watch", github(7, { watching: true })), c("pull-request.watch", github(7, { watching: false })), ...["sub", "native", "t4"].map((threadId) => c("pull-request.watch", { threadId, ...github(7, { watching: true, link: { url: url(7), source: "agent" } }) })),
  ] },
  { name: "reads of a watched pull request", seed: [thread({ pullRequests: [link(7, { watch: watch({ until: "merged", checksPending: true }) }), link(8, { watch: watch() })] })], commands: [
    own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ headSha: "abc", checksPending: false }) }), own("pull-request-watch.checks-reopen"), own("pull-request-watch.checks-reopen"), own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ headSha: "def", checksPending: false }), checksPendingBefore: false }),
    own("pull-request-watch.sync", { ...github(7), startedAt: LATER, watch: null }), own("pull-request-watch.sync", { ...github(8), startedAt: AT, watch: null, endedWatch: watch({ wakes: 9 }) }), own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: null }),
  ] },
  { name: "a read that wakes the agent", seed: [...idle({ pullRequests: [link(7, { watch: watch() }), link(8, { watch: watch() })] })], commands: [
    own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ headSha: "abc", wakes: 1 }), others: [{ ...github(8), startedAt: AT, watch: null, includesRemarks: true }], wake: news("a", { includesRemarks: true, sections: [{ text: "x", outcome: "updated", summary: "7" }, { text: "y", outcome: "completed", summary: "8" }] }) }),
    own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ headSha: "def", wakes: 2 }), wake: news("b") }),
  ] },
  { name: "news of a merged or settled watch", seed: [thread({ pullRequests: [link(7, { watch: watch(), snapshot: snapshot({ state: "merged" }) }), link(8, { watch: watch() })] }), thread({ id: "t2", settledOverride: "settled", settledAt: AT, pullRequests: [link(7, { watch: watch() })] })], commands: [
    own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ wakes: 1 }), others: [{ ...github(8), startedAt: AT, watch: watch({ wakes: 1 }) }], wake: news("a") }), own("pull-request-watch.sync", { ...github(7), startedAt: AT, watch: watch({ wakes: 1 }), wake: news("b") }), own("pull-request-watch.sync", { threadId: "t2", ...github(7), startedAt: AT, watch: watch(), wake: news("c") }),
  ] },

  { name: "moving to another folder", live: ["s1"], projects: [{ id: "p", root: "/usr" }, { id: "q", root: "/tmp" }, { id: "gone", root: "/no/such" }, { id: "old", root: "/tmp/old", deletedAt: AT }, { id: "put away", root: "/etc", archivedAt: AT }], seed: idle({ branch: "b", branchPullRequest: legacy(1) }), commands: [
    own("workspace.move", { projectId: "q", worktreePath: null, expectedProjectId: "p", expectedWorktreePath: null }), ...["gone", "old", "put away", "none"].map((projectId) => own("workspace.move", { projectId, worktreePath: null, expectedProjectId: "p", expectedWorktreePath: "/w" })),
    own("workspace.move", { projectId: "q", worktreePath: null, expectedProjectId: "p", expectedWorktreePath: "/w" }), own("workspace.move", { projectId: "q", worktreePath: null, expectedProjectId: "q", expectedWorktreePath: null }),
  ] },
  { name: "moves that must wait", projects: [{ id: "p", root: "/usr" }], seed: [...busy(), thread({ id: "t2", archivedAt: AT }), thread({ id: "t3", handoff: handoff("pending") }), thread({ id: "t4", handoff: handoff("departed", { threadId: "x" }) }), child("sub", { relationshipToParent: "subagent" })], commands: ["t1", "t2", "t3", "t4", "sub"].map((threadId) => own("workspace.move", { threadId, projectId: "p", worktreePath: null, expectedProjectId: "p", expectedWorktreePath: "/w" })) },
  { name: "adopting a folder", projects: [{ id: "p", root: "/usr" }, { id: "q", root: "/w" }, { id: "r", root: "/usr" }], seed: [thread(), thread({ id: "t2", worktreePath: null })], commands: [own("project.adopt-folder", { projectId: "none" }), own("project.adopt-folder", { projectId: "p" }), own("project.adopt-folder", { projectId: "q" }), own("project.adopt-folder", { threadId: "t2", projectId: "r" })] },
  { name: "a move to another machine", seed: [...busy(), item("ho", "handoff_request", 1_000_050, { status: "waiting", completedAt: null, handoffStatus: "pending" }), thread({ id: "t2" }), thread({ id: "t3", linkOrigin: { sessionId: "s", label: "Laptop" } })], commands: [
    own("handoff.update", { expected: "pending", handoff: null }), own("handoff.update", { expected: null, handoff: null, acceptRequestId: "ho" }), own("handoff.update", { expected: null, handoff: handoff("pending"), acceptRequestId: "none" }), own("handoff.update", { expected: null, handoff: handoff("pending"), acceptRequestId: "ho" }), own("handoff.update", { expected: "departing", handoff: null }), own("handoff.update", { expected: "pending", handoff: handoff("departing") }), own("handoff.update", { expected: "pending", handoff: null }),
    own("handoff.update", { threadId: "t2", expected: null, handoff: handoff("departing") }), own("handoff.update", { threadId: "t2", expected: "departing", handoff: handoff("departed", { threadId: "x" }) }), own("link-origin.adopt", { threadId: "t3" }), own("link-origin.adopt", { threadId: "t3" }), own("link-origin.adopt", { threadId: "t2" }),
  ] },
  { name: "guests", seed: [thread({ settledOverride: "settled", settledAt: AT })], commands: [
    own("guest-share.close"), own("guest-share.redeem", { shareId: "g", guestName: "Sam" }), own("guest-share.open", { shareId: "g", host: "h", expiresAt: LATER }), own("guest-message.submit", { shareId: "g", guestMessageId: "x", text: "Early" }), own("guest-share.redeem", { shareId: "g", guestName: "Sam" }), own("guest-share.redeem", { shareId: "g", guestName: "Eve" }),
    own("guest-message.submit", { shareId: "g", guestMessageId: "x", text: "Why?", attachments: [file("f1")] }), own("guest-message.submit", { shareId: "g", guestMessageId: "y", text: "How?" }), own("guest-message.dismiss", { guestMessageId: "x" }), own("guest-message.dismiss", { guestMessageId: "x" }), own("guest-share.close"),
  ] },
];
