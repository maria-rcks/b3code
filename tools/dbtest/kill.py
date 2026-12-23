"""SIGKILL the Blood writer at random moments and check what it left with stock SQLite.

usage: kill.py WORK ROUNDS SEED"""
import os, random, signal, sqlite3, subprocess, sys, time
work, rounds, seed = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]); rnd = random.Random(seed); os.makedirs(work, exist_ok=True)
f = f"{work}/k{seed}.sqlite"; exe = os.path.expanduser("~/lab/sqlreplay"); top = 0; lost = 0
src = open(os.path.dirname(os.path.abspath(__file__)) + "/../sqlreplay/main.blood").read(); WHOLE = src.split('const WHOLE: str = "')[1].split('"\n')[0]
for r in range(rounds):
    p = subprocess.Popen([exe, "torture", f], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    time.sleep(rnd.uniform(0.02, 0.6)); p.send_signal(signal.SIGKILL); out, err = p.communicate()
    seen = [int(x) for x in out.decode().split("\n")[:-1]]
    if err: sys.exit(f"round {r}: {err.decode()[:500]}")
    if seen: top = max(top, seen[-1])
    if r % 3 == 2: continue  # let Blood itself recover on the next start
    c = sqlite3.connect(f)
    ok = c.execute("pragma integrity_check").fetchall()
    if ok != [("ok",)]: sys.exit(f"round {r}: integrity {ok[:3]}")
    if not c.execute("select 1 from sqlite_schema where name='torture'").fetchone(): continue
    w = c.execute(WHOLE).fetchone()
    if w[0] is None: continue
    if w[0] < top: sys.exit(f"round {r}: transaction {top} was reported committed, file ends at {w[0]}")
    if any(x != w[1] for x in w[2:]): sys.exit(f"round {r}: half a transaction {w}")
    n = c.execute("select count(*) from orchestration_v2_message_search where orchestration_v2_message_search match '\"message\"'").fetchone()[0]
    if n != w[4]: sys.exit(f"round {r}: search finds {n} of {w[4]}")
    c.close()
print(f"seed {seed}: {rounds} kills, {top} transactions, whole every time")
