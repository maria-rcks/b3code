#!/bin/sh
# run.sh <legacyproof binary | -> [case name part]: runs compare.ts inside the TypeScript checkout (~/t3code).
set -e
here=$(cd "$(dirname "$0")" && pwd); at=${T3CODE:-$HOME/t3code}/apps/server/src/zz_legacyproof
rm -rf "$at"; mkdir -p "$at"; cp "$here"/*.ts "$at"
bin=$1; [ "$bin" = - ] || bin=$(realpath "$bin")
cd "$at/../.." && node --no-warnings src/zz_legacyproof/compare.ts "$bin" "$2"; code=$?
rm -rf "$at"; exit $code
