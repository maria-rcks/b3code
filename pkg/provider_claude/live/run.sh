#!/bin/sh
# Runs live/main.blood against a real `claude`, a fake model API, fake MCP servers and a throwaway HOME.
# pkg/provider_claude/live/run.sh [PORT] (and the port after it)     (from the repository root)
set -eu
port=${1:-4599}
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d)
mkdir -p "$dir/home" "$dir/work" "$dir/base/userdata/attachments"
mkdir -p "$dir/home/.claude/skills/fork-probe"
printf -- '---\nname: fork-probe\ndescription: Works in a fork\ncontext: fork\n---\nPART_WORK in a fork: $ARGUMENTS\n' >"$dir/home/.claude/skills/fork-probe/SKILL.md"
# A 1x1 PNG for the image turn.
printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' | base64 -d >"$dir/dot.png"
blood build provider_claude.live.main -o "$dir/live"
node "$here/fake_api.mjs" "$port" "$dir/api.log" >"$dir/api.out" 2>&1 &
api=$!
node "$here/fake_mcp.mjs" http "$((port + 1))" >"$dir/mcp.out" 2>&1 &
mcp=$!
trap 'kill $api $mcp; rm -rf "${dir:?}"' EXIT
sleep 1
status=0
env -i HOME="$dir/home" PATH="$PATH" ANTHROPIC_BASE_URL="http://127.0.0.1:$port" ANTHROPIC_API_KEY=sk-fake \
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 timeout 600 "$dir/live" "$dir/work" "$dir/base" "$dir/dot.png" "$here" "$((port + 1))" || status=$?
echo "exit $status"
echo "--- what the API saw"
cat "$dir/api.log"
echo "--- MCP app pages kept"
cat "$dir"/base/userdata/attachments/*.html 2>/dev/null && echo || true
echo "--- files the tools wrote"
ls "$dir/work"
echo "--- processes left in the work folder"
for p in /proc/[0-9]*; do [ "$(readlink "$p/cwd" 2>/dev/null)" = "$dir/work" ] && tr '\0' ' ' <"$p/cmdline" && echo; done || true
exit $status
