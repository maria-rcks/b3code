"""Fill a database stopped at an old migration with rows that exercise every later data migration.

usage: seed_old.py DB SEED"""
import json, random, sqlite3, sys, urllib.parse
db = sqlite3.connect(sys.argv[1]); rnd = random.Random(int(sys.argv[2]))
db.execute("pragma foreign_keys=off")
tables = {r[0]: r[1] for r in db.execute("select name, sql from sqlite_schema where type='table' and name not like 'sqlite_%' and name not like '%message_search%' and name<>'effect_sql_migrations'")}
def cols(t): return [(r[1], r[2].upper(), r[3], r[4], r[5]) for r in db.execute(f"pragma table_info({t})")]
def iso(s): return "2026-09-%02dT%02d:%02d:%02d.%03dZ" % (1 + s // 86400 % 27, s // 3600 % 24, s // 60 % 60, s % 60, (s * 37) % 1000)
def cite(t, c=None):
    q = [("text", t), ("start", "3"), ("end", str(3 + len(t))), ("prefix", "pre"), ("suffix", "suf")] + ([("comment", c)] if c else [])
    return "[Assistant quote](t3-citation://v1/env/thr%2F1/msg?" + urllib.parse.urlencode(q) + ")"
TEXTS = ["plain words with the needle", "Ultrathink: do it", "see [\\_\\_init\\_\\_.py](src/__init__.py) now", "r\u00e9sum\u00e9 caf\u00e9 na\u00efve \u2019quoted\u2019", cite("the quoted words", "why so?"), "a " + cite("two\nlines & more"),
         "\u304c\u3093\u3070\u3063\u3066 \u65e5\u672c\u8a9e", "x" * 6000 + " long overflow", "[a [b] c](<my file.md> \"t\") tail", "bad [Assistant quote](t3-citation://v1/x?text=1) link", "", "\u0001 control \t tab", "/compact", "\U0001F600 emoji text here"]
URLS = [("https://github.com/Owner/Repo/pull/12", "Owner/Repo", 12), ("https://gitlab.example.com:8443/g/sub/p/-/merge_requests/7", "g/sub/p", 7), ("https://forge.example.com:3000/A/B/pulls/9", "A/B", 9),
        ("https://Org.visualstudio.com/DefaultCollection/Proj/_git/Repo/pullrequest/44", "Proj/_git/Repo", 44), ("https://dev.azure.com/org/proj/_git/repo/pullrequest/5?x=1", "org/proj/_git/repo", 5), ("not a url", " Some/Repo ", 3),
        ("https://git.cafe/me/mine/pull/2/files", "me/mine", 2), ("https://bitbucket.org/t/r/pull-requests/8", "t/r", 8), ("https://github.com/Owner/Repo/pull/99", "Owner/Repo", 98)]
def payload(t, i):
    p = {"id": f"{t}:{i}", "createdAt": iso(i * 50), "updatedAt": iso(i * 50 + 9), "text": rnd.choice(TEXTS), "createdBy": rnd.choice(["user", "agent", None]), "n": i, "f": i / 3}
    if t.endswith("projection_threads"):
        p.pop("text"); u = rnd.choice(URLS)
        p.update(settledOverride=rnd.choice(["settled", None, True, False]), settledAt=rnd.choice([iso(500), None]), lineage={"relationshipToParent": rnd.choice(["subagent", None]), "parentThreadId": None, "rootThreadId": f"th{i}", "sideChat": rnd.random() < .2}, worktreePath=rnd.choice(["/a/B/", None, "C:\\x\\Y"]))
        if rnd.random() < .5: p["linkedPullRequest"] = {"projectId": "p1", "repository": u[1].strip(), "number": u[2], "url": u[0]}
    return p
def value(t, c, ty, nn, i):
    if c in ("status",) and "effect_outbox" in t: return rnd.choice(["pending", "running", "succeeded", "failed"])
    if c == "status": return rnd.choice(["pending", "running", "completed", "failed", "queued", "cancelled", "rolled_back", "waiting"])
    if c == "role": return rnd.choice(["user", "assistant"])
    if c == "streaming" or c == "is_streaming": return rnd.choice([0, 0, 0, 1])
    if c == "type": return rnd.choice(["user_message", "error", "command_execution", "reasoning", "fork", "assistant_message"])
    if c == "kind" and "activities" in t: return rnd.choice(["provider.approval.respond.failed", "approval.resolved", "user-input.requested", "tool"])
    if c == "thread_id" and "projection" in t or c == "stream_id": return f"th{i % 40}"
    if c == "project_id": return f"p{i % 12}"
    if c == "run_id": return rnd.choice([None if not nn else f"run{i}", f"run{i % 60}"])
    if c == "linked_pull_request_json":
        u = rnd.choice(URLS); return rnd.choice([None, json.dumps({"projectId": "p1", "repository": u[1], "number": u[2], "url": u[0]}), "{bad", "[]", json.dumps({"repository": "", "number": 1, "url": "x"})])
    if c in ("scripts_json", "scopes", "tags_json", "additional_scopes"): return rnd.choice(["[]", '[ { "name" : "dev\\u00e9" } ]'])
    if c in ("default_model_selection_json", "model_selection_json"): return rnd.choice([None if not nn else "{}", '{"provider":"codex","model":"gpt-5","options":{"effort":"high","fast":true}}', '{"instanceId":"codex","model":"m","options":[{"id":"a","value":"b"}]}'])
    if c == "payload_json": return json.dumps(payload(t, i), ensure_ascii=rnd.random() < .3)
    if c.endswith("_json"): return rnd.choice([None if not nn else "{}", '{"a": 1, "b": [true, null, 2.50]}'])
    if c.endswith("_at"): return iso(i * 61 % 90000) if nn or rnd.random() < .6 else None
    if "INT" in ty: return i
    return f"{c}-{i}" if nn or rnd.random() < .7 else None
def insert(t, row): db.execute(f"insert or ignore into {t} ({','.join(row)}) values ({','.join('?' * len(row))})", list(row.values()))
for t in tables:
    if t == "orchestration_events": continue
    cs = cols(t)
    for i in range(rnd.choice([30, 120])):
        row = {}
        for c, ty, nn, dflt, pk in cs:
            if pk and "INT" in ty and len([x for x in cs if x[4]]) == 1: continue
            row[c] = (f"{c}-{i}" if pk and "INT" not in ty and c not in ("thread_id",) else f"th{i}" if pk and c == "thread_id" else value(t, c, ty, nn, i))
        insert(t, row)
# first-version events: approvals, renames, and a burst of client settles with turns before it
if "orchestration_events" in tables:
    ec = {c[0] for c in cols("orchestration_events")}
    ver = {}; n = 0
    def ev(kind, stream, typ, at, p, meta="{}", actor="client"):
        global n; n += 1; ver[(kind, stream)] = ver.get((kind, stream), -1) + 1
        row = dict(event_id=f"ev{n}", aggregate_kind=kind, stream_id=stream, stream_version=ver[(kind, stream)], event_type=typ, occurred_at=at, command_id=f"c{n}", causation_event_id=None, correlation_id=f"c{n}", actor_kind=actor, payload_json=json.dumps(p), metadata_json=meta)
        insert("orchestration_events", {k: v for k, v in row.items() if k in ec})
    for p in range(12):
        ev("project", f"p{p}", "project.created", iso(p), {"projectId": f"p{p}", "title": f"T{p}", "defaultModel": rnd.choice([None, "gpt-5"]), "createdAt": iso(p)})
        if p % 3 == 0: ev("project", f"p{p}", "project.meta-updated", iso(p + 5), {"projectId": f"p{p}", "title": "Named"})
    for i in range(40):
        s = f"th{i}"; at = i * 7
        ev("thread", s, "thread.created", iso(at), {"threadId": s, "model": "gpt-5", "provider": rnd.choice(["codex", None]), "createdAt": iso(at), "modelSelection": rnd.choice([None, {"provider": "codex", "model": "m", "options": {"fast": True, "effort": "low"}}])})
        for k in range(rnd.randrange(1, 5)):
            t = f"{s}-t{k}"; b = at + 100 * k + rnd.randrange(50)
            ev("thread", s, "thread.turn-start-requested", iso(b), {"threadId": s, "createdAt": iso(b), "model": "x"})
            ev("thread", s, "thread.session-set", iso(b + 1), {"session": {"status": "running", "activeTurnId": t, "updatedAt": iso(b + 1)}})
            ev("thread", s, "thread.message-sent", iso(b + 9), {"turnId": t, "role": "assistant", "streaming": rnd.choice([True, False]), "createdAt": iso(b + 9), "updatedAt": iso(b + 12)})
            if rnd.random() < .3: ev("thread", s, "thread.turn-interrupt-requested", iso(b + 14), {"turnId": t, "createdAt": iso(b + 14)})
            if rnd.random() < .5: ev("thread", s, "thread.turn-diff-completed", iso(b + 15), {"turnId": t, "completedAt": iso(b + 15), "checkpointTurnCount": k})
            ev("thread", s, "thread.session-set", iso(b + 20), {"session": {"status": rnd.choice(["ready", "error", "stopped", "interrupted"]), "activeTurnId": None, "updatedAt": iso(b + 20)}})
            if rnd.random() < .2: ev("thread", s, "thread.reverted", iso(b + 21), {"turnCount": max(k - 1, 0)})
        ev("thread", s, "thread.approval-response-requested", iso(at + 30), {"requestId": f"request_id-{i}", "decision": rnd.choice(["accept", "decline", "zzz"])})
    for i in range(25):
        at = iso(80000 + i); s = f"th{i}"
        ev("thread", s, "thread.settled", at, {"threadId": s, "settledAt": at}, json.dumps({"origin": {"appVersion": "0.0.36"}}))
        if "settled_at" in {c[0] for c in cols("projection_threads")}: db.execute("update projection_threads set settled_override='settled', settled_at=? where thread_id=?", (at, s))
        if "orchestration_v2_projection_threads" in tables: db.execute("update orchestration_v2_projection_threads set payload_json=json_set(payload_json,'$.settledOverride','settled','$.settledAt',?) where thread_id=?", (at, s))
db.commit(); db.execute("pragma wal_checkpoint(truncate)")
print(sum(db.execute(f"select count(*) from {t}").fetchone()[0] for t in tables), "rows")
