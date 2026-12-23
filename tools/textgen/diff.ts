// Writes a corpus of random inputs with what the TypeScript prompt builders and clean-up functions
// answer, one JSON object per line, for pkg/text_generation/corpus_tests.blood.
//
// tools/textgen/diff.sh <t3code checkout> <out.jsonl> [cases per function] [seed]
import * as fs from "node:fs";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../..");
const load = (file: string) => import(path.join(root, file));
const prompts = await load("packages/provider-core/src/server/textGenerationPrompts.ts");
const utils = await load("packages/provider-core/src/server/textGenerationUtils.ts");
const titles = await load("packages/provider-core/src/server/threadTitleContext.ts");
const git = await load("packages/shared/src/git.ts");
const schemaJson = await load("packages/shared/src/schemaJson.ts");
const usage = await load("packages/shared/src/usageLimits.ts");

const [out, countArg, seedArg] = process.argv.slice(2);
const count = Number(countArg ?? 300);
let seed = Number(seedArg ?? 1);
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const int = (n: number) => Math.floor(random() * n);
const pick = <T>(values: readonly T[]): T => values[int(values.length)]!;
const chance = (p: number) => random() < p;

const PIECES = [
  "a", "b", "Z", "fix", "add", " ", " ", "  ", "\n", "\r\n", "\t", ".", "...", "-", "--", "_", "/", "//", "'", '"', "`",
  "{", "}", "[", "]", "\\", '\\"', "$", "é", "ü", "ß", "Ø", "đ", "İ", "ﬁ", "①", "Ａ", "½", "K", "中", "文", "😀", "👩‍👩‍👧", "🇺🇸", "e\u0301",
  "\u00a0", "\u2028", "\u3000", "\u0007", "\u001b", "<", ">", "&", "#", "%", ":", ",", ";", "title", "{\"title\":\"x\"}", "1.2",
  "image not supported", "[Earlier content truncated]\n\n", "Ultrathink:\n",
];
const text = (max = 30): string => {
  let value = "";
  for (let i = int(max); i > 0; i--) value += pick(PIECES);
  return value;
};
/** Now and then long enough to be cut, with a pair on the edge. */
const long = (limit: number) => {
  if (!chance(0.12)) return text();
  const unit = pick(["a", "😀", "ab😀", "é", "line\n", "中"]);
  return text(5) + unit.repeat(Math.ceil((limit + int(40)) / unit.length)) + text(5);
};
const maybe = <T>(value: () => T, p = 0.5): T | undefined => (chance(p) ? value() : undefined);

const attachments = () =>
  Array.from({ length: chance(0.4) ? int(4) + 1 : 0 }, (_, i) => {
    const type = pick(["image", "file"]);
    return {
      type,
      id: `attachment-${i}-${int(1e6)}`,
      name: `${text(4).replace(/\s/g, "") || "a"}.png`,
      mimeType: type === "image" ? "image/png" : "text/plain",
      sizeBytes: int(100000),
    };
  });
const policy = () =>
  maybe(() => ({
    kind: pick(["default", "conventional_commits", "repo_conventions", "custom"]),
    commitInstructions: maybe(() => long(20000)),
    changeRequestInstructions: maybe(() => long(20000)),
    branchInstructions: maybe(() => text()),
    inferRepositoryConventions: false,
  }));

