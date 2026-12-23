// What a paired web or mobile client does, as far as the measurements need it.
import { randomUUID } from "node:crypto";

import { now } from "./clock.ts";
import { exchange, Rpc } from "./rpc.ts";
import { RunFailed } from "./explain.ts";
import { PROVIDERS } from "./providers.ts";
import { CLAUDE_MODEL, type Server } from "./server.ts";

export const TERMINAL_RUN = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
/** PROVIDER=codex runs a script against Codex and the fake Responses API (`codexEnv`). */
export const CODEX = process.env.PROVIDER === "codex";
/** PROVIDER=opencode|pi|replay: `lib/providers.ts`. */
export const provider = PROVIDERS[process.env.PROVIDER ?? ""];
export const modelSelection = provider ? provider.modelSelection : CODEX ? { instanceId: "codex", model: "gpt-5.4" } : { instanceId: "claudeAgent", model: CLAUDE_MODEL };

export const createProject = async (rpc: Rpc, workspaceRoot: string, projectId: string = randomUUID()) => {
  await rpc.call("projects.mutate", {
    type: "project.create",
    commandId: randomUUID(),
    projectId,
    title: "bench",
    workspaceRoot,
    defaultModelSelection: modelSelection,
  });
  return projectId;
};

export const launchThread = async (
  rpc: Rpc,
  projectId: string,
  text: string,
  workspaceStrategy: object = { type: "root" },
) => {
  const threadId = randomUUID();
  const messageId = randomUUID();
  const sentAt = now();
  await rpc.call("orchestration.launchThread", {
    commandId: randomUUID(),
    creationSource: "web",
    threadId,
    projectId,
    title: "bench",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy,
    initialMessage: { messageId, text, attachments: [] },
  });
  return { threadId, messageId, sentAt };
};

export const dispatch = (rpc: Rpc, threadId: string, messageId: string, text: string) =>
  rpc.call("orchestration.dispatchCommand", {
    type: "message.dispatch",
    commandId: randomUUID(),
    threadId,
    messageId,
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  });

const events = (item: any): any[] =>
  item?.kind === "event" ? [item.event] : item?.kind === "events" ? item.events : [];

/** A thread subscription that reports when runs end and how far a slow reply has arrived. */
export const watchThread = async (rpc: Rpc, threadId: string) => {
  const runs = new Map<string, { status: string; at: number }>();
  const runWaiters = new Map<string, () => void>();
  /** word index -> when it first arrived. */
  const words = new Map<number, number>();
  const wordWaiters: Array<{ index: number; done: () => void }> = [];
  const note = (run: any, at: number) => {
    if (!run?.userMessageId || !TERMINAL_RUN.has(run.status) || runs.has(run.userMessageId)) return;
    runs.set(run.userMessageId, { status: run.status, at });
    runWaiters.get(run.userMessageId)?.();
  };
  const request = await rpc.subscribe(
    "orchestration.subscribeThread",
    { threadId, requestCompletionMarker: true },
    (item) => item.kind === "synchronized",
    (item, frame, at) => {
      for (const match of frame.matchAll(/para(\d+)/g)) {
        const index = Number(match[1]);
        if (!words.has(index)) words.set(index, at);
      }
      for (const waiter of wordWaiters) if (words.has(waiter.index)) waiter.done();
      for (const event of events(item)) if (event?.type === "run.updated") note(event.payload, at);
      if (item.kind === "snapshot")
        for (const run of item.snapshot?.projection?.runs ?? item.projection?.runs ?? []) note(run, at);
    },
  );
  const within = <A>(promise: Promise<A>, ms: number, what: string) => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} (thread ${threadId})`)), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  return {
    words,
    interrupt: request.interrupt,
    async runDone(messageId: string, ms = 120_000) {
      if (!runs.has(messageId))
        await within(
          new Promise<void>((resolve) => runWaiters.set(messageId, resolve)),
          ms,
          "the run never ended",
        );
      const run = runs.get(messageId)!;
      if (run.status !== "completed") throw new RunFailed(run.status, threadId);
      return run.at;
    },
    async wordAt(index: number, ms = 60_000) {
      if (!words.has(index))
        await within(
          new Promise<void>((done) => wordWaiters.push({ index, done })),
          ms,
          `word${index} never arrived`,
        );
      return words.get(index)!;
    },
  };
};

/** Presence as the web client reports it, so work held for an active client runs. */
export const reportActivity = (rpc: Rpc, cwd: string, clientId = randomUUID()) =>
  rpc.call("server.reportClientActivity", {
    clientId,
    clientKind: "web",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    appState: "active",
    scopes: [{ type: "provider-status" }, { type: "vcs-status", cwd }],
    ttlMs: 600_000,
    observedAt: new Date().toISOString(),
  });

export const session = async (server: Server) => {
  const token = await exchange(server.origin, server.credential);
  const rpc = await Rpc.connect(server.origin, token);
  return { token, rpc };
};

/** The subscriptions a client opens: shell, VCS status of the project, and the given threads. */
export const attachClient = async (
  server: Server,
  token: string,
  threadIds: readonly string[],
  url?: string,
) => {
  const rpc = await Rpc.connect(server.origin, token, url);
  await reportActivity(rpc, server.project);
  const synced = (item: any) => item.kind === "synchronized";
  await Promise.all([
    rpc.subscribe(
      "orchestration.subscribeShell",
      { requestCompletionMarker: true, omitIdleSubagents: true, omitOlderSettled: true },
      synced,
    ),
    rpc.subscribe("subscribeVcsStatus", { cwd: server.project }, () => true),
    ...threadIds.map((threadId) =>
      rpc.subscribe("orchestration.subscribeThread", { threadId, requestCompletionMarker: true }, synced),
    ),
  ]);
  return rpc;
};
