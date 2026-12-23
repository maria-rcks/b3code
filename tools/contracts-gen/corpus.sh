#!/bin/sh
# Run the round-trip corpus against the binary that check.sh built.
#   tools/contracts-gen/corpus.sh [t3code dir] [binary] [shards]
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
t3=$(cd "${1:-$HOME/t3code}" && pwd)
binary=${2:-$HOME/contracts-work/roundtrip}
shards=${3:-16}
work="$t3/packages/contracts/.gen"
out="$work/corpus"
mkdir -p "$out"
rm -f "$out"/shard-*.json
cp "$repo"/tools/contracts-gen/corpus.ts "$repo"/tools/contracts-gen/hook.mjs "$repo"/tools/contracts-gen/fixtures.ts "$repo"/tools/contracts-gen/capture.setup.ts "$work"/
# Every value the contracts tests decode, captured by running them.
config="$work/../capture.config.ts"
printf 'import { defineConfig } from "vite-plus/test/config";\nexport default defineConfig({ test: { setupFiles: ["./.gen/capture.setup.ts"], include: ["src/**/*.test.ts"] } });\n' >"$config"
rm -f "$work/fixtures.ndjson"
(cd "$work/.." && PATH="$HOME/.local/share/vite-plus/bin:$PATH" vp test run --config capture.config.ts --dir . >"$out/capture.log" 2>&1) || echo "contracts tests failed: $out/capture.log" >&2
rm -f "$config"
node "$work/fixtures.ts" "$work/fixtures.ndjson" "$work/fixtures.json"
i=0
while [ "$i" -lt "$shards" ]; do
  node --import "$work/hook.mjs" "$work/corpus.ts" "$t3" "$repo" "$binary" "$i" "$shards" "$work/fixtures.json" >"$out/shard-$i.json" &
  i=$((i + 1))
done
wait
node -e '
const fs = require("fs");
const out = process.argv[1];
const sum = {}, unsampled = [], failures = [], counts = [];
for (const f of fs.readdirSync(out).filter((f) => f.startsWith("shard-"))) {
  const text = fs.readFileSync(`${out}/${f}`, "utf8");
  if (!text) { sum.failedShards = (sum.failedShards ?? 0) + 1; continue; }
  const r = JSON.parse(text);
  for (const [k, v] of Object.entries(r.totals)) sum[k] = (sum[k] ?? 0) + v;
  unsampled.push(...r.unsampled); failures.push(...r.failures); counts.push(...r.counts);
}
fs.writeFileSync(`${out}/report.json`, JSON.stringify({ sum, unsampled, counts, failures }, null, 1));
console.log(JSON.stringify(sum));
console.log("unsampled", unsampled.length, "mismatching (schema, kind)", counts.length);
if (sum.mismatches) process.exitCode = 1;
' "$out"
