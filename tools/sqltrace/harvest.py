"""Collapse trace files into distinct statements. usage: harvest.py TRACE_DIR OUT.jsonl"""
import glob, json, re, sys, collections
out = {}
ops = collections.Counter()
for path in sorted(glob.glob(sys.argv[1] + "/*.jsonl")):
    for line in open(path, encoding="utf-8", errors="surrogatepass"):
        try: r = json.loads(line)
        except ValueError: continue
        ops[r["op"]] += 1
        if "sql" not in r: continue
        sql = r["sql"]
        key = re.sub(r"\s+", " ", re.sub(r"(\(\s*\?(?:\s*,\s*\?)*\s*\))(?:\s*,\s*\(\s*\?(?:\s*,\s*\?)*\s*\))+", r"\1", sql))
        key = re.sub(r"\?(?:\s*,\s*\?)+", "?*", key).strip()
        key = re.sub(r"effect_sql_\d+", "effect_sql_N", key)
        e = out.get(key)
        if e is None: e = out[key] = {"key": key, "sql": sql, "n": 0, "rows": 0, "err": 0, "p": r.get("p", [])}
        e["n"] += 1; e["rows"] += len(r.get("rows", [])); e["err"] += "err" in r
        if "err" in r: e.setdefault("errs", []); e["errs"] = list({*e["errs"], r["err"]["m"]})[:4]
with open(sys.argv[2], "w") as f:
    for e in sorted(out.values(), key=lambda e: -e["n"]): f.write(json.dumps(e) + "\n")
print(len(out), "distinct", dict(ops))
