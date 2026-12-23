#!/usr/bin/env bash
# Runs inside a VM from the repository root: tools/textgen/corpus.sh <t3code checkout> [cases per function] [seed]
# Records what the TypeScript functions answer on random inputs and checks ours against it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
corpus=$(mktemp /tmp/textgen-corpus.XXXXXX.jsonl)
trap 'rm -f "$corpus"' EXIT
"$here/diff.sh" "$1" "$corpus" "${2:-300}" "${3:-1}"
cd "$here/../.." && T3_TEXTGEN_CORPUS=$corpus blood test pkg/text_generation --show-output 2>&1 | tail -12
