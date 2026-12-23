#!/bin/sh
# cursor/run.sh <server> [out.json]: runs/cursor.ts in a network of its own that has only loopback, so
# neither server can reach Cursor. Needs sudo. The Blood server installs the SDK from the npm cache
# (NPM_CACHE, default ~/.npm), which `npm ci` with the pinned lockfile must have filled once.
cd "$(dirname "$0")/.." || exit 1
exec sudo -n unshare -n sh -c 'ip link set lo up; exec sudo -n -u "$0" env "PATH=$1" "HOME=$2" "XDG_RUNTIME_DIR=/run/user/$3" \
  "T3_BLOOD=$4" "SDK_DIR=$5" "ONLY=$6" "npm_config_cache=$7" npm_config_offline=true node runs/cursor.ts "$8" "$9"' \
  "$(id -un)" "$PATH" "$HOME" "$(id -u)" "${T3_BLOOD:-t3-blood}" "${SDK_DIR:-}" "${ONLY:-}" "${NPM_CACHE:-$HOME/.npm}" "$1" "${2:-}"
