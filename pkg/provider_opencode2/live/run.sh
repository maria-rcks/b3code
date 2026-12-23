#!/bin/bash
# The live check: a throwaway HOME, a fake model API and the real opencode binary.
# usage: pkg/provider_opencode2/live/run.sh SCRATCH_DIR   (from the repository's root)
set -e
here=$(cd "$(dirname "$0")" && pwd)
scratch=$1
port=${PORT:-18431}
rm -rf "$scratch"
mkdir -p "$scratch/home/.config/opencode" "$scratch/work"
git -C "$scratch/work" init -q
cat > "$scratch/home/.config/opencode/opencode.json" <<J
{"provider":{"fake":{"npm":"@ai-sdk/openai-compatible","name":"Fake","options":{"baseURL":"http://127.0.0.1:$port/v1","apiKey":"none"},
"models":{"fake-model":{"name":"Fake model","tool_call":true,"limit":{"context":32000,"output":4000}}}}},"model":"fake/fake-model"}
J
python3 "$here/fake/model_api.py" "$port" > "$scratch/api.log" 2>&1 &
api=$!
trap 'kill $api' EXIT
blood build provider_opencode2.live.main -o "$scratch/live"
env -i HOME="$scratch/home" PATH="$PATH" TERM=dumb timeout "${LIMIT:-90}" "$scratch/live" "$scratch/work"
