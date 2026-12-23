#!/bin/bash
# Blood and node:sqlite write one file at the same time while three readers check every snapshot. usage: both.sh SECONDS(<9) [PAUSE_MS]
export PATH=$HOME/.local/share/vite-plus/bin:$PATH; D=$(cd "$(dirname "$0")" && pwd); W=~/lab/both; rm -rf $W; mkdir -p $W; F=$W/a.sqlite; R=~/lab/sqlreplay
$R torture $F ${2:-0} > $W/b1 2> $W/e1 & P1=$!; sleep 1
node $D/torture.mjs $F ${2:-0} > $W/n1 2> $W/e2 & P2=$!; $R torture $F ${2:-0} > $W/b2 2> $W/e3 & P3=$!; node $D/torture.mjs $F ${2:-0} > $W/n2 2> $W/e4 & P4=$!
for i in 1 2 3; do $R watch $F 2> $W/w$i & Q="$Q $!"; done; sleep $1
kill -9 $P1 $P2 $P3 $P4; wait $Q; cat $W/w? $W/e?
python3 - $W <<'P'
import sys, sqlite3; W = sys.argv[1]; whole = lambda f: [int(x) for x in open(f"{W}/{f}").read().split("\n")[:-1]]
g = {f: whole(f) for f in ("b1", "b2", "n1", "n2")}; got = sorted(sum(g.values(), [])); d = sqlite3.connect(f"{W}/a.sqlite")
rows = [r[0] for r in d.execute("SELECT n FROM torture ORDER BY n")]
print("transactions", {k: len(v) for k, v in g.items()}, "| reported twice", len(got) - len(set(got)), "| reported but missing", len(set(got) - set(rows)), "| gaps", rows != list(range(1, len(rows) + 1)))
print("stock integrity_check", d.execute("PRAGMA integrity_check").fetchall())
P
