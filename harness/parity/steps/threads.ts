// Orchestration: real turns on Claude (fake API) and the Replay (dev) agent, then every thread command.
import { dispatch, launchThread, watchThread } from "../../lib/client.ts";
import { sleep } from "../../lib/clock.ts";
import type { Side } from "../core.ts";
import type { Group } from "./index.ts";

const volatileThread = {
  ignore: ["updatedAt", "createdAt", "elapsedMs", "durationMs", "usage", "tokenUsage", "nativeId", "providerThreadId", "sequence", "snapshotSequence", "cursor", "resumeCursor", "costUsd", "totalCostUsd"],
};
const shaped = { shape: true };
// Every server looks for new repositories inside a project at most every 30 s, so when a list shows one is chance.
const listed = { shape: true, ignore: ["trackedFolders"] };
const run = (t: Side, type: string, fields: object, label = type) =>
  t.call("orchestration.dispatchCommand", { type, commandId: `cmd-${label.replaceAll(" ", "-")}`, ...fields }, { as: "orchestration.dispatchCommand", label, ignore: ["sequence"] });

export const threadGroups: Group[] = [
  {
    name: "threads",
    async run(t) {
      const thread = await t.thread();
      const threadId = thread.id;
      await t.call("orchestration.getThreadProjection", { threadId }, shaped);
      await t.call("orchestration.getThreadProjection", { threadId: "nope" }, { label: "missing" });
      // Repositories resolve in the background; subscribe once the list has stood still.
      for (let was = "", since = Date.now(), from = since; Date.now() - since < 700 && Date.now() - from < 8_000; await sleep(100)) {
        const now = JSON.stringify(await (await t.rpc()).call("orchestration.getArchivedShellSnapshot", {}).then((x: any) => x.projects, () => ""));
        if (now !== was) [was, since] = [now, Date.now()];
      }
      await t.stream("orchestration.subscribeShell", { requestCompletionMarker: true }, { ...listed, until: (i) => i.kind === "synchronized" });
      await t.stream("orchestration.subscribeThread", { threadId, requestCompletionMarker: true }, { shape: true, until: (i) => i.kind === "synchronized" });
      await t.stream("orchestration.subscribeThread", { threadId: "nope" }, { label: "missing" });
      await t.call("orchestration.getTurnDiff", { threadId, fromTurnCount: 0, toTurnCount: 1 });
      await t.call("orchestration.getFullThreadDiff", { threadId, toTurnCount: 1 });
      await t.call("orchestration.getThreadTitles", { threadIds: [threadId, "nope"] }, shaped);
      await t.call("orchestration.getThreadLinkMetadata", { threadIds: [threadId] }, shaped);
      await t.call("orchestration.getThreadFamily", { threadId }, shaped);
      await t.call("orchestration.getWorktreeThreadIds", { worktreePath: t.project });
      await t.call("orchestration.getArchivedShellSnapshot", {}, listed);
      await t.call("orchestration.getOlderSettledThreads", { before: { settledAt: "2030-01-01T00:00:00.000Z" }, limit: 10 }, shaped);
      await t.call("orchestration.searchThreads", { query: "Edit a file" }, shaped);
      await t.call("orchestration.searchThread", { threadId, query: "Edit" }, shaped);
      await t.stream("orchestration.searchThreadStream", { threadId, query: "Edit" }, shaped);
      const projection: any = await (await t.rpc()).call("orchestration.getThreadProjection", { threadId }).catch(() => undefined);
      const items: any[] = projection?.turnItems ?? projection?.projection?.turnItems ?? [];
      const itemId = items.find((i) => i.type !== "user_message")?.id ?? "nope";
      await t.call("orchestration.getTurnItem", { threadId, itemId }, shaped);
      await t.call("orchestration.getWorkflowScript", { threadId, scriptPath: "nope" });
      await t.call("orchestration.getNativeChildWork", { threadId }, shaped);
      await t.call("orchestration.stopWorkflow", { threadId, subagentId: "nope" });
      await t.stream("orchestration.subscribeCommandOutput", { threadId, itemId }, shaped);
      await t.stream("orchestration.subscribePromptSuggestion", { threadId }, {});
      await t.stream("subscribeWorktreeSetup", { threadId }, {});
      await t.call("worktreeSetup.cancel", { threadId });

      await run(t, "thread.metadata.update", { threadId, title: "Renamed" });
      await run(t, "thread.pin", { threadId });
      await run(t, "thread.pin.reorder", { threadId, orderKey: "a1" });
      await run(t, "thread.unpin", { threadId });
      await run(t, "thread.active.reorder", { threadId, orderKey: "a1" });
      await run(t, "thread.tag.set", { threadId, tag: "harness", tagged: true });
      await run(t, "thread.settle", { threadId });
      await run(t, "thread.unsettle", { threadId, reason: "user" });
      await run(t, "thread.auto-settle.set", { threadId, enabled: false });
      await run(t, "thread.snooze", { threadId, snoozedUntil: "2030-01-01T00:00:00.000Z" });
      await run(t, "thread.unsnooze", { threadId, reason: "user" });
      await run(t, "thread.visit", { threadId, visitedAt: "2026-01-01T00:00:00.000Z" });
      await run(t, "thread.mark-unread", { threadId });
      await run(t, "thread.runtime-mode.set", { threadId, runtimeMode: "approval-required" });
      await run(t, "thread.interaction-mode.set", { threadId, interactionMode: "plan" });
      await run(t, "thread.interaction-mode.set", { threadId, interactionMode: "default" }, "back to default");
      await run(t, "thread.model-selection.set", { threadId, modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" } });
      await run(t, "thread.tool-overrides.set", { threadId, toolOverrides: {} });
      await run(t, "thread.archive", { threadId });
      await run(t, "thread.unarchive", { threadId });
      await run(t, "thread.stop", { threadId });
      await run(t, "run.interrupt", { threadId, runId: "nope" });
      await run(t, "queue.resume", { threadId });
      await run(t, "queued-run.cancel", { threadId, runId: "nope" });
      await run(t, "runtime-request.respond", { threadId, requestId: "nope", decision: "accept" });
      await run(t, "thread.fork", { createdBy: "user", creationSource: "web", sourceThreadId: threadId, targetThreadId: "forked-thread", sourcePoint: { type: "latest_stable" } });
      await run(t, "thread.create", { createdBy: "user", creationSource: "web", threadId: "empty-thread", projectId: thread.projectId, title: "Empty", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
      await run(t, "thread.delete", { threadId: "empty-thread" });
      await run(t, "thread.delete", { threadId: "nope" }, "delete missing");
      await t.call("orchestration.forceStopThread", { threadId });
      await t.call("threadHandoff.options", { threadId }, shaped);
      await t.call("threadHandoff.start", { threadId, environmentId: "nope" });
      await t.call("threadHandoff.cancel", { threadId });
      await t.call("threadHandoff.adopt", { threadId });
      await t.call("guestShare.create", { threadId }, { ...shaped, label: "a thread" });
      await t.call("secrets.answerRequest", { threadId, turnItemId: "nope", answer: { type: "decline" } });
    },
  },
  {
    name: "launch",
    async run(t) {
      const projectId = await t.projectId();
      const input = {
        commandId: "launch-1",
        threadId: "launched-thread",
        projectId,
        title: "Launched",
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "worktree", baseRef: "main", branch: "harness/launch" },
        initialMessage: { messageId: "launch-message", text: "Say hello. bench-run-2", attachments: [] },
      };
      await t.call("orchestration.launchThread", input, shaped);
      const rpc = await t.rpc();
      let finished = false;
      try {
        const watch = await watchThread(rpc, input.threadId);
        await watch.runDone("launch-message", 45_000);
        finished = true;
        await dispatch(rpc, input.threadId, "follow-up", "Short reply. bench-run-3");
        await watch.runDone("follow-up", 45_000);
        watch.interrupt();
      } catch (error) {
        console.error(`launch: ${(error as Error).message.slice(0, 300)}`);
        finished = false;
      }
      t.check("orchestration.launchThread", "worktree turn and follow-up completed", finished);
      await t.call("orchestration.launchThread", { ...input, commandId: "launch-2", threadId: "x", projectId: "nope" }, { label: "unknown project" });
    },
  },
  {
    name: "replay",
    async run(t) {
      const rpc = await t.rpc();
      const projectId = await t.projectId();
      // The dev agent's first scenario streams a canned turn with no model at all.
      let done = false;
      let kinds: string[] = [];
      try {
        const threadId = "replay-thread";
        await rpc.call("orchestration.launchThread", {
          commandId: "replay-1",
          threadId,
          projectId,
          title: "Replay",
          modelSelection: { instanceId: "devReplay", model: "todo-list" },
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { messageId: "replay-message", text: "go", attachments: [] },
        });
        const watch = await watchThread(rpc, threadId);
        await watch.runDone("replay-message", 45_000);
        watch.interrupt();
        done = true;
        await sleep(500);
        const projection: any = await rpc.call("orchestration.getThreadProjection", { threadId });
        kinds = (projection.turnItems ?? projection.projection?.turnItems ?? []).map((i: any) => i.type);
      } catch (error) {
        console.error(`replay: ${(error as Error).message.slice(0, 300)}`);
      }
      t.check("orchestration.launchThread", "Replay (dev) turn completed", done, { itemTypes: kinds });
    },
  },
  {
    name: "peerLinks",
    async run(t) {
      const environmentId = "nope";
      await t.call("peerLinks.list", {});
      await t.call("peerLinks.names", {});
      await t.call("peerLinks.link", { url: "http://127.0.0.1:1", pairingCode: "AAAAAAAAAAAA", access: "read-only" });
      await t.call("peerLinks.unlink", { environmentId });
      await t.call("peerLinks.answerRequest", { threadId: "nope", turnItemId: "nope", answer: { type: "decline" } });
      await t.stream("peerLinks.subscribeThread", { environmentId, threadId: "nope" }, {});
      await t.call("peerLinks.threadHistoryPage", { environmentId, threadId: "nope", cursor: "c" });
      await t.call("peerLinks.threadItem", { environmentId, threadId: "nope", itemId: "nope" });
      await t.call("peerLinks.pairClient", { environmentId });
      await t.call("peerLinks.pairLink", { environmentId, access: "read-only" });
    },
  },
];
