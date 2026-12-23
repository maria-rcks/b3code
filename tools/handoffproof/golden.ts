// Records what the TypeScript server's handoff delivery and budget answer, for the Blood tests.
// In the VM: cp golden.ts ~/t3code/apps/server/src/zz_handoff.ts
//            cd ~/t3code/apps/server && node src/zz_handoff.ts > delivery.json
import { OrchestrationV2ContextHandoff, OrchestrationV2ProviderThread } from "@t3tools/contracts";
import { handoffBudget } from "@t3tools/provider-core/server/handoffBudget";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  deliverContextHandoffs,
  isSlashCommandMessage,
  withInlineContext,
} from "./orchestration-v2/ContextHandoffDelivery.ts";

const AT = "2026-01-02T03:04:05.678Z";
const TEXTS = [
  "fix the login page",
  "run /plan now and /compact",
  "/usr/bin/env is a path, /x:y is not",
  "quoted \"text\" \\ with\ttabs\nand lines 界🧪",
  "a".repeat(700),
  " /leading command",
  "nbsp\u00a0/after and\u2028/line",
];
const KINDS = ["user_message", "assistant_message", "command_execution", "error"];

const message = (i: number, size: number) => ({
  role: KINDS[i % 4] === "user_message" ? "user" : "assistant",
  text: `${TEXTS[i % TEXTS.length]} ${"word ".repeat((i * size) % 41)}`,
  threadId: "thread:src",
  runId: i % 5 === 0 ? null : `run:${i % 3}`,
  itemId: `item:${i}`,
  providerThreadId: i % 3 === 0 ? null : "pt:src",
  status: "completed",
  kind: KINDS[i % 4],
  ...(i % 6 === 1 ? { runStatus: "failed" } : {}),
});

type Shape = { from: number; count: number; size: number; history: boolean; strategy: string; delivery?: object; omitted?: string[] };

const handoff = (n: number, s: Shape) => ({
  id: `handoff:${n}`,
  transferId: null,
  threadId: "thread:dst",
  targetRunId: "run:9",
  fromProviderThreadIds: ["pt:src"],
  toProviderThreadId: "pt:dst",
  coveredRunOrdinals: { from: 1, to: 2 + n },
  strategy: s.strategy,
  status: "ready",
  summaryMessageId: null,
  summaryText: `summary ${n} with /model inside`,
  ...(s.history
    ? {
        history: {
          messages: Array.from({ length: s.count }, (_, i) => message(s.from + i, s.size)),
          coverage: `coverage of handoff ${n} "quoted"`,
          omittedItems: s.omitted?.length ?? 0,
          ...(s.omitted ? { omittedItemIds: s.omitted } : {}),
        },
      }
    : {}),
  ...(s.delivery ? { delivery: s.delivery } : {}),
  createdByProviderInstanceId: null,
  createdAt: AT,
  updatedAt: AT,
});

const providerThread = (native: string | null) => ({
  id: "pt:dst",
  driver: "codex",
  providerInstanceId: "codex",
  providerSessionId: null,
  appThreadId: "thread:dst",
  ownerNodeId: null,
  nativeThreadRef: native === null ? null : { driver: "codex", nativeId: native, strength: "strong" },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  createdAt: AT,
  updatedAt: AT,
});

const full: Shape = { from: 0, count: 6, size: 3, history: true, strategy: "full_thread_summary" };
const fork: Shape = { from: 4, count: 9, size: 7, history: true, strategy: "fork_delta_summary", omitted: ["item:old-1", "item:old-2"] };
const old: Shape = { from: 0, count: 0, size: 1, history: false, strategy: "manual_context" };
const delivered = (status: string) => ({ nativeThreadId: "native-1", status, itemIds: ["item:0"] });

