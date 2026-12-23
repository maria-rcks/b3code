#!/usr/bin/env bash
# Starts runs on one server, stops it, and finishes them on the other, both ways round, on one
# database. Run from a checkout on a machine that has the T3 Code checkout in ~/t3code and the
# harness copied to ~/t3code/scripts/.blood-harness (harness/run.sh does that).
#   tools/workflow-journal/cross.sh <t3-blood binary>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
blood=$1
ts="node $HOME/t3code/apps/server/src/bin.ts"
export WJ_HARNESS=$HOME/t3code/scripts/.blood-harness
failed=0
port=4950
bases=()
# Every server this script started goes with it.
cleanup() {
  for base in "${bases[@]}"; do [ -f "$base/server.pid" ] && kill -9 -- -"$(cat "$base/server.pid")" 2>/dev/null; done
  return 0
}
trap cleanup EXIT

query() { node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1],{readOnly:true});d.exec("PRAGMA busy_timeout=2000");for(const r of d.prepare(process.argv[2]).all())console.log(Object.values(r).join("|"))' "$1/userdata/statev2.sqlite" "$2" 2>/dev/null || true; }
stop() {
  local group
  group=$(cat "$1/server.pid")
  kill -- -"$group" 2>/dev/null || true
  for _ in $(seq 100); do kill -0 -- -"$group" 2>/dev/null || return 0; sleep 0.1; done
  kill -9 -- -"$group" 2>/dev/null || true
  sleep 0.5
}
await() { for _ in $(seq 400); do [ -n "$(query "$1" "$2")" ] && return 0; sleep 0.1; done; return 1; }
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1: expected [$3] got [$2]"; failed=1; fi; }

# name, first server, second server, where the first one is stopped
scenario() {
  local name=$1 first=$2 second=$3 until=$4 base
  port=$((port + 1))
  base=$(mktemp -d)
  bases+=("$base")
  echo "== $name"
  WJ_UNTIL="$until" "$here/run.sh" "$base" $port hello -- $first > /dev/null || { echo "  FAIL the first server never got there"; tail -20 "$base/server.log"; failed=1; stop "$base"; return 0; }
  stop "$base"
  local before
  before=$(query "$base" "SELECT group_concat(name || ':' || attempts) FROM (SELECT name, attempts FROM workflow_steps WHERE status = 'completed' ORDER BY name)")
  WJ_UNTIL="SELECT 1" "$here/run.sh" "$base" $port - -- $second > /dev/null
  await "$base" "SELECT 1 FROM workflow_waits WHERE name = 'go' AND signalled_at IS NULL" || echo "  (the question never opened)"
  node "$here/answer.mjs" "$base/server.log" $port "$base/userdata/statev2.sqlite" || failed=1
  await "$base" "SELECT 1 FROM workflow_runs WHERE workflow = 'journal' AND ended_at IS NOT NULL" || true
  stop "$base"
  check "run completed" "$(query "$base" "SELECT status FROM workflow_runs WHERE workflow = 'journal'")" completed
  check "result" "$(query "$base" "SELECT json_extract(result_json,'\$.one.n') || ',' || json_extract(result_json,'\$.tried.reason') || ',' || json_extract(result_json,'\$.doubled.value') || ',' || json_extract(result_json,'\$.pooled') || ',' || json_extract(result_json,'\$.answer.choice') FROM workflow_runs WHERE workflow = 'journal'")" "1,nope,42,p,yes"
  check "no step ran twice" "$(query "$base" "SELECT count(*) FROM workflow_steps WHERE attempts > 1")" 0
  echo "       steps finished before the switch: ${before:-none}"
  [ $failed = 0 ] || { tail -20 "$base/server.log"; query "$base" "SELECT workflow, status, detail FROM workflow_runs"; query "$base" "SELECT name, status, attempts, detail FROM workflow_steps"; }
  rm -rf "$base"
}

# A step fails on the first server; the second resumes the run by itself and the step fails again.
failing() {
  local name=$1 first=$2 second=$3 base
  port=$((port + 1))
  base=$(mktemp -d)
  bases+=("$base")
  echo "== $name"
  WJ_FLOW=failing WJ_UNTIL="SELECT 1 FROM workflow_runs WHERE status = 'paused' AND pauses = 1" "$here/run.sh" "$base" $port hello -- $first > /dev/null
  stop "$base"
  WJ_UNTIL="SELECT 1" "$here/run.sh" "$base" $port - -- $second > /dev/null
  await "$base" "SELECT 1 FROM workflow_runs WHERE pauses = 2" || true
  stop "$base"
  check "resumed and paused again" "$(query "$base" "SELECT status || ' ' || pauses || ' ' || detail FROM workflow_runs")" "paused 2 boom: broken"
  check "only the failed step ran again" "$(query "$base" "SELECT group_concat(name || ':' || attempts) FROM (SELECT name, attempts FROM workflow_steps ORDER BY name)")" "boom:4,fine:1"
  rm -rf "$base"
}

asking="SELECT 1 FROM workflow_waits WHERE request_json IS NOT NULL AND signalled_at IS NULL"
sleeping="SELECT 1 FROM workflow_steps WHERE name = 'rest' AND status = 'running'"
polling="SELECT 1 FROM workflow_waits WHERE name = 'poke'"
scenario "TypeScript to Blood, stopped on a question" "$ts" "$blood" "$asking"
scenario "Blood to TypeScript, stopped on a question" "$blood" "$ts" "$asking"
scenario "TypeScript to Blood, stopped in a sleep" "$ts" "$blood" "$sleeping"
scenario "Blood to TypeScript, stopped in a sleep" "$blood" "$ts" "$sleeping"
scenario "TypeScript to Blood, stopped in a wait with a timeout" "$ts" "$blood" "$polling"
scenario "Blood to TypeScript, stopped in a wait with a timeout" "$blood" "$ts" "$polling"
failing "TypeScript to Blood, a failed step" "$ts" "$blood"
failing "Blood to TypeScript, a failed step" "$blood" "$ts"
exit $failed
