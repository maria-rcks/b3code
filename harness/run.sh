#!/usr/bin/env bash
# harness/run.sh <vm> <command...>: copies this directory into the VM's checkout and runs there.
# Set HARNESS_COPY to a name of your own when several people share a VM.
set -euo pipefail
vm=$1; shift
here=$(cd "$(dirname "$0")" && pwd)
copy="t3code/scripts/.blood-harness${HARNESS_COPY:+-$HARNESS_COPY}"
tar -C "$here" --exclude=baseline -czf - . |
  boat ssh "$vm" "rm -rf ~/$copy && mkdir -p ~/$copy && tar -xzf - -C ~/$copy"
# The fake GitHub answers from the result shapes of the queries the server sends.
boat ssh "$vm" 'cat > ~/t3code/scripts/.blood-harness/mcp-forge/queries.blood' < "$here/../pkg/forge_github/queries.blood"
boat ssh "$vm" "export PATH=\$HOME/.local/share/vite-plus/bin:\$HOME/.blood/bin:\$PATH; cd ~/$copy && $*"
