#!/usr/bin/env bash
# run.sh <checkpointproof binary> [comparison...]: runs the comparisons against the TypeScript sources
# in $T3CODE (~/t3code), from a scratch folder that links to them. Nothing is written there.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t3code=${T3CODE:-$HOME/t3code}
bin=$(realpath "$1"); shift
work=$(mktemp -d "${PROOF_TMP:-${TMPDIR:-/tmp}}/checkpointproof-XXXXXX")
trap 'rm -rf "$work"' EXIT
ln -s "$t3code/apps/server/src" "$work/src"
ln -s "$t3code/apps/server/node_modules" "$work/node_modules"
cp "$here"/{kit,compare,scenarios,turns,speed}.ts "$work"/ 2>/dev/null
mkdir "$work/tmp"
failed=0
for name in "${@:-compare scenarios turns}"; do for one in $name; do
    TMPDIR="$work/tmp" node "$work/$one.ts" "$bin" || failed=1
done; done
exit $failed
