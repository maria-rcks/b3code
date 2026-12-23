#!/usr/bin/env bash
# bench/wakeups.sh <binary> [seconds]: on the machine itself. Starts `<binary> serve` on a fresh home,
# lets it settle, then lists what each thread does: how often it wakes, the calls it makes, the files.
# strace changes timing, so counts come from bench/idle.ts and this only says who and why.
set -euo pipefail
bin=$1 seconds=${2:-10} dir=$(mktemp -d)
mkdir -p "$dir/project" && git -C "$dir/project" init -q
HOME=$dir T3CODE_TELEMETRY_ENABLED=false T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0 \
  "$bin" serve --base-dir "$dir/base" --port 48231 --host 127.0.0.1 "$dir/project" >"$dir/out" 2>&1 &
pid=$!
trap 'kill $pid; wait $pid 2>/dev/null; rm -rf "$dir"' EXIT
sleep "${SETTLE:-15}"
sudo timeout "$seconds" strace -f -tt -p $pid -o "$dir/trace" >/dev/null 2>&1 || true
python3 - "$dir/trace" "$seconds" "$dir" <<'P'
import re, sys, collections
calls, first = collections.defaultdict(collections.Counter), {}
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"(\d+)\s+(\S+) (?:<\.\.\. )?(\w+)(.*)", line)
    if not m or "strace" in line: continue
    pid, _, name, rest = m.groups()
    file = re.search(r'"([^"]*)"', rest)
    timeout = re.search(r"tv_n?sec=[^}]*", rest)
    if "resumed" in rest: continue
    detail = name + (" " + file.group(1).replace(sys.argv[3], "~") if file else " " + timeout.group(0)[:36] if timeout else "")
    calls[pid][detail] += 1
for pid, c in sorted(calls.items(), key=lambda kv: -sum(kv[1].values())):
    n = sum(c.values()) / float(sys.argv[2])
    if n < 0.2: continue
    print(f"thread {pid}: {n:.1f} calls/s")
    for what, k in c.most_common(12): print(f"    {k/float(sys.argv[2]):6.1f}/s {what}")
P
