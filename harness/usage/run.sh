#!/usr/bin/env bash
# harness/usage/run.sh <vm> <args of compare.ts...>
# Runs compare.ts in a network of its own where GitHub and Cursor are fakes on this machine, so no
# request can leave. Needs sudo in the VM. T3_BLOOD names the server's binary there.
set -euo pipefail
vm=$1; shift
here=$(cd "$(dirname "$0")/.." && pwd)
dir='$HOME/t3code/scripts/.blood-harness-usage'
tar -C "$here" -czf - lib usage | boat ssh "$vm" "rm -rf $dir && mkdir -p $dir && tar -xzf - -C $dir"
args=""
for arg in "$@"; do args+=" $(printf '%q' "$arg")"; done
boat ssh "$vm" "export PATH=\$HOME/.local/share/vite-plus/bin:\$HOME/.blood/bin:\$PATH T3_BLOOD=${T3_BLOOD:-t3-blood}; cd $dir && bash usage/inside.sh$args"
