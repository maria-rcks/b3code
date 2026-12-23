"""Swap engines in the middle of real workloads and compare with node:sqlite alone.

usage: mixed.py WORK LIMIT TRACE...   splits every in-memory database of a trace at transaction boundaries"""
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
work, limit = sys.argv[1], int(sys.argv[2]); here = os.path.dirname(os.path.abspath(__file__)); os.makedirs(work, exist_ok=True)
jobs = []
for t in sys.argv[3:]:
    dbs = {}
    for l in open(t):
        k = l[5:l.index(",")]; dbs.setdefault(k, []).append(l)
    for k, ls in dbs.items():
        if '"file":null' not in ls[0] or not (600 < len(ls)): continue
        depth, cuts = 0, []
        for i, l in enumerate(ls):
            if '"sql":"BEGIN' in l and '"err"' not in l: depth = 1
            elif '"sql":"COMMIT' in l or '"sql":"ROLLBACK"' in l: depth = 0; cuts.append(i + 1)
        if any("CREATE TEMP" in l or "sqlite_stat1 " in l or "printf" in l for l in ls) or len(cuts) < 8: continue
        jobs.append((f"{os.path.basename(t)[:-6]}-{k}", ls, cuts))
jobs = jobs[:limit]
def sh(*a):
    r = subprocess.run(a, capture_output=True, text=True); return r.returncode, (r.stdout + r.stderr).strip()
def one(j):
    name, ls, cuts = j; d = f"{work}/{name}"; os.makedirs(d, exist_ok=True)
    parts = 6; at = [0] + [cuts[len(cuts) * p // parts] for p in range(1, parts)] + [len(ls)]
    files = []
    for p in range(parts):
        f = f"{d}/c{p}.jsonl"; files.append(f)
        with open(f, "w") as o:
            if p: o.write('{"d":0,"op":"open","file":null}\n')
            o.writelines(ls[at[p]:at[p + 1]])
    node = ["node", f"{here}/apply.mjs"]; blood = [os.path.expanduser("~/lab/sqlreplay"), "apply"]
    out = [sh(*node, f"{d}/ts.sqlite", *files), sh(*blood, f"{d}/blood.sqlite", *files)]
    for p, f in enumerate(files): out.append(sh(*(blood if p % 2 else node), f"{d}/mixed.sqlite", f))
    errs = [o for c, o in out if c or not o.endswith("0 mismatches")]
    a = sh("python3", f"{here}/same_db.py", f"{d}/ts.sqlite", f"{d}/blood.sqlite"); b = sh("python3", f"{here}/same_db.py", f"{d}/ts.sqlite", f"{d}/mixed.sqlite")
    ok = not errs and a[0] == 0 and b[0] == 0
    if ok: subprocess.run(["rm", "-r", d])
    return ok, name, len(ls), errs[:2], a[1][-500:] if a[0] else "", b[1][-500:] if b[0] else ""
with ThreadPoolExecutor(14) as ex: res = list(ex.map(one, jobs))
for r in res:
    if not r[0]: print(r)
print(f"{sum(r[0] for r in res)} of {len(res)} workloads identical, {sum(r[2] for r in res)} statements each way")
