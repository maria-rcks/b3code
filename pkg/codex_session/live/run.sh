#!/bin/sh
# The Codex adapter against a real, signed-out `codex` and a fake Responses API, in a throwaway home.
# pkg/codex_session/live/run.sh [CODEX]     (from the repository root)
set -eu
codex=${1:-codex}
dir=$(mktemp -d)
trap 'rm -rf "${dir:?}"' EXIT
blood build codex_session.live.main -o "$dir/live"
"$codex" --version
status=0
HOME="$dir" timeout 300 node "$(dirname "$0")/drive.mjs" "$dir/live" "$(command -v "$codex")" "$dir" || status=$?
echo "exit $status"
exit $status
