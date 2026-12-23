#!/usr/bin/env bash
# tools/textgen/run.sh <t3code checkout with deps> [out file]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$1" && pwd)
out=$(realpath -m "${2:-$here/../../pkg/text_generation/prompts_gen.blood}")
work=$checkout/apps/server/scripts/textgen-tmp
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cp "$here/extract.ts" "$work/"
cd "$checkout/apps/server" && node "scripts/textgen-tmp/extract.ts" "$out"
