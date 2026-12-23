#!/bin/sh
# Sampled RPC payloads, valid and not, with TypeScript's refusals: what harness/wire/payloads.ts sends.
#   tools/contracts-gen/payloads.sh [t3code dir] [out.ndjson]
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
t3=$(cd "${1:-$HOME/t3code}" && pwd)
out=${2:-$HOME/payloads.ndjson}
work="$t3/packages/contracts/.gen"
cp "$repo"/tools/contracts-gen/*.ts "$repo"/tools/contracts-gen/*.mjs "$work"/
rm -f "$out"
[ -f "$work/fixtures.json" ] || echo '{}' >"$work/fixtures.json"
i=0
while [ "$i" -lt 8 ]; do
  DUMP="$out.$i" node --import "$work/hook.mjs" "$work/corpus.ts" "$t3" "$repo" none "$i" 8 "$work/fixtures.json" >/dev/null &
  i=$((i + 1))
done
wait
cat "$out".? >"$out"
rm -f "$out".?
wc -l "$out"
