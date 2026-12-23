#!/bin/sh
# Regenerate pkg/contracts/gen from a T3 Code checkout with dependencies installed.
#   tools/contracts-gen/run.sh [t3code dir]
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
t3=$(cd "${1:-$HOME/t3code}" && pwd)
# The generator imports `effect` through the contracts package, so it runs from inside it.
work="$t3/packages/contracts/.gen"
mkdir -p "$work"
cp "$repo"/tools/contracts-gen/*.ts "$repo"/tools/contracts-gen/*.mjs "$work"/
cd "$work"
node --import ./hook.mjs gen.ts "$t3" "$repo"
cd "$repo" && python3 tools/contracts-gen/access.py
