#!/usr/bin/env bash
# tools/textgen/corpus.sh <corpus.jsonl in the VM>: runs the corpus test there.
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
tar -C "$here" --exclude=.git --exclude=.blood -cf - . | boat ssh "$1" 'tar -C ~/work/textgen/repo -xf -'
boat ssh "$1" "cd ~/work/textgen/repo && export PATH=~/.blood/bin:\$PATH && ulimit -v 16000000 && T3_TEXTGEN_CORPUS=$1 timeout 500 blood test pkg/text_generation --show-output 2>&1 | tail -30"
