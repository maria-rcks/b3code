#!/bin/bash
# Upgrade seeded old databases with both migrators and compare. Needs ~/t3code/apps/server/mkdb.ts and ~/lab/sqlreplay.
export PATH=$HOME/.local/share/vite-plus/bin:$PATH
W=${1:-$HOME/lab/up}; D=$(cd "$(dirname "$0")" && pwd); rm -rf $W; mkdir -p $W; cd ~/t3code/apps/server
one() { n=$1; s=$2; f=$W/m$n-$s
  node mkdb.ts $f.sqlite $n >/dev/null 2>&1; python3 $D/seed_old.py $f.sqlite $s > $f.log 2>&1 || { echo "seed $n $(tail -1 $f.log)"; return; }
  cp $f.sqlite $f-ts.sqlite; cp $f.sqlite $f-bl.sqlite
  node mkdb.ts $f-ts.sqlite > $f.ts.log 2>&1; ~/lab/sqlreplay migrate $f-bl.sqlite > $f.bl.log 2>&1
  echo "from $n seed $s: $(tail -1 $f.log), blood $(tail -1 $f.bl.log | cut -c1-200) ts $(grep -o 'Migration "[^"]*" failed' $f.ts.log | head -1): $(python3 $D/same_db.py $f-ts.sqlite $f-bl.sqlite 2>&1 | tail -${L:-3})"; }
export -f one; export W D
for n in ${POINTS:-5 12 16 20 24 30 40 46 50 54 55 60 63 65 68 69 74 80 84 85 90 101 110 129}; do for s in 1 2; do echo $n $s; done; done | xargs -P 12 -L 1 bash -c 'one $0 $1' | sort -k2n
