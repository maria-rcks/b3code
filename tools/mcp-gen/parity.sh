#!/usr/bin/env bash
# In a VM with a T3 Code checkout: builds the probe, starts it beside the TypeScript rig and compares
# them. parity.sh <checkout>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../.."
blood build mcp_probe.main -o /tmp/mcp-probe >/dev/null
"$here/restart-rig.sh" "$1" 4999
[ -f /tmp/mcp-probe.pid ] && kill "$(cat /tmp/mcp-probe.pid)" 2>/dev/null && sleep 0.5
rm -rf /tmp/mcp-probe-home
/tmp/mcp-probe /tmp/mcp-probe-home 4998 rig >/tmp/mcp-probe.log 2>&1 &
echo $! >/tmp/mcp-probe.pid
trap 'kill "$(cat /tmp/mcp-probe.pid)" "$(cat /tmp/mcp-rig-4999.pid)" 2>/dev/null || true' EXIT
for _ in $(seq 50); do grep -q Listening /tmp/mcp-probe.log && break; sleep 0.1; done
node "$here/parity.mjs" http://127.0.0.1:4999/mcp http://127.0.0.1:4998/mcp
