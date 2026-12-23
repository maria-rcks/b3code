#!/usr/bin/env bash
# run.sh <directory of databases> [checkout]: builds shellproof and compares it with the TypeScript
# stores on every *.sqlite there. Run from the repository root on a machine with both toolchains.
#
# Databases come from the TypeScript tests: in the checkout's apps/server, with T3_DBDUMP_DIR=<directory> and
# NODE_OPTIONS=--require=<here>/dump.cjs, `vp test run src/orchestration-v2` leaves a copy of each one.
# `age.mjs <directory> <other>` rewrites their rows as older builds left them, and
# `many.mjs <database> <file> 3000` clones a database's thread for `shellproof --time`.
set -uo pipefail
dir=$1; checkout=${2:-$HOME/t3code}
mkdir -p "$checkout/apps/server/.shellproof"
cp tools/shellproof/oracle.ts "$checkout/apps/server/.shellproof/"
blood build shellproof.main -o "$dir/shellproof" || exit 1
for f in "$dir"/*.sqlite; do [ -f "$f.ts.jsonl" ] || echo "$f"; done | (cd "$checkout/apps/server" && xargs -r -P 6 -n 8 node .shellproof/oracle.ts)
rm -f "$dir"/*.blood.jsonl
ls "$dir"/*.sqlite | xargs -P 6 -n 8 "$dir/shellproof"
node tools/shellproof/compare.mjs "$dir"/*.sqlite
