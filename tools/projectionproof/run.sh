#!/usr/bin/env bash
# run.sh <directory of databases> [checkout]: replays every event log there through ProjectionStore.apply
# and through apply_event, each into an empty database, and compares every projection row. The tests'
# own final rows are no reference: some tests change rows without an event.
# Get databases from the TypeScript tests with ../recordsproof/keep.cjs.
set -uo pipefail
dir=$1; checkout=${2:-$HOME/t3code}
blood build projectionproof.main -o "$dir/projectionproof" || exit 1
rm -f "${dir:?}"/*.replayed* "${dir:?}"/*.expected*
# The event types no test leaves behind.
rm -f "$dir/missing.sqlite"
for f in "$dir"/*.sqlite; do node tools/projectionproof/missing.mjs "$f" "$dir/missing.sqlite" 2>/dev/null && break; done
mkdir -p "$checkout/apps/server/.projectionproof"
cp tools/projectionproof/oracle.ts "$checkout/apps/server/.projectionproof/"
ls "$dir"/*.sqlite | (cd "$checkout/apps/server" && xargs -r -P 6 -n 8 node .projectionproof/oracle.ts)
ls "$dir"/*.sqlite | xargs -P 6 -n 8 "$dir/projectionproof"
node tools/projectionproof/compare.mjs "$dir"/*.sqlite
