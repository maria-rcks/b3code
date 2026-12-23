#!/usr/bin/env bash
# Starts the TypeScript MCP server rig from a T3 Code checkout: run-rig.sh <checkout> [port]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1
mkdir -p "$checkout/apps/server/src/__mcprig__"
cp "$here/rig.ts" "$here/automation.ts" "$checkout/apps/server/src/__mcprig__/"
cd "$checkout/apps/server"
RIG_PORT=${2:-4999} exec node src/__mcprig__/rig.ts
