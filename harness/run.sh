#!/usr/bin/env bash
# harness/run.sh <vm> <command...>: copies this directory into the VM's checkout and runs there.
set -euo pipefail
vm=$1; shift
here=$(cd "$(dirname "$0")" && pwd)
tar -C "$here" --exclude=baseline -czf - . |
  boat ssh "$vm" 'rm -rf ~/t3code/scripts/.blood-harness && mkdir -p ~/t3code/scripts/.blood-harness && tar -xzf - -C ~/t3code/scripts/.blood-harness'
boat ssh "$vm" "export PATH=\$HOME/.local/share/vite-plus/bin:\$HOME/.blood/bin:\$PATH; cd ~/t3code/scripts/.blood-harness && $*"
