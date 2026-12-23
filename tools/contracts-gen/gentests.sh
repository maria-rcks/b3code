#!/bin/sh
# Rewrite pkg/contracts/fixtures_tests.blood. Run corpus.sh first: it captures the values.
#   tools/contracts-gen/gentests.sh [t3code dir] [binary]
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
t3=$(cd "${1:-$HOME/t3code}" && pwd)
work="$t3/packages/contracts/.gen"
cp "$repo"/tools/contracts-gen/gentests.ts "$repo"/tools/contracts-gen/emit.ts "$repo"/tools/contracts-gen/ir.ts "$work"/
node --import "$work/hook.mjs" "$work/gentests.ts" "$t3" "$repo" "${2:-$HOME/contracts-work/roundtrip}" "$work/fixtures.ndjson"
