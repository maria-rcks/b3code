#!/bin/bash
# record.sh <t3code checkout with dependencies>: rewrites golden.json, queue.json, threads.json, stops.json and
# delegation.json from the TypeScript orchestrator, or only those named in ONLY (`ONLY=stops,queue`). Adds a few files to the checkout while it runs and removes them again.
here=$(cd "$(dirname "$0")" && pwd)
o2=$1/apps/server/src/orchestration-v2
trap 'rm -f "$o2/decisions-record.test.ts" "$o2/decisions-scenarios.mjs" "$o2/decisions-threads.mjs" "$o2/decisions-stops.mjs" "$o2/decisions-delegation.mjs" "$o2/testkit/DecisionsHarness.ts"' EXIT
cp "$here/record.test.ts" "$o2/decisions-record.test.ts"
cp "$here/scenarios.mjs" "$o2/decisions-scenarios.mjs"
for set in threads stops delegation; do sed 's#"./scenarios.mjs"#"./decisions-scenarios.mjs"#' "$here/$set.mjs" > "$o2/decisions-$set.mjs"; done
# The replay harness with sessions that answer as live without a provider.
python3 - "$o2/testkit/ProviderReplayHarness.ts" "$o2/testkit/DecisionsHarness.ts" <<'P'
import sys
s = open(sys.argv[1]).read()
a = "const layerProviderSessionManagerProvided = ProviderSessionManager.layerWithOptions({"
b = "  const layerProviderSwitchServiceProvided ="
assert a in s and b in s
s = s.replace(a, a.replace("Provided =", "Real ="), 1).replace(b, """  const layerProviderSessionManagerProvided = Layer.effect(
    ProviderSessionManager.ProviderSessionManagerV2,
    Effect.gen(function* () {
      const real = yield* ProviderSessionManager.ProviderSessionManagerV2;
      return { ...real, get: (id: string) => Effect.succeed((options as any).session(id)) } as never;
    }),
  ).pipe(Layer.provide(layerProviderSessionManagerReal));
""" + b, 1)
open(sys.argv[2], "w").write(s)
P
cd "$1/apps/server" && GOLDEN=$here vp test run src/orchestration-v2/decisions-record.test.ts
