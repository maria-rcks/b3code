// The checkout's fake GitHub, in its own process. Prints its env, then publishes each repo named on stdin.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as readline from "node:readline";

import { pullRequestDetail } from "../../metrics/core/fixture.ts";
import { serveFakeGitHub } from "../../metrics/core/forge.ts";

Effect.gen(function* () {
  const forge = yield* serveFakeGitHub({ detail: pullRequestDetail() });
  const path = yield* Path.Path;
  process.stdout.write(`${JSON.stringify({ env: forge.env, host: forge.host, dir: path.dirname(forge.env.GH_CONFIG_DIR) })}\n`);
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  while (true) {
    const next = yield* Effect.promise(() => lines.next());
    if (next.done) return;
    yield* forge.setupProject(next.value);
    process.stdout.write("done\n");
  }
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain);
