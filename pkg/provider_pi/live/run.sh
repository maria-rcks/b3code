#!/bin/sh
# Runs live/main.blood on this machine against a real `pi`, a fake model API and a throwaway HOME.
# pkg/provider_pi/live/run.sh [PORT]      (from the repository root)
set -eu
port=${1:-18765}
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d)
mkdir -p "$dir/home/.pi/agent" "$dir/work" "$dir/base"
cat >"$dir/home/.pi/agent/models.json" <<JSON
{ "providers": { "fake": { "baseUrl": "http://127.0.0.1:$port/v1", "api": "openai-completions", "apiKey": "none",
  "models": [ { "id": "model-one", "name": "Model One", "reasoning": true, "contextWindow": 100000, "maxTokens": 4000 } ] } } }
JSON
echo '{ "defaultProvider": "fake", "defaultModel": "model-one", "compaction": { "enabled": true, "keepRecentTokens": 1 } }' >"$dir/home/.pi/agent/settings.json"
blood build provider_pi.live.main -o "$dir/live"
node "$here/fake_model.mjs" "$port" live-token >"$dir/api.log" 2>&1 &
api=$!
trap 'kill $api; rm -rf "${dir:?}"' EXIT
sleep 1
status=0
env -i HOME="$dir/home" PATH="$PATH" "$dir/live" "$dir/work" "$dir/base" "$port" live-token || status=$?
echo "exit $status"
echo "--- what the API saw"
cat "$dir/api.log"
echo "--- processes left in the work folder"
for p in /proc/[0-9]*; do [ "$(readlink "$p/cwd" 2>/dev/null)" = "$dir/work" ] && tr '\0' ' ' <"$p/cmdline" && echo; done || true
exit $status
