#!/usr/bin/env bash
# run.sh <directory of databases> [checkout]: reads every *.sqlite there with both stores and compares.
# Get databases from the TypeScript tests with keep.cjs. SEED and CASES vary the filters.
set -uo pipefail
dir=$1; checkout=${2:-$HOME/t3code}
mkdir -p "$checkout/apps/server/.recordsproof"
cp tools/recordsproof/oracle.ts "$checkout/apps/server/.recordsproof/"
blood build recordsproof.main -o "$dir/recordsproof" || exit 1
rm -f "${dir:?}"/*.jsonl
ls "$dir"/*.sqlite | (cd "$checkout/apps/server" && xargs -r -P 6 -n 8 node .recordsproof/oracle.ts)
ls "$dir"/*.sqlite | xargs -P 6 -n 8 "$dir/recordsproof"
node tools/shellproof/compare.mjs "$dir"/*.sqlite
