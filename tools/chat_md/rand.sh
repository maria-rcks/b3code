#!/usr/bin/env bash
# rand.sh <n> <seed> <modes>
cd ~/tmp-orch-search-md/ws
export PATH=$HOME/.blood/bin:$HOME/.local/share/vite-plus/bin:$PATH
f=../r$2.$3
node tools/chat_md/corpus.mjs ~/t3code ../spec $f.bin random $1 $2 | sed 's/^/corpus: /'
node tools/chat_md/oracle.mjs ~/t3code $f.bin $f.want.bin $3
../cmp $f.bin $f.want.bin $3 | cut -c1-700
rm -f $f.bin $f.want.bin
