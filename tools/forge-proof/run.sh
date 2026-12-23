#!/bin/sh
# tools/forge-proof/run.sh <host> <t3code checkout> [--only name]   (host: a directory here)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
host=$1; checkout=$2; shift 2
pkg=$(node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8");console.log(s.match(new RegExp("\\b"+process.argv[2]+": \"([^\"]+)\""))[1])' "$here/run.mjs" "$host")
cp "$here/ts/kit.ts" "$checkout/packages/$pkg/forge-proof-kit.ts"
cp "$here/ts/serve.ts" "$checkout/packages/$pkg/forge-proof-serve.ts"
cp "$here/ts/git.ts" "$checkout/packages/$pkg/forge-proof-git.ts"
cp "$here/ts/host.ts" "$checkout/packages/$pkg/forge-proof-host.ts"
cp "$here/hosts/$host/driver.ts" "$checkout/packages/$pkg/forge-proof.ts"
# A package without the Node platform of its own borrows the testing package's.
node_effect="$checkout/packages/$pkg/node_modules/@effect"
[ -e "$node_effect/platform-node" ] || { mkdir -p "$node_effect"; ln -s "$checkout/packages/source-control-testing/node_modules/@effect/platform-node" "$node_effect/platform-node"; }
# A host whose cases hold large generated answers keeps their generator instead of cases.json.
[ ! -f "$here/hosts/$host/gen-cases.mjs" ] || node "$here/hosts/$host/gen-cases.mjs" > "$here/hosts/$host/cases.json"
(cd "$here/../.." && blood build "proof_$host.main" -o "/tmp/forge-proof-$host") >&2
cases="$here/hosts/$host/cases.json"
# Cases may be written by a script instead: cases.mjs prints them.
if [ -f "$here/hosts/$host/cases.mjs" ]; then
  cases="/tmp/forge-proof-$host.cases.json"
  node "$here/hosts/$host/cases.mjs" > "$cases"
fi
node "$here/run.mjs" "$host" "$cases" "$checkout" "/tmp/forge-proof-$host" "$@"