const cases: Array<[string, () => [unknown, unknown]]> = [
  ["commit", () => {
    const input = { branch: chance(0.2) ? null : text(5), stagedSummary: long(6000), stagedPatch: long(40000), includeBranch: chance(0.5), policy: policy() };
    const built = prompts.buildCommitMessagePrompt(input);
    return [input, [built.prompt, JSON.stringify(utils.toJsonSchemaObject(built.outputSchema))]];
  }],
  ["pr", () => {
    const input = {
      baseBranch: text(5), headBranch: text(5), commitSummary: long(12000), diffSummary: long(12000), diffPatch: long(40000),
      changeRequestTemplate: maybe(() => long(8000)), threadContext: maybe(() => long(20000)),
      producedBy: maybe(() => Array.from({ length: int(3) }, () => ({ model: text(5), harness: maybe(() => pick(["Claude", "Codex"])) }))),
      policy: policy(),
    };
    return [input, [prompts.buildPrContentPrompt(input).prompt]];
  }],
  ["guide", () => {
    const number = int(5000);
    const input = {
      number, title: text(), description: long(8000), baseBranch: text(4), baseCommit: "abc123", settledReview: long(8000),
      instructions: maybe(() => long(4000)),
      stack: maybe(() => Array.from({ length: int(4) }, (_, i) => ({ number: chance(0.3) ? number : i, title: maybe(() => text(4)) ?? null, headSha: maybe(() => "def456") ?? null, state: pick(["open", "closed", "merged"]) }))),
    };
    return [input, [prompts.buildReviewGuidePrompt(input).prompt]];
  }],
  ["branch", () => {
    const naming = maybe(() => ({ mode: pick(["static", "semantic", "custom"]), prefix: text(4), instructions: text() }), 0.7);
    const input = { message: long(8000), attachments: attachments(), naming };
    return [input, [prompts.buildBranchNamePrompt(input).prompt]];
  }],
  ["title", () => {
    const input = {
      message: long(8000), projectTitle: maybe(() => text(4)), previousTitle: maybe(() => text(5), 0.4),
      forkSource: maybe(() => ({ title: text(4), history: long(8000) }), 0.2), attachments: attachments(),
      instructions: maybe(() => text(), 0.3), linkedContext: maybe(() => text() || "x", 0.2),
    };
    return [input, [prompts.buildThreadTitlePrompt(input).prompt]];
  }],
  ["context", () => {
    const messages = Array.from({ length: int(8) }, () => ({
      role: pick(["user", "assistant", "system", "reasoning", "user"]),
      text: chance(0.08) ? "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]" : long(2500),
      attachments: attachments(),
    }));
    const context = titles.formatThreadTitleContext(messages);
    return [{ messages }, [context.message, context.attachments.map((a: any) => a.id)]];
  }],
  ["sanitize", () => {
    const raw = chance(0.3) ? pick(["'", '"', "`", ""]) + long(150) + pick(["'", '"', "`", "", "."]) : long(130);
    const prefix = text(5);
    return [{ raw, prefix }, [
      utils.sanitizeCommitSubject(raw), utils.sanitizePrTitle(raw), utils.sanitizeThreadTitle(raw),
      git.sanitizeBranchFragment(raw), git.sanitizeFeatureBranchName(raw),
      git.formatGeneratedBranchName(raw, { mode: "static", prefix, instructions: "" }),
      utils.limitSection(raw, 20), schemaJson.extractJsonObject(raw),
    ]];
  }],
  ["exhausted", () => {
    const ids = ["primary", "secondary", "individual", "apiPercentUsed", "autoPercentUsed", "gemini-5h", "3p-weekly", "go_weekly", "other"];
    const model = pick(["gpt-6", "claude-x", "gemini-3", "auto", "grok-4", "composer-2", "opencode-go/x", "anthropic/claude", "default"]);
    const provider = {
      driver: pick(["codex", "claudeAgent", "cursor", "antigravity", "opencode"]),
      usageLimits: { windows: Array.from({ length: int(4) }, () => ({
        id: pick(ids), usedPercent: pick([0, 99, 100, 100]), kind: "session", label: "w",
        modelIds: maybe(() => [pick([model, "nope"])], 0.2), providerIds: maybe(() => [pick(["anthropic", "openai"])], 0.2),
        resetsAt: maybe(() => pick(["2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z"]), 0.5),
      })) },
    };
    return [{ provider, model }, usage.exhaustedUsageWindow(provider, Date.parse("2026-01-01T00:00:00Z"), model) !== undefined];
  }],
];

