#!/usr/bin/env bash
# tools/policy/diff.sh <t3code checkout> [rounds]: builds policy_oracle and compares it with the
# TypeScript policy code on a generated corpus. Exits non-zero on any difference.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); ts=$1/apps/server/src/policy; bin=$(mktemp -d)
(cd "$here/../.." && blood build policy_oracle.main -o "$bin/oracle")
trap 'rm -rf "$bin" "$ts"/zz-{diff,cases,describe}.ts' EXIT
cp "$here/zz-diff.ts" "$ts/zz-diff.ts"; cp "$here/cases.ts" "$ts/zz-cases.ts"
# `describePolicy` is private to the command; take it as it stands.
{ echo 'import * as Effect from "effect/Effect"; import * as ManagedPolicy from "./ManagedPolicy.ts";'
  sed -n '/^const describePolicy = (/,/^};/p' "$1/apps/server/src/cli/policy.ts" | sed '1s/.*/export const describePolicyForDiff = (/'
} > "$ts/zz-describe.ts"
(cd "$ts" && node zz-diff.ts "$bin/oracle" "${2:-300}")
