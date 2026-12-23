#!/usr/bin/env bash
# tools/policy/diff-scrub.sh <t3code checkout> [texts] [seed]: the feedback scrubbers on generated texts.
# Exits non-zero on any difference.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); ts=$1/apps/server/src/feedback; bin=$(mktemp -d)
(cd "$here/../.." && blood build policy_oracle.main -o "$bin/oracle")
trap 'rm -rf "$bin" "$ts/zz-scrub.ts"' EXIT
cp "$here/zz-scrub.ts" "$ts/zz-scrub.ts"
(cd "$ts" && node zz-scrub.ts "$bin/oracle" "${2:-100000}" "${3:-7}")
