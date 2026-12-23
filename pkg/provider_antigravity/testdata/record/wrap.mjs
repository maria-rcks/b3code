// Usage: node wrap.mjs <scratch copy of apps/server/src>
// Renames each module to *.impl.ts and puts a recording module in its place.
import fs from "node:fs";
import path from "node:path";
const src = process.argv[2];
if (!src) throw new Error("usage: node wrap.mjs <apps/server/src>");
for (const file of ["agyrec.ts", "agyfuzz.test.ts"]) fs.copyFileSync(path.join(import.meta.dirname, file), path.join(src, file));
const wrap = (file, expose, body) => {
  const target = path.join(src, file);
  const impl = target.replace(/\.ts$/, ".impl.ts");
  if (!fs.existsSync(impl)) fs.renameSync(target, impl);
  let text = fs.readFileSync(impl, "utf8");
  for (const name of expose)
    text = text.replace(new RegExp(`^(async function|function|const|class) ${name}\\b`, "m"), `export $1 ${name}`);
  fs.writeFileSync(impl, text);
  const base = path.basename(impl);
  const up = path.relative(path.dirname(target), path.join(src, "agyrec.ts"));
  fs.writeFileSync(target, `import * as I from "./${base}";\nimport * as R from "${up.startsWith(".") ? up : "./" + up}";\nexport * from "./${base}";\n${body}\n`);
};
const pure = (group, names) => names.map((n) => `export const ${n} = R.pure("${group}", "${n}", I.${n});`).join("\n");

