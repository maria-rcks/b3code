#!/bin/sh
# run.sh <promptproof binary> [cases]: runs compare.ts inside the TypeScript checkout (~/t3code).
set -e
here=$(cd "$(dirname "$0")" && pwd); server=${T3CODE:-$HOME/t3code}/apps/server
at=$server/src/orchestration-v2/zz_promptproof
rm -rf "$at"; mkdir -p "$at"; cp "$here/compare.ts" "$at/compare.ts"
bin=$(realpath "$1")
code=0; (cd "$server" && node --no-warnings src/orchestration-v2/zz_promptproof/compare.ts "$bin" "${2:-20000}") || code=$?
rm -rf "$at"; exit $code
