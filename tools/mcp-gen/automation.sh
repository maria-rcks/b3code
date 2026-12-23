#!/usr/bin/env bash
# In a VM with a T3 Code checkout: the automation tools of both servers over the same scripted
# browser. automation.sh <checkout> [probe binary]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
probe=${2:-/tmp/mcp-probe-auto}
[ -n "${2:-}" ] || (cd "$here/../.." && blood build --dev mcp_probe.main -o "$probe" >/dev/null)
RIG_AUTOMATION=1 "$here/restart-rig.sh" "$1" 4989
home=$(mktemp -d)
"$probe" "$home" 4988 automation >"$home/log" 2>&1 &
pid=$!
trap 'kill $pid "$(cat /tmp/mcp-rig-4989.pid)" 2>/dev/null || true; rm -rf "$home"' EXIT
for _ in $(seq 50); do grep -q Listening "$home/log" && break; sleep 0.1; done
node "$here/automation.mjs" http://127.0.0.1:4989/mcp http://127.0.0.1:5089/ http://127.0.0.1:4988/mcp http://127.0.0.1:4988/probe/browser
