#!/usr/bin/env bash
# From the authoring machine: push this checkout to the VM and run a command in it.
#   tools/mcp-gen/vm.sh <vm> '<command>'
root=$(cd "$(dirname "$0")/../.." && pwd)
# A push adds and overwrites but never removes, so files deleted here would linger there.
dir=$(basename "$root")
boat ssh "$1" "cd \"\$HOME/w/$dir\" 2>/dev/null && find pkg tools vendor agentproc -name '*.blood' -delete" >/dev/null
boat push "$1" "$root" --to "/home/user/w/$dir" >/dev/null || exit 1
exec boat ssh "$1" "export PATH=\$HOME/.blood/bin:\$HOME/.local/share/vite-plus/bin:\$PATH; cd ~/w/$dir; $2"
