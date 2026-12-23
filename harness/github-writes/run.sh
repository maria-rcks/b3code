#!/usr/bin/env bash
# harness/github-writes/run.sh <vm> [--only issues,pulls,source] [--verbose]
# Runs in a network namespace with nothing but loopback, so no request can reach the real GitHub.
set -euo pipefail
vm=$1; shift
here=$(cd "$(dirname "$0")/.." && pwd)
dir=scripts/.blood-harness-github-writes
tar -C "$here" --exclude=baseline -czf - . | boat ssh "$vm" "rm -rf ~/t3code/$dir && mkdir -p ~/t3code/$dir && tar -xzf - -C ~/t3code/$dir"
args=""
for arg in "$@"; do args+=" $(printf '%q' "$arg")"; done
boat ssh "$vm" "export PATH=\$HOME/.local/share/vite-plus/bin:\$HOME/.blood/bin:\$PATH; cd ~/t3code/$dir && ${T3_BLOOD:+T3_BLOOD=$(printf '%q' "$T3_BLOOD")} unshare -rn sh -c 'ip link set lo up && exec node github-writes/run.ts$args'"
