#!/usr/bin/env bash
# run.sh <cases|find-cases> <count> <seed> [random|files]: builds searchproof and compares it with the
# TypeScript functions. Run from the repository root on a machine with both toolchains; `T3_CHECKOUT` names
# the checkout, `SEARCHPROOF` a binary that is built already.
set -euo pipefail
here=$PWD; work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
[ -n "${SEARCHPROOF:-}" ] || blood build searchproof.main -o "$work/searchproof"
(cd "${T3_CHECKOUT:-$HOME/t3code}/apps/server" && node --no-warnings "$here/tools/searchproof/$1.mjs" "$2" "$3" "${4:-}") > "$work/cases.jsonl"
"${SEARCHPROOF:-$work/searchproof}" "$work/cases.jsonl"
