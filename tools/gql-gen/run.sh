#!/usr/bin/env bash
# On a machine with a T3 Code checkout and its dependencies: tools/gql-gen/run.sh ~/t3code
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
node "$here/gen.ts" "$1" > "$here/../../pkg/forge_github/queries.blood.new"
mv "$here/../../pkg/forge_github/queries.blood.new" "$here/../../pkg/forge_github/queries.blood"
