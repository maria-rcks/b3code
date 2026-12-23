#!/bin/bash
# Runs the live check in a throwaway HOME and project: run.sh OPENCODE_BINARY [STEP]. From the repo root.
set -e
binary=$1; step=${2:-}; here=$(pwd); dir=$(mktemp -d); trap 'kill $api 2>/dev/null; rm -rf "$dir"' EXIT
mkdir -p "$dir/home" "$dir/work"
cat > "$dir/work/opencode.json" <<'JSON'
{"autoupdate":false,"share":"disabled","model":"fake/fake-1","small_model":"fake/fake-1","provider":{"fake":{"npm":"@ai-sdk/openai-compatible","name":"Fake","options":{"baseURL":"http://127.0.0.1:9911/v1","apiKey":"none"},"models":{"fake-1":{"name":"Fake 1","tool_call":true,"limit":{"context":100000,"output":4096}}}}}}
JSON
git -C "$dir/work" init -q
node "$here/pkg/provider_opencode/live/fake_api.mjs" 9911 > "$dir/api.log" & api=$!
blood build provider_opencode.live.main -o "$dir/live"
blood build provider_opencode.live_host.main -o "$dir/host"
cd "$dir/work"
run() { env -i PATH="$PATH" HOME="$dir/home" "$dir/live" "$binary" "$dir/work" $1; }
# OpenCode sets up a new home and project on its first run, and may stop answering while it does.
run text > /dev/null || true
run "$step"
env -i PATH="$PATH" HOME="$dir/home" "$dir/host" "$binary" "$dir/work"
