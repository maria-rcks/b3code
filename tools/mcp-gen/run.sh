#!/usr/bin/env bash
# Regenerates pkg/mcp's catalog from a T3 Code checkout with dependencies installed:
#   tools/mcp-gen/run.sh ~/t3code
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1
port=${2:-4999}
"$here/restart-rig.sh" "$checkout" "$port"
trap 'kill "$(cat /tmp/mcp-rig-$port.pid)" 2>/dev/null || true' EXIT
cp "$here/meta.ts" "$checkout/apps/server/src/__mcprig__/meta.ts"
(cd "$checkout/apps/server" && node src/__mcprig__/meta.ts) >/tmp/mcp-meta.json
node "$here/gen.mjs" "http://127.0.0.1:$port/mcp" /tmp/mcp-meta.json "$here/../../pkg/mcp"
