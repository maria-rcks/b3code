"""Write the benchmark: real server statements with parameters for bench_db.py's data. usage: bench_spec.py DISTINCT.jsonl OUT.json"""
import json, re, sys
L = [json.loads(l) for l in open(sys.argv[1])]
def find(*must, no=()):
    c = [e for e in L if all(m in e["key"] for m in must) and not any(x in e["key"] for x in no)]
    assert c, must
    return max(c, key=lambda e: e["n"])
P = "orchestration_v2_projection_"; out = []
def add(name, e, p, n=200):
    sql = e if isinstance(e, str) else e["sql"]
    assert sql.count("?") == len(p), (name, sql.count("?"), len(p), sql)
    out.append({"name": name, "stmts": [[sql, p]], "n": n})
def remap(e, v="thread:17", r="thread:17:run:1"):
    o = []
    for p in e["p"]:
        o.append(p if not isinstance(p, str) or re.match(r"^\d{4}-|^[a-z_]{1,14}$|^$", p) else json.dumps([v]) if p.startswith("[") else r if re.search(r"run:|attempt|turn-item|item:|message", p) else v)
    return o
add("thread by id", find("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ? LIMIT 1"), ["thread:17"], 5000)
add("runs of a thread", find("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal ASC"), ["thread:17"], 3000)
add("messages of a thread", find("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC"), ["thread:17"], 1000)
add("nodes of the long thread", find("FROM orchestration_v2_projection_nodes AS node WHERE node.thread_id = ? ORDER BY COALESCE(node.started_at, ''), node.node_id ASC"), ["thread:0"], 20)
add("item page, long thread", f"SELECT turn_item_id, payload_json FROM {P}turn_items WHERE thread_id = ? AND ordinal < ? ORDER BY ordinal DESC, turn_item_id DESC LIMIT 60", ["thread:0", 3000], 1000)
add("item count, long thread", f"SELECT COUNT(*) AS count FROM {P}turn_items WHERE thread_id = ?", ["thread:0"], 300)
shell = [e for e in L if e["key"].startswith("SELECT t.thread_id, t.payload_json, t.fork_run_ids_json")]
e = max(shell, key=lambda e: (e["n"], len(e["key"])))
add("shell rows", e, remap(e), 60)
act = find("AS relationship_to_parent", "AS pin_order_key"); add("active shell index", act, remap(act), 60)
win = [e for e in L if e["key"].startswith("WITH eligible AS NOT MATERIALIZED")]
e = max(win, key=lambda e: e["n"]); p = remap(e, "thread:0"); add("item window, long thread", e, p, 20)
pend = find("INDEXED BY orchestration_v2_projection_turn_items_shell_pending_idx", "UNION ALL"); add("pending items", pend, remap(pend), 300)
ob = find("SELECT MIN(candidate.available_at) AS available_at"); add("next effect", ob, remap(ob), 2000)
add("search", "SELECT messages.message_id, messages.thread_id FROM orchestration_v2_message_search INNER JOIN orchestration_v2_projection_messages AS messages ON messages.rowid = orchestration_v2_message_search.rowid WHERE orchestration_v2_message_search MATCH ? ORDER BY orchestration_v2_message_search.rowid DESC LIMIT 50", ['"needle migration"'], 20)
add("event catch-up", f"SELECT sequence, event_id, payload_json FROM orchestration_events WHERE sequence > ? AND application_event_version = 2 ORDER BY sequence ASC LIMIT 200", [2000], 300)
ev = find("INSERT INTO orchestration_events ( event_id, aggregate_kind", "RETURNING sequence", "'thread'")
it = find("INSERT INTO orchestration_v2_projection_turn_items ( turn_item_id", "ON CONFLICT")
th = find("UPDATE orchestration_v2_projection_threads SET updated_at = ?, payload_json = json_set")
ms = find("INSERT INTO orchestration_v2_projection_messages (", "ON CONFLICT")
big = json.dumps({"text": "x" * 900})
def fill(e, sub): return [sub.get(i, p) for i, p in enumerate(e["p"])]
print(ev["key"][-420:], ev["p"], it["key"][:260], it["p"], ms["key"][:200], ms["p"], sep="\n", file=sys.stderr)
out.append({"name": "commit: one small update", "stmts": [["BEGIN IMMEDIATE", []], [th["sql"], ["$ISO", "$ISO", "thread:17"]], ["COMMIT", []]], "n": 1500})
evp = list(ev["p"]); evp[0] = "bench:$N"; evp[1] = evp[2] = "thread:17"
for i, v in enumerate(evp):
    if isinstance(v, str) and v.startswith("{") and i < len(evp) - 1: evp[i] = big
itp = list(it["p"]); itp[0] = "bench-item:$N"; itp[1] = "thread:17"; itp[2] = "thread:17:run:1"
itp = [big if isinstance(v, str) and v.startswith("{") else v for v in itp]
out.append({"name": "event append", "stmts": [["BEGIN IMMEDIATE", []], [ev["sql"], evp], [it["sql"], itp], [th["sql"], ["$ISO", "$ISO", "thread:17"]], ["COMMIT", []]], "n": 1500})
msp = list(ms["p"]); msp[0] = "bench-msg:$N"; msp[1] = "thread:17"
msp = [json.dumps({"text": "the needle in message $N " * 12, "createdBy": "user"}) if isinstance(v, str) and v.startswith("{") else v for v in msp]
out.append({"name": "message append, indexed for search", "stmts": [["BEGIN IMMEDIATE", []], [ms["sql"], msp], ["COMMIT", []]], "n": 1000})
json.dump(out, open(sys.argv[2], "w"))
