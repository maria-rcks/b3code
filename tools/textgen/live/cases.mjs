// The cases both servers run. `reply` is what the fake model puts in its structured output;
// a string starting with "error:" is an API error instead.
import fs from "node:fs";

const sel = (model, options) => ({ instanceId: "claudeAgent", model, ...(options ? { options } : {}) });
const haiku = sel("claude-haiku-5-5");
const opus = sel("claude-opus-5-5", [{ id: "effort", value: "max" }, { id: "fastMode", value: true }, { id: "contextWindow", value: "1m" }]);
const sonnet = sel("sonnet", [{ id: "thinking", value: false }, { id: "effort", value: "ultracode" }]);
const image = { type: "image", id: "thread-00000000-0000-4000-8000-000000000001", name: "shot.png", mimeType: "image/png", sizeBytes: 70 };
const long = "diff --git a/x b/x\n" + "+ line 😀 é\n".repeat(5000);
const commit = { branch: "main", stagedSummary: "M\tsrc/a.ts", stagedPatch: long };

export const cases = [
  { name: "commit", op: "commit", selection: haiku, input: { ...commit }, reply: { subject: "Fix the thing.\nsecond", body: "  - a\n" } },
  { name: "commit-branch", op: "commit", selection: opus, input: { ...commit, branch: null, includeBranch: true, policy: { kind: "custom", commitInstructions: "Use \"quotes\" & <tags>.", inferRepositoryConventions: false } }, reply: { subject: "x".repeat(90), body: "", branch: "Ünïcode Branch!" } },
  { name: "pr", op: "pr", selection: sonnet, input: { baseBranch: "main", headBranch: "feat/x", commitSummary: "one\ntwo", diffSummary: "2 files", diffPatch: long, changeRequestTemplate: "## What\n<!-- c -->", threadContext: "user asked", producedBy: [{ model: "claude-opus-5-5", harness: "Claude" }] }, reply: { title: "  Add x  ", body: " body " } },
  { name: "branch-image", op: "branch", selection: haiku, attachments: [image], input: { message: "make the button blue", naming: { mode: "static", prefix: "t3/x y", instructions: "" } }, reply: { branch: "Blue Button" } },
  { name: "branch-custom", op: "branch", selection: haiku, input: { message: "fix", naming: { mode: "custom", prefix: "", instructions: "Start with JIRA-1." } }, reply: { branch: " JIRA-1/Fix " } },
  { name: "title", op: "title", selection: haiku, input: { message: "why is the sidebar slow", projectTitle: "t3code", linkedContext: "https://x.test/1\n{}" }, reply: { title: "'Sidebar Speed'", needsRefinement: false } },
  { name: "title-again", op: "title", selection: haiku, attachments: [image], input: { message: "USER:\nhello", previousTitle: "Old", instructions: "Shout.", forkSource: { title: "Source", history: "USER:\nx" } }, reply: { title: "New", needsRefinement: true } },
  { name: "title-placeholder", op: "title", selection: haiku, input: { message: "hi" }, reply: { title: "title", needsRefinement: false } },
  { name: "transcription", op: "transcription", selection: haiku, input: { prompt: "Clean this: um hello" }, reply: { transcription: "Hello." } },
  { name: "guide", op: "guide", selection: opus, launchArgs: "--settings {\"env\":{\"A\":\"1\"},\"permissions\":{\"allow\":[\"Bash\"],\"deny\":[\"Read(x)\"]}}", input: { number: 7, title: "T", description: "", baseBranch: "main", baseCommit: "abc", settledReview: "", instructions: "short" }, reply: { stops: [{ title: "a", summary: "b", attention: null, excerpts: [{ path: "a", side: "new", start: 1, end: 2, caption: "" }], files: [], notes: [], questions: ["why?"] }] } },
  { name: "custom-model", op: "title", selection: sel("my-local-model"), customModels: ["my-local-model"], input: { message: "hi" }, reply: { title: "Hi", needsRefinement: false } },
  { name: "wrong-shape", op: "commit", selection: haiku, input: { ...commit, stagedPatch: "p" }, reply: { subject: 4 } },
  { name: "api-error", op: "title", selection: haiku, input: { message: "hi" }, reply: "error:400:prompt is too long" },
  { name: "bad-settings", op: "title", selection: haiku, launchArgs: "--settings {nope}", input: { message: "hi" }, reply: { title: "x" } },
];

if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(cases));
