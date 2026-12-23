// The TypeScript side of the model API cases.
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import { TEXT_GENERATOR_DRIVERS } from "../../src/textGeneration/textGeneratorDrivers.ts";

const dir = process.env.TEXTGEN_DIR!;
const cases = JSON.parse(NodeFS.readFileSync(`${dir}/api-cases.json`, "utf8"));
const program = Effect.gen(function* () {
  const results: unknown[] = [];
  for (const c of cases) {
    const driver = TEXT_GENERATOR_DRIVERS[c.kind as "anthropic"];
    const connection = { baseUrl: c.baseUrl, apiKey: c.apiKey, label: c.label };
    const run: Effect.Effect<unknown, any, any> =
      c.op === "models" ? driver.listModels(connection) : driver.generate(connection, c.model, c.prompt);
    results.push(
      yield* run.pipe(
        Effect.match({
          onSuccess: (ok) => ({ case: c.name, ok }),
          onFailure: (error: any) => ({ case: c.name, error: error.detail }),
        }),
      ),
    );
  }
  NodeFS.writeFileSync(`${dir}/api-results.json`, JSON.stringify(results));
});
await Effect.runPromise(program.pipe(Effect.provide(FetchHttpClient.layer)));
