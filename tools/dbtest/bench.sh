#!/bin/bash
# Same statements, same data, both engines, one after the other on an idle machine. usage: bench.sh [DB]
export PATH=$HOME/.local/share/vite-plus/bin:$PATH; D=$(cd "$(dirname "$0")" && pwd); W=~/lab/bench; mkdir -p $W
[ -f $W/base.sqlite ] || { cp ~/lab/db/final.sqlite $W/base.sqlite; python3 $D/bench_db.py $W/base.sqlite; }
python3 $D/bench_spec.py ~/lab/distinct.jsonl $W/spec.json 2>$W/spec.err || { cat $W/spec.err; exit 1; }
for r in 1 2 3; do
  rm -f $W/n.sqlite* $W/b.sqlite*; cp $W/base.sqlite $W/n.sqlite; cp $W/base.sqlite $W/b.sqlite
  node $D/bench.mjs $W/n.sqlite $W/spec.json > $W/n$r.json; ~/lab/sqlreplay bench $W/b.sqlite $W/spec.json > $W/b$r.json || cat $W/b$r.json
done
python3 - $W <<'P'
import json, sys
W = sys.argv[1]; n = [json.load(open(f"{W}/n{r}.json")) for r in (1, 2, 3)]; b = [json.load(open(f"{W}/b{r}.json")) for r in (1, 2, 3)]
print(f"{'median of 3 runs, µs':36}{'rows':>6}{'node p50':>10}{'blood p50':>10}{'blood/node':>12}{'node p95':>10}{'blood p95':>10}")
for k in n[0]:
    m = lambda x, i: sorted(r[k][i] for r in x)[1]
    flag = "" if n[0][k][2] == b[0][k][2] else f"  ROWS DIFFER {b[0][k][2]}"
    print(f"{k:36}{n[0][k][2]:>6}{m(n, 0):>10.1f}{m(b, 0):>10.1f}{m(b, 0) / m(n, 0):>11.2f}x{m(n, 1):>10.1f}{m(b, 1):>10.1f}{flag}")
P
