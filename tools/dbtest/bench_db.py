"""Fill a migrated database with a realistic server's worth of rows. usage: bench_db.py DB [THREADS]"""
import json, random, sqlite3, sys
db = sqlite3.connect(sys.argv[1]); T = int(sys.argv[2]) if len(sys.argv) > 2 else 200; rnd = random.Random(7)
db.execute("pragma synchronous=off"); db.execute("pragma cache_size=-400000")
words = "the server reads every thread row before it answers so a slow query shows up as lag in the client window needle migration index cursor payload".split()
def prose(n): return " ".join(rnd.choice(words) for _ in range(n))
def iso(s): return "2026-%02d-%02dT%02d:%02d:%02d.%03dZ" % (1 + s // 2592000 % 12, 1 + s // 86400 % 28, s // 3600 % 24, s // 60 % 60, s % 60, s % 1000)
def put(t, **r): db.execute(f"insert into {t} ({','.join(r)}) values ({','.join('?' * len(r))})", list(r.values()))
P = "orchestration_v2_projection_"; now = 0
for t in range(T):
    th = f"thread:{t}"; items = 5000 if t == 0 else rnd.randrange(60, 240); runs = 40 if t == 0 else rnd.randrange(3, 9); now += 5000
    arch = iso(now) if t % 5 == 4 else None
    put(P + "threads", thread_id=th, project_id=f"p{t % 12}", title=prose(5), default_provider="codex", provider_instance_id="codex", runtime_mode="full-access", interaction_mode="default", active_provider_thread_id=f"pt:{t}", created_at=iso(now), updated_at=iso(now + 900), archived_at=arch, deleted_at=None,
        payload_json=json.dumps({"id": th, "projectId": f"p{t % 12}", "title": prose(5), "createdBy": "user", "providerInstanceId": "codex", "modelSelection": {"instanceId": "codex", "model": "gpt-5", "options": [{"id": "effort", "value": "high"}]}, "worktreePath": f"/w/{t}", "lineage": {"relationshipToParent": "subagent" if t % 7 == 3 else None, "parentThreadId": f"thread:{t - 1}" if t % 7 == 3 else None, "rootThreadId": th, "sideChat": False}, "forkedFrom": None, "createdAt": iso(now), "updatedAt": iso(now + 900), "archivedAt": arch, "settledOverride": None, "settledAt": None, "pinnedAt": None, "snoozedUntil": None, "pullRequests": []}))
    put(P + "provider_threads", provider_thread_id=f"pt:{t}", thread_id=th, owner_node_id=None, provider="codex", provider_session_id=f"ps:{t % 9}", status="idle", first_run_ordinal=1, last_run_ordinal=runs, updated_at=iso(now), payload_json=json.dumps({"id": f"pt:{t}", "pendingBackgroundTasks": []}), provider_instance_id="codex", driver="codex")
    n = 0
    for r in range(runs):
        run = f"{th}:run:{r}"; st = "running" if r == runs - 1 and t % 10 == 0 else "completed"
        put(P + "runs", run_id=run, thread_id=th, ordinal=r + 1, provider="codex", provider_instance_id="codex", provider_thread_id=f"pt:{t}", status=st, requested_at=iso(now + r), completed_at=None if st == "running" else iso(now + r + 50), payload_json=json.dumps({"id": run, "threadId": th, "ordinal": r + 1, "status": st, "userMessageId": f"{run}:m", "startedAt": iso(now + r), "rootNodeId": f"{run}:n0"}))
        put(P + "run_attempts", attempt_id=f"{run}:a", thread_id=th, run_id=run, attempt_ordinal=1, root_node_id=f"{run}:n0", provider="codex", provider_instance_id="codex", provider_thread_id=f"pt:{t}", provider_turn_id=f"{run}:t", status=st, payload_json=json.dumps({"id": f"{run}:a", "nativeThreadId": f"nt{t}"}))
        for k in range(items // runs):
            iid = f"{run}:i{k}"; ty = "user_message" if k == 0 else "assistant_message" if k % 9 == 0 else rnd.choice(["command_execution", "file_change", "reasoning", "dynamic_tool"]); ist = "running" if st == "running" and k == items // runs - 1 else "completed"
            body = {"id": iid, "threadId": th, "runId": run, "nodeId": f"{iid}:n", "type": ty, "status": ist, "ordinal": n, "title": prose(4), "messageId": f"{iid}:m", "createdAt": iso(now + r), "updatedAt": iso(now + r)}
            if ty == "command_execution": body.update(command=prose(6), output=prose(rnd.choice([10, 80, 600])))
            else: body["text"] = prose(rnd.randrange(8, 200))
            put(P + "turn_items", turn_item_id=iid, thread_id=th, run_id=run, node_id=f"{iid}:n", provider_thread_id=f"pt:{t}", provider_turn_id=f"{run}:t", ordinal=n, type=ty, status=ist, updated_at=iso(now + r), payload_json=json.dumps(body)); n += 1
            put("orchestration_v2_turn_item_positions", thread_id=th, turn_item_id=iid, ordinal=n)
            put(P + "nodes", node_id=f"{iid}:n", thread_id=th, run_id=run, parent_node_id=f"{run}:n0", root_node_id=f"{run}:n0", kind="tool_call", status=ist, started_at=iso(now + r), payload_json=json.dumps({"id": f"{iid}:n", "kind": "tool_call", "status": ist}))
            if ty.endswith("message"): put(P + "messages", message_id=f"{iid}:m", thread_id=th, run_id=run, node_id=f"{iid}:n", role=ty.split("_")[0], streaming=0, created_at=iso(now + r), updated_at=iso(now + r), payload_json=json.dumps({"id": f"{iid}:m", "text": body["text"], "createdBy": "user" if ty[0] == "u" else "agent"}))
        for v in range(4): put("orchestration_events", event_id=f"{run}:e{v}", aggregate_kind="thread", stream_id=th, stream_version=r * 4 + v, event_type="turn-item.updated", occurred_at=iso(now + r), command_id=f"{run}:c", actor_kind="server", payload_json=json.dumps({"id": run, "text": prose(60)}), metadata_json="{}", application_event_version=2)
db.commit(); db.execute("pragma wal_checkpoint(truncate)")
for t in ("threads", "runs", "turn_items", "messages", "nodes"): print(t, db.execute(f"select count(*) from {P}{t}").fetchone()[0], end="  ")
print()
