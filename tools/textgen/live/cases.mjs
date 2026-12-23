// The cases both servers run. `reply` is what the fake model puts in its structured output;
// a string starting with "error:" is an API error instead.
import fs from "node:fs";

const sel = (model, options) => ({ instanceId: "claudeAgent", model, ...(options ? { options } : {}) });
const haiku = sel("claude-haiku-5-5");
const opus = sel("claude-opus-5-5", [{ id: "effort", value: "max" }, { id: "fastMode", value: true }, { id: "contextWindow", value: "1m" }]);
const sonnet = sel("sonnet", [{ id: "thinking", value: false }, { id: "effort", value: "ultracode" }]);
const image = { type: "image", id: "thread-00000000-0000-4000-8000-000000000001", name: "shot.png", mimeType: "image/png", sizeBytes: 70 };
const long = "diff --git a/x b/x\n" + "+ line 😀 é\n".repeat(5000);
const codex = (model, options) => ({ instanceId: "codex", model, ...(options ? { options } : {}) });
const model = (slug, isDefault) => ({ slug, name: slug, isCustom: false, isDefault, capabilities: null });
const snapshot = { version: "0.160.0", models: [model("gpt-6-astra", true), model("gpt-6-luna", false)] };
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
  { name: "old-cli", op: "title", selection: haiku, oldCli: true, input: { message: "hi" }, reply: { title: "Hi", needsRefinement: false } },
  { name: "text-only", op: "branch", selection: sel("claude-sonnet-5-5"), textOnly: true, attachments: [image], input: { message: "x", naming: { mode: "semantic", prefix: "", instructions: "" } }, reply: { branch: "fix/a" } },
  // The model is remembered as text-only: no image attempt the second time.
  { name: "text-only-again", op: "branch", selection: sel("claude-sonnet-5-5"), textOnly: true, attachments: [image], input: { message: "y", naming: { mode: "semantic", prefix: "", instructions: "" } }, reply: { branch: "fix/b" } },
  // Codex, through a CLI that records what it is given.
  { name: "codex-commit", op: "commit", selection: codex("gpt-6-luna"), snapshot, input: { ...commit }, reply: { subject: "Fix", body: "" } },
  { name: "codex-title", op: "title", selection: codex("openai.gpt-6-astra", [{ id: "reasoningEffort", value: "high" }, { id: "serviceTier", value: "priority" }]), snapshot, input: { message: "hi" }, reply: { title: "Hi", needsRefinement: false } },
  { name: "codex-fallback", op: "title", selection: codex("nope", [{ id: "reasoningEffort", value: "high" }, { id: "fastMode", value: true }]), snapshot, input: { message: "hi" }, reply: { title: "Hi", needsRefinement: false } },
  { name: "codex-mcp", op: "branch", selection: codex("gpt-6-luna", [{ id: "fastMode", value: true }]), snapshot, attachments: [image], launchArgs: "-c model_provider=x --strict-config --enable foo -c mcp_servers={a={enabled=true}}", servers: [{ name: "a", enabled: true }, { name: "b.c", enabled: true }, { name: "off", enabled: false }], input: { message: "hi", naming: { mode: "semantic", prefix: "", instructions: "" } }, reply: { branch: "fix/Thing Here" } },
  { name: "codex-old", op: "transcription", selection: codex("gpt-6-luna"), snapshot: { ...snapshot, version: "0.149.0" }, input: { prompt: "clean" }, reply: { transcription: "Clean." } },
  { name: "codex-fails", op: "title", selection: codex("gpt-6-luna"), snapshot, input: { message: "hi" }, reply: "stream disconnected: 401 Unauthorized" },
  { name: "codex-list-fails", op: "title", selection: codex("gpt-6-luna"), snapshot, listFails: true, input: { message: "hi" }, reply: { title: "x", needsRefinement: false } },
  { name: "codex-shape", op: "commit", selection: codex("gpt-6-luna"), snapshot, input: { ...commit, stagedPatch: "p" }, reply: { subject: "a" } },
];

if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(cases));
