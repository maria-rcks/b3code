#!/usr/bin/env bash
# run.sh <count> <seed> [random]: builds searchproof and compares it with the TypeScript functions. Run
# from the repository root on a machine with both toolchains; `T3_CHECKOUT` names the checkout.
set -euo pipefail
here=$PWD; work=${TMPDIR:-/tmp}/searchproof-$$; mkdir -p "$work"; trap 'rm -rf "$work"' EXIT
blood build searchproof.main -o "$work/searchproof"
(cd "${T3_CHECKOUT:-$HOME/t3code}/apps/server" && node "$here/tools/searchproof/cases.mjs" "$1" "$2" "${3:-}") > "$work/cases.jsonl"
"$work/searchproof" "$work/cases.jsonl"
