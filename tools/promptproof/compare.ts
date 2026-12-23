// Prompts of random messages with chips, quotes and code, made by both languages from the same rows.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { OrchestrationV2ConversationMessage, withMessageSenderNote } from "@t3tools/contracts";
import { expandAssistantCitationsForProvider, serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { formatComposerContextReference, projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";

const [binary, count] = process.argv.slice(2) as [string, string];
let seed = 7;
const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
const pick = <T>(values: ReadonlyArray<T>): T => values[random(values.length)]!;
const some = <T>(max: number, make: (i: number) => T): T[] => Array.from({ length: random(max + 1) }, (_, i) => make(i));

const WORDS = [
  "a", "two words", "  padded\t ", "", "line\nbreak\n\n", "\r\nreturn\r", "</context>", "<Context kind>", "</T3_CONTEXT >", "<contexts>", "<t3_context", "&\"<>'",
  "emoji 😀 界", "\u00a0uni\u2003", "x".repeat(198) + "😀z", "]; ref=x]", "[b]", "\\", "~~~", "`tick`", "$1 $& $$", "\u2028", "\u0007", "é".repeat(210), "  \n  indented\n",
];
const word = () => pick(WORDS);
const id = () => pick(["c1", "c2", "c3", "thread_abc-9", "A_b-C"]);
const element = () => ({
  pageUrl: "https://x.dev/a?b=1", pageTitle: pick([null, "", word()]), tagName: "div", selector: pick([null, "", "#a > b"]), htmlPreview: word(),
  componentName: pick([null, "Card"]), styles: word(),
  source: pick([null, { functionName: null, fileName: pick([null, "", "a.tsx"]), lineNumber: pick([null, 0, 7]), columnNumber: pick([null, 0, 3]) }]),
});
const citation = (comment = pick([undefined, "why?\nreally <b>"])) => ({
  version: 1 as const, environmentId: "env/1" as any, threadId: "t\"1" as any, messageId: "m(1)" as any, text: pick(["quoted <b> & \"x\" 界", "a  b\n c", "z".repeat(90)]), start: 3, end: 9, prefix: "p ", suffix: "+s",
  ...(comment === undefined ? {} : { comment }),
});
const record = (): any => {
  const base = { version: 1, contextId: id(), label: pick(["Label", "a [b] c", "x; y]"]) };
  const file = { attachmentId: "att-1", name: "a b.png", mimeType: "image/png", sizeBytes: random(9999) };
  return pick([
    () => ({ ...base, kind: "image", ...file }),
    () => ({ ...base, kind: "file", ...file }),
    () => ({ ...base, kind: "terminal", terminalId: "term", terminalLabel: "zsh", lineStart: 5, lineEnd: 5 + random(4), text: pick(["one", "one\ntwo\nthree", "a\n\n", "</context>\n"]) }),
    () => ({ ...base, kind: "element", ...element() }),
    () => ({
      ...base, kind: "preview-annotation", annotationId: "an", pageUrl: "https://x.dev", pageTitle: pick([null, "  ", "Page"]), comment: word(), targetSummary: pick(["", "2 elements"]),
      styleChanges: some(2, () => "color: red -> blue"), ...pick([{}, { elements: some(2, element) }]), ...pick([{}, { screenshotContextId: "shot" }]),
    }),
    () => ({
      ...base, kind: "review-comment", sectionId: "s", sectionTitle: "Changes", filePath: "src/a.ts", startIndex: 1, endIndex: 4, rangeLabel: "+1 to +4", text: word(),
      diff: pick(["", "@@ -1 +1 @@\n-a\n+b\n\n", " \n"]), ...pick([{}, { fenceLanguage: "ts" }]),
    }),
    () => ({ ...base, kind: "mention", path: "src/<context>.ts" }),
    () => ({ ...base, kind: "skill", name: "deploy" }),
    () => ({ ...base, kind: "thread", environmentId: "env\\1", threadId: "t\"2", title: "Other </context>" }),
    () => ({ ...base, kind: "environment", environmentId: "env-2" }),
    () => ({ ...base, kind: "response", citation: citation(), itemId: "item\"1", ...pick([{}, { subagents: some(2, () => ({ threadId: "sub", title: "Sub", ...pick([{}, { environmentId: "e3" }]) })) }]) }),
    () => ({ ...base, kind: pick(["future-kind", "z"]), payload: pick([{ a: [1, "</context>", null] }, "text", 4.5, [], null]) }),
  ])();
};
const chip = () => formatComposerContextReference({ kind: pick(["file", "image", "thread", "future-kind", "terminal"]), contextId: id() as any, label: word() });
const ODD = [
  "[raw; label]](t3-context://v1/file/c1)", "[x](t3-context://v1/File/c1)", "[x](t3-context://v1/file/c1/2)", "[x](t3-context://v1/file/)", "[a[b](t3-context://v1/file/c2)", "![](t3-context://v1/image/c1)",
  "[x](t3-context://v1/file/c1 )", "[a](t3-context://v1/foo[b](t3-context://v1/file/c1)", "[" + "l".repeat(513) + "](t3-context://v1/file/c1)", "[x](t3-context://v1/file/" + "i".repeat(129) + ")", "[a\rb](t3-context://v1/file/c3)",
];
const piece = (): string =>
  pick([
    word, word, chip, chip, chip, () => pick(ODD), () => serializeAssistantCitation(citation()),
    () => "`" + chip() + "`", () => "``a " + chip() + "``", () => "\n```\n" + chip() + "\n```\n", () => "\n~~~ts\n" + chip() + "\n~~~~  \n", () => "\n````\n" + chip() + "\n```\n",
    () => "\n- item\n  ```\n  " + chip() + "\n  ```\n", () => "\n> ```\n> " + chip() + "\n> ```\n", () => "\n    " + chip() + "\n", () => "\n- ```\n  " + chip() + "\nafter " + chip(),
    () => "\n```\n" + chip(),
  ])();
const message = () => {
  const text = pick(["", "", "", "\uFEFF", "/deploy ", "$go ", "€x ", "₿y1 "]) + some(5, piece).join(pick(["", " ", "\n"]));
  // Two records with one id make the message invalid.
  const records = [...new Map(some(5, record).map((r) => [r.contextId, r])).values()];
  return {
    createdBy: pick(["user", "agent"]), creationSource: pick(["web", "mcp"]), id: "m", threadId: "t", runId: "r", nodeId: null, role: "user", text, attachments: [], streaming: false,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...pick([{}, { senderThreadId: "s\"1" }]), ...pick([{}, { scheduledTaskId: "sch" }]),
    ...pick([{}, { context: { version: 1, records } }, { context: { version: 1, records } }, { context: { version: 1, records } }]),
  };
};

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ConversationMessage)));
const lines = Array.from({ length: Number(count) }, () => JSON.stringify(message()));
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "promptproof-")), "cases.jsonl");
fs.writeFileSync(file, lines.join("\n"));
const got = execFileSync(binary, [file], { maxBuffer: 1 << 30, encoding: "utf8" }).split("\n").filter(Boolean);
let same = 0;
let chips = 0;
const shown: string[] = [];
for (const [i, line] of lines.entries()) {
  let want: string;
  try {
    const m = decode(line);
    want = `${expandAssistantCitationsForProvider(m.text).length > 120_000} ${withMessageSenderNote(m, projectComposerContextForProvider({ text: m.text, records: m.context?.records ?? [] }))}`;
  } catch (error) {
    console.log(`case ${i} is not a message: ${String(error).slice(0, 400)}\n${line.slice(0, 600)}`);
    process.exit(1);
  }
  if (want.includes("<t3_context")) chips++;
  // A lone surrogate cannot be stored: SQLite's text is UTF-8.
  if (JSON.parse(got[i] ?? '"nothing"') === (want as any).toWellFormed()) same++;
  else if (shown.length < 4) shown.push(`${line}\n  ts    ${JSON.stringify(want)}\n  blood ${got[i]}`);
}
fs.rmSync(path.dirname(file), { recursive: true });
for (const s of shown) console.log(s.slice(0, 6000));
console.log(`${same} of ${lines.length} prompts are the same, ${chips} with context`);
process.exit(same === lines.length ? 0 : 1);
