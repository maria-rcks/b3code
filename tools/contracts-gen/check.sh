#!/bin/sh
# check, test and lint pkg/contracts, and build the round-trip binary, in a scratch workspace
# (the binary is not a member of the repo's workspace).
#   tools/contracts-gen/check.sh [out dir]
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
PATH="$HOME/.blood/bin:$PATH"
work=${1:-$HOME/contracts-work}
mkdir -p "$work/pkg"
rm -rf "$work/pkg/contracts" "$work/pkg/contracts_roundtrip"
cp -r "$repo/pkg/contracts" "$work/pkg/contracts"
cp -r "$repo/tools/contracts-gen/roundtrip" "$work/pkg/contracts_roundtrip"
printf 'Workspace { members: ["pkg/*"] }\n' > "$work/workspace.blood"
cd "$work"
[ -f package.lock ] || blood pkg lock
blood check
blood test contracts
blood lint pkg/contracts pkg/contracts_roundtrip | grep -v ': advice ' || true
blood build contracts_roundtrip.main -o "$work/roundtrip"
