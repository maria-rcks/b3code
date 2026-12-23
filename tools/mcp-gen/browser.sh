#!/usr/bin/env bash
# In a VM with Chrome: the preview tools over the server's own browser. browser.sh <probe binary> [chrome]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
home=$(mktemp -d)
T3CODE_PREVIEW_BROWSER=${2:-$(command -v google-chrome || command -v chromium)} "$1" "$home" 4978 browser >"$home/log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null; wait $pid 2>/dev/null || true; cp "$home/log" /tmp/t3-auto-browser.log; rm -rf "$home"' EXIT
for _ in $(seq 50); do grep -q Listening "$home/log" && break; sleep 0.1; done
node "$here/browser.mjs" http://127.0.0.1:4978/mcp
