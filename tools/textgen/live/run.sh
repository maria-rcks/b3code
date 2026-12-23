#!/usr/bin/env bash
# Runs inside the VM from the repository root: tools/textgen/live/run.sh <t3code checkout>
# Text generation through the real claude CLI against a fake API, TypeScript and Blood.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
checkout=$(cd "$1" && pwd)
export PATH=$HOME/.blood/bin:$HOME/.local/share/vite-plus/bin:$PATH
(cd "$repo" && blood build text_generation.live.main -o /tmp/textgen-live >/dev/null)
dir=/tmp/textgen-e2e
rm -rf "$dir" /tmp/textgen-ts /tmp/textgen-blood
work=$checkout/apps/server/scripts/textgen-live
mkdir -p "$work"
cp "$here/ts.ts" "$here/api.ts" "$work/"
api=
trap '[ -n "$api" ] && kill "$api" 2>/dev/null; rm -rf "$work"' EXIT
claude=$(command -v claude)
side() { # name command...
  local name=$1; shift
  rm -rf "$dir"; mkdir -p "$dir/home" "$dir/work" "$dir/base/userdata/attachments"
  git -C "$dir/work" init -q
  printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' | base64 -d >"$dir/dot.png"
  node "$here/cases.mjs" "$dir/cases.json"
  cp "$here/claude.sh" "$dir/claude"; cp "$here/codex.sh" "$dir/codex"
  node "$here/fake.mjs" "$dir" & api=$!
  while [ ! -s "$dir/port" ]; do sleep 0.1; done
  env -i HOME="$dir/home" PATH="$PATH" TMPDIR=/tmp TEXTGEN_DIR="$dir" TEXTGEN_CLAUDE="$claude" \
    ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$dir/port")" ANTHROPIC_API_KEY=sk-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    timeout 600 "$@"
  kill "$api"; wait "$api" 2>/dev/null || true; api=
  sed "s/127\.0\.0\.1:$(cat "$dir/port")/127.0.0.1:PORT/g" -i "$dir"/*.jsonl
  cp -r "$dir" "/tmp/textgen-$name"
}
# The fake's port differs per side; nothing the CLI sends names it.
side ts bash -c "cd '$checkout/apps/server' && node scripts/textgen-live/ts.ts"
side blood /tmp/textgen-live "$dir"
node "$here/compare.mjs" /tmp/textgen-ts /tmp/textgen-blood "$dir"

apis() { # name command...
  local name=$1; shift
  rm -rf "$dir"; mkdir -p "$dir/work" "$dir/base"
  node "$here/api.mjs" serve "$dir" & api=$!
  while [ ! -s "$dir/port" ]; do sleep 0.1; done
  node "$here/api.mjs" write "$dir"
  env -i HOME="$dir" PATH="$PATH" TEXTGEN_DIR="$dir" timeout 200 "$@"
  kill "$api"; wait "$api" 2>/dev/null || true; api=
  sed "s/127\.0\.0\.1:$(cat "$dir/port")/127.0.0.1:PORT/g" -i "$dir"/*.json*
  rm -rf "/tmp/textgen-api-$name"; cp -r "$dir" "/tmp/textgen-api-$name"
}
apis ts bash -c "cd '$checkout/apps/server' && node scripts/textgen-live/api.ts"
apis blood /tmp/textgen-live "$dir" api
node "$here/api.mjs" compare /tmp/textgen-api-ts /tmp/textgen-api-blood
