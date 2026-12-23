#!/usr/bin/env bash
# harness/parity.sh <vm> [--only 'vcs.*'] [--candidate blood] [--out ~/parity.json]
# Compares the candidate server with the TypeScript one inside the VM.
set -euo pipefail
vm=$1; shift
args=""
for arg in "$@"; do args+=" $(printf '%q' "$arg")"; done
exec "$(dirname "$0")/run.sh" "$vm" "T3_BLOOD=${T3_BLOOD:+$(printf '%q' "$T3_BLOOD")} node parity/parity.ts$args"