wrap("provider/acp/AntigravityProtocol.ts", [], `
${pure("protocol", ["antigravityToolOutlivesPrompt", "antigravityCommandOutlivesPrompt", "isAntigravityUserInputRequest", "antigravityApprovalOptions", "extractAntigravityUserInputQuestion", "makeAntigravityUserInputResponse", "sanitizeAntigravityToolPayload", "normalizeAntigravitySessionUpdate", "antigravitySwarmAddChildSessionId", "antigravitySwarmAddModel", "classifyAntigravitySubagentToolCall", "antigravityToolMayChangeOutlivingSubagents", "antigravitySubagentOutput"])}
export const normalizeAntigravityToolCall: typeof I.normalizeAntigravityToolCall = R.withFiles("protocol", "normalizeAntigravityToolCall", (read, [call, inner]) =>
  I.normalizeAntigravityToolCall(call, read(inner ?? readAntigravityPreEditFile)));
import { readAntigravityPreEditFile } from "./AntigravityEditLocation.ts";
export const extractAntigravityElicitationForm: typeof I.extractAntigravityElicitationForm = (request, ...rest: any[]) => {
  const form = (I.extractAntigravityElicitationForm as any)(request, ...rest);
  R.write("forms", { fn: "extractAntigravityElicitationForm", args: [request], result: form === undefined ? { $undef: true } : form.questions });
  return form === undefined ? undefined : { ...form, respond: (answers: any) => {
    const result = form.respond(answers);
    R.write("forms", { fn: "elicitationRespond", args: [request, answers], result });
    return result;
  } };
};
const calls = (kind: string, target: any) => {
  const id = R.nextId();
  R.write("stateful", { kind, id, call: "new" });
  return Object.fromEntries(Object.entries(target).map(([name, fn]: any) => [name, (...args: any[]) => {
    const input = JSON.parse(JSON.stringify(args));
    const result = fn(...args);
    R.write("stateful", { kind, id, call: name, args: input, result: result === undefined ? { $undef: true } : result }, false);
    return result;
  }]));
};
export const makeAntigravityReadRepair = (() => calls("readRepair", I.makeAntigravityReadRepair())) as unknown as typeof I.makeAntigravityReadRepair;
export const makeAntigravityUpdateStepsPlans = (() => calls("plans", { apply: I.makeAntigravityUpdateStepsPlans() }).apply) as unknown as typeof I.makeAntigravityUpdateStepsPlans;
export const createAntigravityPromptSteerBoundary = (() => calls("steer", I.createAntigravityPromptSteerBoundary())) as unknown as typeof I.createAntigravityPromptSteerBoundary;
`);
wrap("orchestration-v2/Adapters/AntigravityAdapterV2.ts", ["extractAntigravitySubagentUpdate"], pure("forms", ["extractAntigravitySubagentUpdate"]));
wrap("provider/acp/AntigravityEditLocation.ts", [], `
export const isAntigravitySnippetPatch = R.pure("edit", "isAntigravitySnippetPatch", I.isAntigravitySnippetPatch);
export const antigravityEditPatch: typeof I.antigravityEditPatch = R.withFiles("edit", "antigravityEditPatch", (read, [input]) =>
  I.antigravityEditPatch(input.readPreEditFile === undefined ? input : { ...input, readPreEditFile: read(input.readPreEditFile) }));
`);
wrap("provider/acp/AntigravityChildWork.ts", ["swarmAddLaunches", "transcriptSteps", "latestPlannerModel"], `
${pure("child", ["antigravitySubagentLaunches", "describeAntigravitySubagentLaunches", "transcriptToSubagentEntries", "transcriptSteps"])}
const home = ([input]: any[]) => [input.profileDirectory];
${["readAntigravitySubagentTranscript", "readAntigravityChildWork", "readAntigravityExecutedModel", "readAntigravityPendingReply", "readAntigravityChildrenAtWork", "readAntigravityDetachedChildrenAtWork"].map((n) => `export const ${n} = R.effect("childfs", "${n}", I.${n}, home);`).join("\n")}
`);
wrap("provider/acp/AntigravitySessionFiles.ts", [], `
export const removeAntigravitySessionFiles = R.effect("files", "removeAntigravitySessionFiles", I.removeAntigravitySessionFiles, ([input]) => [input.profileDirectory], true);
`);
wrap("provider/acp/AntigravityTurnOutcome.ts", ["turnFailure"], `
export const turnFailure = R.pure("outcome", "turnFailure", I.turnFailure);
import * as Effect from "effect/Effect";
const checks = new WeakMap<object, { check: any; id: string }>();
export const watchAntigravityPromptOutcome = ((profile: string, session: string, turnStart?: any) => Effect.suspend(() => {
  const id = R.nextId();
  const before = R.snapshot(profile);
  return I.watchAntigravityPromptOutcome(profile, session, turnStart === undefined ? undefined : checks.get(turnStart)?.check).pipe(Effect.map((check: any) => {
    if (before !== null) R.write("outcomefs", { id, call: "watch", profile, session, turnStart: turnStart === undefined ? null : (checks.get(turnStart)?.id ?? null), files: before }, false);
    const wrapped = (result: any, options?: any) => Effect.suspend(() => {
      const files = R.snapshot(profile);
      const at = Date.now();
      return check(result, options).pipe(Effect.tap((outcome: any) => Effect.sync(() => {
        if (before !== null && files !== null) R.write("outcomefs", { id, call: "check", result, options: options ?? {}, files, at, outcome: outcome === undefined ? { $undef: true } : outcome }, false);
      })));
    });
    checks.set(wrapped, { check, id });
    return wrapped;
  }));
})) as unknown as typeof I.watchAntigravityPromptOutcome;
`);
wrap("provider/acp/AntigravityClientFiles.ts", [], `
export const readAntigravityClientTextFile = R.effect("files", "readAntigravityClientTextFile", I.readAntigravityClientTextFile, ([input]) => [...new Set([...(input.cwd ? [input.cwd] : []), ...input.allowedRoots])] as string[]);
`);
wrap("provider/acp/AntigravityAcpSupport.ts", ["isAntigravityT3McpRequest", "resolveAntigravityModel", "parseAntigravityVersion"], `
${pure("support", ["antigravitySteersWithPrompt", "antigravityServesT3Code", "antigravityAppendsSystemPrompt", "antigravitySessionMeta", "antigravityPermissionMode", "antigravitySessionMode", "antigravityPermissionDisposition", "antigravityRuntimeModeForSessionMode", "antigravityModelOptions", "antigravityThinkingConfig", "isAntigravityT3McpRequest", "resolveAntigravityModel", "parseAntigravityVersion"])}
import * as Effect from "effect/Effect";
export const buildAntigravityPrompt = ((input: any) => Effect.suspend(() => {
  const paths = (input.attachments ?? []).map((a: any) => input.resolveAttachmentPath(a));
  return (R.effect("files", "buildAntigravityPrompt", (_logged: any) => I.buildAntigravityPrompt(input) as any, () => paths.filter(Boolean)) as any)({ ...input, paths });
})) as unknown as typeof I.buildAntigravityPrompt;
export const applyAntigravityAcpModelSelection = ((input: any) => Effect.gen(function* () {
  const configOptions = yield* input.runtime.getConfigOptions;
  const calls: any[] = [];
  const runtime = { ...input.runtime,
    setModel: (...args: any[]) => { calls.push(["setModel", ...args]); return input.runtime.setModel(...args); },
    setConfigOption: (...args: any[]) => { calls.push(["setConfigOption", ...args]); return input.runtime.setConfigOption(...args); } };
  const exit = yield* Effect.exit(I.applyAntigravityAcpModelSelection({ ...input, runtime }));
  R.write("support", { fn: "applyAntigravityAcpModelSelection", args: [{ configOptions, model: input.model ?? null, defaultModel: input.defaultModel ?? null }], calls, result: exit._tag === "Success" ? { ok: exit.value ?? null } : { failed: true } });
  return yield* exit;
})) as unknown as typeof I.applyAntigravityAcpModelSelection;
`);
wrap("provider/antigravityAuthSupport.ts", [], `
${pure("auth", ["antigravityAuthUsesBrowser", "antigravityAuthLabel", "antigravityAuthConfigIssue", "antigravityUsageEnvironment", "buildAntigravityAcpSpawnInput", "antigravityLoginResponse", "isAntigravitySignInRequiredError"])}
export const parseAntigravityAuthorizationUrl = R.effect("auth", "parseAntigravityAuthorizationUrl", I.parseAntigravityAuthorizationUrl);
`);
wrap("provider/antigravityCallback.ts", [], `
export const validateAntigravityCallbackUrl = R.effect("auth", "validateAntigravityCallbackUrl", I.validateAntigravityCallbackUrl);
`);
wrap("provider/antigravityCliRelease.ts", [], pure("auth", ["antigravityCliTarget", "parseAntigravityCliRelease"]));
wrap("provider/antigravityUsageLimits.ts", ["antigravityUsageOutputToLimits"], pure("usage", ["antigravityUsageOutputToLimits"]));
wrap("provider/AntigravityProvider.ts", ["nativeCommands", "mergeLiveThinkingConfig", "antigravityRuntimeModes", "thinkingCapabilities"], pure("provider", ["buildAntigravityModelsFromSession", "nativeCommands", "mergeLiveThinkingConfig", "antigravityRuntimeModes", "thinkingCapabilities"]));
// Module-private callers do not go through the wrappers; rewire the ones worth recording.
const inner = (file, from, names) => {
  const impl = path.join(src, file.replace(/\.ts$/, ".impl.ts"));
  let text = fs.readFileSync(impl, "utf8");
  if (text.includes("AGYREC")) return;
  for (const name of names) text = text.replace(new RegExp(`(?<!function |const |\\.)\\b${name}\\(`, "g"), `AGYREC.${name}(`);
  fs.writeFileSync(impl, `import * as AGYREC from "./${path.basename(from)}";\n` + text);
};
inner("provider/acp/AntigravityTurnOutcome.ts", "AntigravityTurnOutcome.ts", ["turnFailure"]);
inner("provider/acp/AntigravityChildWork.ts", "AntigravityChildWork.ts", ["transcriptToSubagentEntries", "transcriptSteps", "antigravitySubagentLaunches"]);
inner("provider/acp/AntigravityAcpSupport.ts", "AntigravityAcpSupport.ts", ["isAntigravityT3McpRequest", "resolveAntigravityModel", "parseAntigravityVersion"]);
inner("provider/antigravityUsageLimits.ts", "antigravityUsageLimits.ts", ["antigravityUsageOutputToLimits"]);
inner("provider/AntigravityProvider.ts", "AntigravityProvider.ts", ["nativeCommands", "mergeLiveThinkingConfig", "antigravityRuntimeModes", "thinkingCapabilities"]);
