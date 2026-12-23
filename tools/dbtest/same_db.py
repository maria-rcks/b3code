"""Compare two databases with stock SQLite: integrity, schema text, every row. usage: same_db.py A B"""
import sqlite3, sys
a, b = (sqlite3.connect(f"file:{p}?mode=ro", uri=True) for p in sys.argv[1:3])
bad = 0
def say(*x):
    global bad; bad += 1
    if bad < 12: print(*[str(v)[:400] for v in x])
for n, d in (("A", a), ("B", b)):
    r = d.execute("pragma integrity_check").fetchall()
    if r != [("ok",)]: say(n, "integrity", r[:3])
schema = "select type,name,tbl_name,sql from sqlite_schema order by rowid"
x, y = a.execute(schema).fetchall(), b.execute(schema).fetchall()
if x != y: say("schema", next((p for p in zip(x, y) if p[0] != p[1]), (len(x), len(y))))
rows = 0
for t, in a.execute("select name from sqlite_schema where type='table' and sql not like 'CREATE VIRTUAL%'").fetchall():
    if "message_search" in t:
        if t.endswith("_docsize"):
            p, q = (d.execute(f"select id,sz from {t} order by id").fetchall() for d in (a, b))
            if p != q: say(t, len(p), len(q))
        continue
    cols = [r[1] for r in a.execute(f"pragma table_info(\"{t}\")") if (t, r[1]) not in (("effect_sql_migrations", "created_at"), ("orchestration_v2_projection_metadata", "updated_at"))]
    sel = ",".join(f'"{c}"' for c in cols)
    key = "" if "WITHOUT ROWID" in a.execute("select sql from sqlite_schema where name=?", (t,)).fetchone()[0].upper() else "rowid,"
    p, q = (d.execute(f'select {key}{sel} from "{t}"').fetchall() for d in (a, b))
    if not key: p.sort(key=repr); q.sort(key=repr)
    rows += len(p)
    if p != q: say(t, len(p), len(q), next(([(c, u, v) for c, u, v in zip([*(["rowid"] if key else []), *cols], m, n) if u != v] for m, n in zip(p, q) if m != n), None))
if a.execute("select 1 from sqlite_schema where name='orchestration_v2_message_search'").fetchone():
    for w in ("needle", "quoted", "resume", "overflow", "init", "lines", "why"):
        p, q = (d.execute("select rowid from orchestration_v2_message_search where orchestration_v2_message_search match ? order by rowid", (f'"{w}"',)).fetchall() for d in (a, b))
        if p != q: say("search", w, len(p), len(q))
print("DIFFERENT" if bad else "SAME", rows, "rows"); sys.exit(bool(bad))
