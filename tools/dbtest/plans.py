"""Compare access paths with stock SQLite for every recorded statement. usage: plans.py DB DISTINCT.jsonl [show]"""
import collections, json, re, sqlite3, subprocess, sys, tempfile, os
dbp, dist = sys.argv[1:3]; show = int(sys.argv[3]) if len(sys.argv) > 3 else 15
L = [json.loads(l) for l in open(dist)]
shape = lambda k: re.sub(r"'(?:[^']|'')*'", "'s'", re.sub(r"\b\d+\b", "0", k))
seen = {}
for e in L:
    if e["key"].startswith(("SELECT", "WITH", "UPDATE", "DELETE", "--")): seen.setdefault(shape(e["key"]), e)
c = sqlite3.connect(dbp)
def paths(rows):
    out = collections.Counter()
    for d in rows:
        m = re.match(r"(SEARCH|SCAN) (\w+)(?: USING (?:COVERING )?(?:INDEX (\w+)|(INTEGER PRIMARY KEY|PRIMARY KEY)))?(?: \((.*)\))?", d)
        if m and not d.startswith("SCAN CONSTANT"): out[(m[1], m[3] or m[4] or "-")] += 1
    return out
todo = []
node = "/tmp/plan_in.json"
for e in seen.values(): todo.append(e["sql"])
json.dump([dbp, todo], open(node, "w"))
js = """const {DatabaseSync}=require('node:sqlite');const [p,q]=JSON.parse(require('fs').readFileSync('/tmp/plan_in.json'));const d=new DatabaseSync(p);console.log(JSON.stringify(q.map(s=>{try{const st=d.prepare('EXPLAIN QUERY PLAN '+s);return st.all(...Array((s.match(/\\?/g)||[]).length).fill(null)).map(r=>r.detail)}catch(e){return 'ERR '+e.message}})))"""
stock = json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True).stdout)
mine = json.loads(subprocess.run([os.path.expanduser("~/lab/sqlreplay"), "plans", dbp, node], capture_output=True, text=True).stdout)
same = worse = other = skip = 0; res = []
for s, a, b in zip(todo, stock, mine):
    if isinstance(a, str): skip += 1; continue
    if isinstance(b, str): res.append((0, "ERROR " + b, s, a, b)); continue
    pa, pb = paths(a), paths(b)
    big = lambda p: sum(n for (k, i), n in p.items() if k == "SCAN" and i != "-" ) + sum(n for (k, i), n in p.items() if k == "SCAN" and i == "-")
    ta = sum(1 for d in a if re.match(r"SCAN (?!CONSTANT|\(|subquery|json|\w+ VIRTUAL)", d)); tb = sum(1 for d in b if d.startswith("SCAN") and "subquery" not in d)
    if pa == pb: same += 1
    elif tb > ta: worse += 1; res.append((1, "MORE SCANS", s, a, b))
    else: other += 1; res.append((2, "different", s, a, b))
print(f"{same} same paths, {other} different without more scans, {worse} with more scans, {sum(r[0]==0 for r in res)} errors, {skip} not preparable here")
for k, t, s, a, b in sorted(res, key=lambda r: (r[0], len(r[2])))[:show]:
    print("\n##", t, " ".join(s.split())[:900]); print("  stock", a); print("  blood", b)