// Which model runs: `TextGeneration.generate` with its registry and settings replaced.
const contracts = await load("packages/contracts/src/index.ts");
const shared = await load("packages/shared/src/serverSettings.ts");
const textGeneration = await load("apps/server/src/textGeneration/TextGeneration.ts");
const settingsModule = await load("apps/server/src/serverSettings.ts");
const textGenerators = await load("apps/server/src/textGeneration/TextGenerators.ts");
const gate = await load("apps/server/src/provider/ProviderInstallationGate.ts");
const registry = await load("apps/server/src/provider/ProviderInstanceRegistry.ts");
const sources = await load("apps/server/src/sourceControl/SourceControlProviderRegistry.ts");
const Effect = await load("apps/server/node_modules/effect/dist/Effect.js");
const Layer = await load("apps/server/node_modules/effect/dist/Layer.js");
const Schema = await load("apps/server/node_modules/effect/dist/Schema.js");

const IDS = ["codex", "claudeAgent", "cursor", "grok", "opencode", "antigravity", "work", "mine", "api"];
const DRIVERS = ["codex", "claudeAgent", "cursor", "grok", "opencode", "pi", "muse", "antigravity"];
const MODELS = ["gpt-6-luna", "gpt-6-astra", "claude-haiku-5-5", "composer-2", "local-x", "default"];
const selection = () => ({ instanceId: pick(IDS), model: pick(MODELS) });
const settingsFor = () => {
  const providerInstances: Record<string, unknown> = {};
  for (let i = int(4); i > 0; i--) {
    const id = pick(IDS.filter((x) => x !== "api"));
    providerInstances[id] = {
      driver: DRIVERS.includes(id) && chance(0.8) ? id : pick(DRIVERS),
      ...(chance(0.3) ? { enabled: chance(0.5) } : {}),
      config: { ...(chance(0.2) ? { enabled: chance(0.5) } : {}), ...(chance(0.3) ? { customModels: ["local-x"] } : {}) },
    };
  }
  const project = {
    ...(chance(0.4) ? { textGenerationModelSelection: selection() } : {}),
    ...(chance(0.3) ? { sourceControlWriterModelSelection: chance(0.3) ? null : selection() } : {}),
    ...(chance(0.2) ? { reviewGuideModelSelection: selection() } : {}),
    ...(chance(0.4) ? { providerInstances: { [pick(IDS)]: { enabled: chance(0.4) } } } : {}),
  };
  return Schema.decodeSync(contracts.ServerSettings)({
    providerInstances,
    textGenerators: chance(0.3) ? { api: { kind: "anthropic", baseUrl: "https://x.test/v1", ...(chance(0.4) ? { enabled: false } : {}) } } : {},
    projectSettingsOverrides: chance(0.5) ? { p1: project } : {},
    textGenerationModelSelection: selection(),
    ...(chance(0.5) ? { sourceControlWriterModelSelection: selection() } : {}),
    ...(chance(0.4) ? { reviewGuideModelSelection: selection() } : {}),
    ...(chance(0.4) ? { speechPostProcessingModelSelection: selection() } : {}),
    ...(chance(0.4) ? { defaultModelSelection: selection() } : {}),
  });
};
const snapshot = (instanceId: string) => ({
  instanceId,
  driver: DRIVERS.includes(instanceId) ? instanceId : pick(DRIVERS),
  enabled: chance(0.8),
  installed: chance(0.85),
  version: null,
  status: pick(["ready", "ready", "warning", "error"]),
  auth: { status: pick(["authenticated", "authenticated", "unauthenticated", "unknown"]) },
  checkedAt: "2026-01-01T00:00:00.000Z",
  ...(chance(0.1) ? { availability: "unavailable" } : {}),
  ...(chance(0.15) ? { supportsTextGeneration: false } : {}),
  models: MODELS.filter(() => chance(0.5)).map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null, ...(chance(0.15) ? { supportsTextGeneration: false } : {}) })),
  slashCommands: [],
  skills: [],
  ...(chance(0.25) ? { usageLimits: { checkedAt: "2026-01-01T00:00:00.000Z", windows: [{ id: pick(["primary", "individual", "apiPercentUsed", "gemini-5h"]), kind: "session", label: "w", usedPercent: 100 }] } } : {}),
});
const resolveCase = async () => {
  const settings = settingsFor();
  const providers = IDS.filter(() => chance(0.55)).map(snapshot);
  const asked = selection();
  const operation = pick(["generateThreadTitle", "generateCommitMessage", "generateReviewGuide"]);
  const projectId = chance(0.6) ? "p1" : "";
  let chosen = "";
  const record = (input: any) => {
    chosen = `${input.modelSelection.instanceId}/${input.modelSelection.model}`;
    return Effect.succeed({ title: "t", subject: "s", body: "", stops: [] });
  };
  const service = { generateThreadTitle: record, generateCommitMessage: record, generateReviewGuide: record };
  const decode = Schema.decodeUnknownSync(contracts.ServerProvider);
  const deps = Layer.mergeAll(
    Layer.succeed(registry.ProviderInstanceRegistry, {
      listInstances: Effect.succeed(providers.map((p) => ({ snapshot: { getSnapshot: Effect.succeed(decode(p)) } }))),
      getInstance: () => Effect.succeed({ textGeneration: service }),
    }),
    Layer.succeed(sources.SourceControlProviderRegistry, { resolveLink: () => undefined }),
    Layer.succeed(settingsModule.ServerSettingsService, { getSettings: Effect.succeed(settings) }),
    Layer.succeed(gate.ProviderInstallationGate, { execute: (_: unknown, effect: unknown) => effect }),
    Layer.succeed(textGenerators.TextGenerators, {
      runner: (id: string) =>
        Effect.succeed(
          Object.hasOwn(settings.textGenerators, id)
            ? () => Effect.sync(() => ((chosen = `${asked.instanceId}/${asked.model}`), { title: "t", subject: "s", body: "" }))
            : undefined,
        ),
    }),
  );
  const run = Effect.gen(function* () {
    const generation = yield* textGeneration.make;
    yield* generation[operation]({
      cwd: "/x", message: "m", branch: null, stagedSummary: "", stagedPatch: "", linkedContext: "l", projectCwd: "/x",
      number: 1, title: "", description: "", baseBranch: "", baseCommit: "", settledReview: "",
      modelSelection: asked, projectId: projectId || null,
    });
  });
  const failed = await Effect.runPromise(run.pipe(Effect.provide(deps), Effect.match({ onSuccess: () => "", onFailure: (e: any) => e.detail })));
  const text = (s: any) => `${s.instanceId}/${s.model}`;
  const decoded = providers.map((p) => decode(p));
  const id = projectId || null;
  return {
    fn: "resolve",
    input: { settings: Schema.encodeSync(contracts.ServerSettings)(settings), providers, selection: asked, operation, projectId },
    expected: [
      failed || chosen,
      text(shared.resolveSourceControlWriterModelSelection(effective(settings, id), decoded, id)),
      text(shared.resolveReviewGuideModelSelection(effective(settings, id), decoded, id)),
      text(shared.resolveSpeechPostProcessingModelSelection(settings, decoded)),
    ],
  };
};
const projectSettings = await load("packages/shared/src/projectSettings.ts");
/** Callers resolve the project's overrides before picking. */
function effective(settings: any, projectId: string | null) {
  return projectSettings.resolveProjectSettings(settings, projectId).settings;
}

const lines: string[] = [];
for (let i = 0; i < count * 4; i++) lines.push(JSON.stringify(await resolveCase()));
for (const [fn, make] of cases) {
  for (let i = 0; i < count; i++) {
    const [input, expected] = make();
    lines.push(JSON.stringify({ fn, input, expected }));
  }
}
fs.writeFileSync(out!, lines.join("\n") + "\n");
console.log(`${lines.length} cases`);
