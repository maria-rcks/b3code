// The TypeScript side: makeClaudeTextGeneration over the same cases.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ClaudeSettings } from "@t3tools/contracts";
import * as ServerConfig from "../../src/config.ts";
import { makeClaudeTextGeneration } from "../../src/textGeneration/ClaudeTextGeneration.ts";
import { makeCodexTextGeneration } from "../../src/textGeneration/CodexTextGeneration.ts";
import { CodexSettings } from "@t3tools/contracts";
import { mergeClaudeProcessEnvironment } from "../../src/provider/Drivers/ClaudeHome.ts";

const dir = process.env.TEXTGEN_DIR!;
const cases = JSON.parse(NodeFS.readFileSync(`${dir}/cases.json`, "utf8"));
const layer = ServerConfig.ServerConfig.layerTest(`${dir}/work`, `${dir}/base`).pipe(Layer.provideMerge(NodeServices.layer));

const program = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  NodeFS.mkdirSync(config.attachmentsDir, { recursive: true });
  NodeFS.copyFileSync(`${dir}/dot.png`, `${config.attachmentsDir}/thread-00000000-0000-4000-8000-000000000001.png`);
  const results: unknown[] = [];
  const made = new Map<string, any>();
  for (const c of cases) {
    NodeFS.writeFileSync(`${dir}/case`, c.name);
    const own = { launchArgs: c.launchArgs ?? "", customModels: c.customModels ?? [] };
    const key = JSON.stringify([c.selection.instanceId, own, c.snapshot ?? null]);
    let generation = made.get(key);
    if (generation) {
    } else if (c.selection.instanceId === "codex") {
      const settings = Schema.decodeSync(CodexSettings)({ binaryPath: `${dir}/codex`, ...own });
      generation = yield* makeCodexTextGeneration(settings, process.env, Effect.succeed(c.snapshot));
    } else {
      const settings = Schema.decodeSync(ClaudeSettings)({ binaryPath: `${dir}/claude`, ...own });
      // As ClaudeDriver builds it.
      const environment = yield* mergeClaudeProcessEnvironment(settings, undefined, process.env);
      generation = yield* makeClaudeTextGeneration(settings, environment);
    }
    made.set(key, generation);
    const common = { cwd: `${dir}/work`, modelSelection: c.selection, ...(c.attachments ? { attachments: c.attachments } : {}) };
    const run: Effect.Effect<any, any> = {
      commit: () => generation.generateCommitMessage({ ...common, ...c.input }),
      pr: () => generation.generatePrContent({ ...common, ...c.input }),
      branch: () => generation.generateBranchName({ ...common, ...c.input }),
      title: () => generation.generateThreadTitle({ ...common, ...c.input }),
      transcription: () => generation.generateTranscriptionPostProcessing({ ...common, ...c.input }),
      guide: () => generation.generateReviewGuide({ ...common, ...c.input, projectCwd: `${dir}/work` }),
    }[c.op as "commit"]!();
    results.push(
      yield* run.pipe(
        Effect.match({
          onSuccess: (value: any) => ({ case: c.name, ok: value }),
          onFailure: (error: any) => ({ case: c.name, error: error.detail }),
        }),
      ),
    );
  }
  NodeFS.writeFileSync(`${dir}/results.json`, JSON.stringify(results));
});

await Effect.runPromise(program.pipe(Effect.provide(layer), Effect.scoped));
