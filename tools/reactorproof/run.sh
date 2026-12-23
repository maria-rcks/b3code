#!/bin/sh
# run.sh <reactorproof binary> [cases]: runs compare.ts inside the TypeScript checkout (~/t3code).
set -e
here=$(cd "$(dirname "$0")" && pwd); server=${T3CODE:-$HOME/t3code}/apps/server
at=$server/src/orchestration-v2/zz_reactorproof
rm -rf "$at"; mkdir -p "$at"
cp "$here/compare.ts" "$at/compare.ts"
# The reactor keeps its push test to itself; a copy beside it exports it.
sed 's/^const isPushCommand/export const isPushCommand/' "$server/src/orchestration-v2/PullRequestSyncReactor.ts" > "$server/src/orchestration-v2/zz_reactorproof_sync.ts"
bin=$(realpath "$1")
code=0; (cd "$server" && node --no-warnings src/orchestration-v2/zz_reactorproof/compare.ts "$bin" "${2:-20000}") || code=$?
rm -rf "$at" "$server/src/orchestration-v2/zz_reactorproof_sync.ts"; exit $code
