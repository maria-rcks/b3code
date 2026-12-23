#!/usr/bin/env bash
# Restarts the rig in the background and waits until it listens: restart-rig.sh <checkout> [port]
here=$(cd "$(dirname "$0")" && pwd)
port=${2:-4999}
[ -f /tmp/mcp-rig-$port.pid ] && kill "$(cat /tmp/mcp-rig-$port.pid)" 2>/dev/null && sleep 1
nohup "$here/run-rig.sh" "$1" "$port" >/tmp/mcp-rig-$port.log 2>&1 &
echo $! >/tmp/mcp-rig-$port.pid
for _ in $(seq 100); do
  grep -q 'Listening on' /tmp/mcp-rig-$port.log && exit 0
  sleep 0.3
done
tail -20 /tmp/mcp-rig-$port.log
exit 1
