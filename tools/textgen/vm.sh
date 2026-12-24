#!/usr/bin/env bash
# Runs a blood command on the VM in this checkout: tools/textgen/vm.sh <vm> check pkg/text_generation
set -euo pipefail
vm=$1
shift
here=$(cd "$(dirname "$0")/../.." && pwd)
tar -C "$here" --exclude=.git --exclude=.blood -cf - . | boat ssh "$vm" 'mkdir -p ~/work/textgen/repo && tar -C ~/work/textgen/repo -xf -'
boat ssh "$vm" "cd ~/work/textgen/repo && export PATH=~/.blood/bin:\$PATH && ulimit -v 16000000 && { [ -f .locked ] || { blood pkg lock && blood pkg fetch && touch .locked; }; } >/dev/null && timeout 500 blood $*"
