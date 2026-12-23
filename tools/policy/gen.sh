#!/usr/bin/env bash
# tools/policy/gen.sh <t3code checkout>: rewrites pkg/policy/tables.blood and pkg/feedback/tables.blood.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$here/../..; dir=$1/apps/server/src/policy
cp "$here/tables.ts" "$dir/zz-tables.ts"; trap 'rm -f "$dir/zz-tables.ts"' EXIT
(cd "$dir" && node zz-tables.ts policy) > "$root/pkg/policy/tables.blood"
(cd "$dir" && node zz-tables.ts feedback) > "$root/pkg/feedback/tables.blood"
