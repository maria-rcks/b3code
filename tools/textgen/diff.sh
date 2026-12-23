#!/usr/bin/env bash
# tools/textgen/diff.sh <t3code checkout> <out.jsonl> [cases per function] [seed]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$1" && pwd)
out=$(realpath -m "$2")
work=$checkout/apps/server/scripts/textgen-diff
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cp "$here/diff.ts" "$work/"
cd "$checkout/apps/server" && node scripts/textgen-diff/diff.ts "$out" "${3:-300}" "${4:-1}"