const cases = [
  { name: "one handoff goes inline", handoffs: [full], budget: 64_000 },
  { name: "two handoffs share messages", handoffs: [full, fork], budget: 64_000 },
  { name: "a tight budget keeps the newest", handoffs: [full, fork], budget: 2_600 },
  { name: "coverage too long for the budget", handoffs: [full, fork, old, full, fork, full, fork, old, full, fork], budget: 1_900 },
  { name: "no history, only a summary", handoffs: [old], budget: 64_000 },
  { name: "summary too large is left out", handoffs: [old, full], budget: 900 },
  { name: "nothing fits", handoffs: [full], budget: 200 },
  { name: "nothing fits and it may wait", handoffs: [full], budget: 200, deferInline: true, inject: true },
  { name: "a slash command cannot defer without injection", handoffs: [full], budget: 64_000, deferInline: true },
  { name: "native injection takes it", handoffs: [full, fork], budget: 64_000, inject: true },
  { name: "native injection is unsupported", handoffs: [full], budget: 64_000, inject: false },
  { name: "unsupported injection and deferred", handoffs: [full], budget: 64_000, inject: false, deferInline: true },
  { name: "already delivered items are skipped", handoffs: [full], budget: 64_000, seen: ["item:1", "item:2"] },
  { name: "a settled delivery is not repeated", handoffs: [{ ...full, delivery: delivered("inline") }, fork], budget: 64_000 },
  { name: "an uncertain injection stops the turn", handoffs: [{ ...full, delivery: delivered("pending") }], budget: 64_000, inject: true },
  { name: "without a native thread", handoffs: [full], budget: 64_000, native: null },
];

const decodeHandoff = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ContextHandoff));
const encodeHandoff = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ContextHandoff));
const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ProviderThread));

const out = [];
for (const c of cases) {
  const handoffs = c.handoffs.map((shape, n) => handoff(n, shape as Shape));
  const thread = providerThread(c.native === undefined ? "native-1" : c.native);
  const persisted: unknown[] = [];
  let injected: unknown = null;
  const persist = (h: any) => Effect.sync(() => void persisted.push(encodeHandoff(h)));
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const delivery = yield* deliverContextHandoffs({
        handoffs: handoffs.map((h) => decodeHandoff(h)),
        providerThread: decodeThread(thread),
        budget: c.budget,
        deferInline: c.deferInline ?? false,
        alreadyDeliveredItemIds: new Set(c.seen ?? []),
        ...(c.inject === undefined
          ? {}
          : {
              inject: (history: any) =>
                Effect.sync(() => {
                  injected = history.context + "|" + history.messages.map((m: any) => m.text).join("|");
                  return c.inject!;
                }),
            }),
        persist,
      });
      const first = persisted.splice(0);
      yield* delivery.delivered;
      const delivered = persisted.splice(0);
      yield* delivery.unsent;
      const unsent = persisted.splice(0);
      return { context: delivery.context, inline: delivery.inlineHandoffs.length, first, delivered, unsent };
    }).pipe(Effect.catch((error: any) => Effect.succeed({ error: String(error.message), first: persisted.splice(0) }))),
  );
  out.push({
    name: c.name,
    handoffs,
    providerThread: thread,
    budget: c.budget,
    deferInline: c.deferInline ?? false,
    canInject: c.inject !== undefined,
    takes: c.inject ?? false,
    seen: c.seen ?? [],
    injected,
    ...result,
  });
}

const slash = [...TEXTS, "/plan", "  /a:b\u00a0x", "/", "a /plan", "/a/b", "/é"].map((text) => ({
  text,
  is: isSlashCommandMessage({ role: "user", text }),
}));

const budgets = [];
for (const tokenCap of [1_024, 16_000, 64_000])
  for (const userText of ["", "hello \"there\"\n界".repeat(8)])
    for (const usage of [null, { usedTokens: 1_000 }, { usedTokens: 90_000, maxTokens: 100_000, autoCompactThreshold: 96_000 }, { usedTokens: 10, maxTokens: 20_001 }])
      for (const window of [undefined, 32_001, 200_000])
        for (const attachments of [[], [{ type: "image" }, { type: "file" }]]) {
          const input = { tokenCap, userText, attachments, providerThread: { contextUsage: usage ?? undefined }, nativeContextEstimate: 4_000, modelContextWindow: window };
          budgets.push({ tokenCap, userText, images: attachments.length, usage, window: window ?? null, bytes: handoffBudget(input as any) });
        }

process.stdout.write(JSON.stringify({ cases: out, slash, budgets, inline: withInlineContext("context", "text") }) + "\n");
