// Scrubs generated texts with scrubFeedback.ts and with `policy_oracle` and compares every result.
// Copied into a checkout's apps/server/src/feedback by diff-scrub.sh:  node zz-scrub.ts <oracle> <texts> [seed]
import * as NodeChildProcess from "node:child_process";
import { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { resolveFeedbackSubject } from "./FeedbackReport.ts";
import { buildFeedbackTrace } from "./FeedbackTrace.ts";
import { scrubFeedbackText } from "./scrubFeedback.ts";

const [oracle = "", count = "100000", seedText = "7"] = process.argv.slice(2);
let seed = Number(seedText);
const random = () => {
  // xorshift32, so a run repeats.
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4_294_967_296;
};
const int = (max: number) => Math.floor(random() * max);
const pick = <T>(values: ReadonlyArray<T>): T => values[int(values.length)]!;
const chars = (alphabet: string, length: number) => Array.from({ length }, () => pick([...alphabet])).join("");
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const many = (max: number, make: () => string, joiner = "") => Array.from({ length: int(max) + 1 }, make).join(joiner);

// Whole things each pattern is about, their near misses, and the characters around them.
const atoms: ReadonlyArray<() => string> = [
  () => pick(["sk-", "sk_live_", "pk_live_", "rk_live_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "ghx_", "github_pat_", "glpat-", "xoxb-", "xoxz-", "xapp-", "npm_", "hf_", "AIza", "AKIA", "ASIA", "SK-"]) + chars(`${ALNUM}_-`, int(14)),
  () => ["eyJ" + chars(ALNUM, int(6)), chars(`${ALNUM}-_`, int(6)), chars(ALNUM, int(6))].slice(0, int(3) + 1).join("."),
  () => `${pick(["https", "postgres", "git+ssh", "x", "h2.c-d", "ſſh", "\u212A", "9p", "é"])}${pick(["://", "://", ":/", ":"])}${chars(`${ALNUM}:%`, int(8))}${pick(["@", "@", "", "/"])}${chars(`${ALNUM}./:`, int(10))}`,
  () => `${chars(`${ALNUM}.!#$%&'*+=?^_\`{|}~-`, int(6))}@${many(3, () => chars(`${ALNUM}-`, int(4)), ".")}${pick([".com", ".c", ".co1", ".", "..io", ".dev.", ".a-b.io", ""])}`,
  () => pick(["/", "~/", "file://", "C:\\", "c:/", "\\\\", "\\\\host\\", "\\\\h/", "[redacted]/", "[redacted]\\", "[redacted]://", "[redacted]", "//", "~", "FILE://"]) + many(3, () => chars(`${ALNUM} ._-`, int(6)), pick(["/", "\\", "/"])),
  () => {
    const quote = pick(['"', "'", "`"]);
    return `${quote}${pick(["/a b/", "~/", "file://", "D:\\", "\\\\", "[redacted]/", "/compact", "x/"])}${chars(`${ALNUM} /.\n"'`, int(8))}${pick([quote, quote, "", pick(['"', "'", "`"])])}`;
  },
  () => chars(pick([`${ALNUM}`, "abcdefgh01", "0123456789abcdef", "aB3_-+=", "ab1", "abcdefghijk"]), 24 + int(20)),
  // Exactly 3.5 bits of entropy, the threshold: eight characters twice as common as the other eight.
  () => [..."abcdefgh1234".repeat(1)].flatMap((char, index) => Array<string>(index < 4 ? 4 : 2).fill(char)).sort(() => random() - 0.5).join(""),
  () => pick(["/mcp", "/compact", "3/10", "and/or", "a / b", "apps/server/src", "t3_thread_read", "t3-code", "https://github.com/org/repo", "HEAD~/x", "x:/y", "ab:\\c", "-/a/b", "./a/b", "../a/b/c", "(/a/b)", "/a/ b", "/a/\u00a0b", "=/usr/bin/x"]),
  () => pick(["alice", "Alice", "al", "acme-app", "acme", "Acme Payments", "git@github.com:acme/app.git", "/home/alice", "/srv/a b", "ünï", "a.b*c", "x$1", "日本", "😀ok"]),
  () => pick([" ", " ", " ", "\n", "\t", ", ", ".", ":", "-", "_", "/", "\\", "@", "\"", "'", "`", "(", ")", "[", "]", "|", ";", "=", "+", "\u00a0", "\u2028", "\ufeff", "\r\n", "\u0000", "é", "ſ", "\u212A", "😀", "e\u0301", "٣", "ab", "1"]),
];
const sensitiveValues = ["alice", "alice", "acme", "acme-app", "Acme Payments", "git@github.com:acme/app.git", "/home/alice", "/srv/a b", "ünï", "a.b*c", "x$1", "日本", "日本語", "al", "  alice  ", "alice\nx\n acme ", "a\nb", "", "😀ok", "proj", "[redacted]", "$&", "sk-", "e\u0301x", "main", "A".repeat(40)];

const cases = Array.from({ length: Number(count) }, (_, index) => {
  const long = index % 50 === 0;
  const text = many(long ? 400 : 12, () => pick(atoms)());
  return {
    kind: "scrub",
    text: index % 997 === 0 ? text.repeat(20) : text,
    sensitive: random() < 0.6 ? Array.from({ length: int(5) }, () => pick(sensitiveValues)) : [],
    max: pick([300, 300, 1_000, 5, 40]),
  };
});

// Threads for the trace: tool names as each provider writes them, every status, and enough items to
// pass both caps in some.
const T3_TOOLS = ["t3_thread_read", "t3_feedback", "preview_open", "delegate_task", "read", "not_in_presentation"];
const toolNames = (): string => {
  const tool = pick([...T3_TOOLS, "t3_thread_send", "get_issue", "Read", "Bash", "a b", ""]);
  return pick([
    `mcp__t3-code__${tool}`, `mcp__T3_Code_Direct__${tool}`, `mcp__linear__${tool}`, `mcp__t3-code____${tool}`, `mcp____${tool}`, `t3-code.${tool}`, `t3_code/${tool}`, `t3-code-direct:${tool}`, `t3code \u00b7 ${tool}`, `t3-code\u00b7${tool}`,
    `t3-code-thread_1_${tool}`, `T3-Code-x_${tool}`, `mcp-t3 code ${tool}`, `mcp__t3code__${tool} completed`, `${tool} complete`, `t3code__${tool}`, `t3code_${tool}`, `t3 code: ${tool}`, `mcp_${tool}`, `MCP${tool}`, tool, tool, `${tool}\n`, ` ${tool} `, `t3-code_direct__${tool}`,
  ]);
};
const subjects = ["t3 thread show", " t3 ", "t3 nope", "general", "agent-device"];
const iso = (ms: number) => new Date(ms).toISOString();
const threads = Array.from({ length: Math.ceil(Number(count) / 50) }, () => {
  const runCount = 1 + int(pick([3, 12, 100]));
  const runs = Array.from({ length: runCount }, (_, index) => ({
    id: `run:${index}`, threadId: "t", ordinal: index + 1, providerInstanceId: pick(["a", "b"]), modelSelection: { instanceId: "a", model: "m" }, providerThreadId: null, userMessageId: "m", rootNodeId: null, activeAttemptId: null,
    status: "completed", requestedAt: iso(0), startedAt: random() < 0.8 ? iso(index * 1000) : null, completedAt: null, checkpointId: null, contextHandoffId: null,
  }));
  const items = Array.from({ length: int(pick([5, 60, 200])) }, (_, index) => {
    const base = {
      id: `i${index}`, threadId: "t", runId: random() < 0.95 ? `run:${int(runCount)}` : null, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: random() < 0.1 ? "p" : null,
      ordinal: 1 + int(50), status: pick(["completed", "completed", "failed", "running", "cancelled", "interrupted"]), title: null, startedAt: random() < 0.7 ? iso(int(5000)) : null, completedAt: random() < 0.7 ? iso(int(5000)) : null, updatedAt: iso(0),
    };
    const text = random() < 0.2 ? "z\u00e9\u{1f600}\"\n".repeat(int(400)) : many(6, () => pick(atoms)());
    return pick<() => object>([
      () => ({ ...base, type: "user_message", text, createdBy: "user", creationSource: "web", messageId: "m", inputIntent: "turn_start", attachments: [] }),
      () => ({ ...base, type: "assistant_message", text, messageId: "m", streaming: false }),
      () => ({ ...base, type: "command_execution", input: "ls", ...(random() < 0.7 ? { exitCode: int(2) } : {}), ...(random() < 0.3 ? { outputIndicatesFailure: random() < 0.5 } : {}) }),
      () => ({ ...base, type: "dynamic_tool", toolName: random() < 0.05 ? null : toolNames(), input: {}, ...(random() < 0.3 ? { toolSource: { key: "k", name: "n", kind: pick(["integration", "browser"]) } } : {}) }),
      () => ({ ...base, type: "dynamic_tool", toolName: toolNames(), input: {} }),
    ])();
  });
  return { kind: "trace", runs, items, turns: 1 + int(pick([3, 8, 120])), sensitive: ["alice", "acme"], tools: T3_TOOLS, driver: pick(["codex", "claudeAgent", "opencode", ""]), submitting: `run:${runCount - 1}`, subjects: [...subjects, ...Array.from({ length: 5 }, toolNames)] };
});
const decodeRuns = Schema.decodeUnknownSync(Schema.toCodecJson(Schema.Array(OrchestrationV2Run)));
const isItem = Schema.decodeUnknownOption(Schema.toCodecJson(OrchestrationV2TurnItem));
const decodeItems = Schema.decodeUnknownSync(Schema.toCodecJson(Schema.Array(OrchestrationV2TurnItem)));
// An item kind this checkout spells differently would only shrink the corpus, so say so.
const dropped = threads.reduce((total, test) => {
  const kept = test.items.filter((item) => isItem(item)._tag === "Some");
  const lost = test.items.length - kept.length;
  test.items = kept;
  return total + lost;
}, 0);
const traceOf = (test: (typeof threads)[number]) => {
  const runs = decodeRuns(test.runs);
  const items = decodeItems(test.items);
  const build = (withText: boolean) =>
    buildFeedbackTrace({ runs, items, turns: test.turns, withText, sensitive: test.sensitive, t3Tools: test.tools, driverOf: (run) => (run.providerInstanceId === "a" ? test.driver : undefined), submittingRunId: test.submitting as never });
  return JSON.stringify([build(false), build(true), test.subjects.map((subject) => resolveFeedbackSubject(subject, test.tools))]);
};

const started = performance.now();
const child = NodeChildProcess.spawnSync(oracle, [], { input: [...cases, ...threads].map((test) => JSON.stringify(test)).join("\n"), maxBuffer: 2 ** 31 - 1, encoding: "utf8" });
const bloodMs = Math.round(performance.now() - started);
const answers = child.stdout.split("\n");
let differ = 0;
let redacted = 0;
let cut = 0;
const tsStarted = performance.now();
const expected = cases.map((test) => scrubFeedbackText(test.text, test.sensitive, test.max));
const tsMs = Math.round(performance.now() - tsStarted);
for (const [index, want] of expected.entries()) {
  if (want.text.includes("[redacted]")) redacted++;
  if (want.cut) cut++;
  if (answers[index] === JSON.stringify([want.text, want.cut])) continue;
  if (++differ <= 10) console.log(`DIFFER ${JSON.stringify(cases[index]).slice(0, 700)}\n  ts    ${JSON.stringify([want.text, want.cut]).slice(0, 500)}\n  blood ${answers[index]?.slice(0, 500)}`);
}
let tracesDiffer = 0;
for (const [index, test] of threads.entries()) {
  const want = traceOf(test);
  const got = answers[cases.length + index];
  if (got === want) continue;
  if (++tracesDiffer > 6) continue;
  let from = 0;
  while (want[from] === got?.[from]) from++;
  console.log(`DIFFER trace ${index} (turns ${test.turns}, driver ${test.driver}, ${test.items.length} items) at ${from}\n  ts    ${want.slice(Math.max(0, from - 120), from + 120)}\n  blood ${got?.slice(Math.max(0, from - 120), from + 120)}`);
  if (from > want.length - 400) console.log(`  subjects ${JSON.stringify(test.subjects)}`);
}
console.log(`${threads.length} threads (${dropped} items dropped), ${tracesDiffer} differ`);
console.log(`${cases.length} texts, ${differ} differ; ${redacted} redacted, ${cut} cut; blood ${bloodMs} ms with JSON, TypeScript ${tsMs} ms without; exit ${child.status}`);
process.exitCode = differ + tracesDiffer === 0 && child.status === 0 ? 0 : 1;
