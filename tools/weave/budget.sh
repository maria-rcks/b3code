#!/usr/bin/env bash
# tools/weave/budget.sh <vm> [commit]: does the server still build within its budget, and does it stop?
#
# Copies the commit (default HEAD) to the VM, builds server.main there cold under a
# memory limit, names the largest function, and runs harness/runs/scenarios.ts `stop`: SIGTERM with an
# memory limit, names the largest function, and runs harness/runs/scenarios.ts `stop`: SIGTERM with an
# open socket, a running turn and an open terminal. Exits 1 when a number is over its limit, 2 when
# the VM is out of reach. The limits are for a 16-core VM; the goal is printed beside them. A cold build took
# 130 s when the guard was written and 216 to 244 s with every package in, so the time limit is 330 s.
set -euo pipefail
vm=$1 ref=${2:-HEAD} tries=0
MAX_KB=${MAX_KB:-12000000} MAX_S=${MAX_S:-330} MAX_BYTES=${MAX_BYTES:-75000000} MAX_FUNCTION=${MAX_FUNCTION:-600000}
WANT="want 6 GB and 60 s"
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
node tools/weave/gen.mjs --check || exit 1
# The VM service is sometimes out of reach for a minute; that says nothing about the budget.
until boat ssh "$vm" true >/dev/null 2>&1; do
  (( ++tries < 10 )) || { echo "cannot reach $vm" >&2; exit 2; }
  sleep 20
done
git archive --format=tar.gz "$ref" | boat ssh "$vm" 'rm -rf ~/budget && mkdir ~/budget && tar -xzf - -C ~/budget'
boat ssh "$vm" 'export PATH=~/.blood/bin:$PATH; cd ~/budget
  { blood pkg lock && blood pkg fetch; } >/tmp/budget.log 2>&1 || { tail -5 /tmp/budget.log; exit 1; }
  rm -f /tmp/t3-budget /tmp/t3-budget-sym
  ulimit -v 24000000
  # An empty store is not cold: compiled objects are also kept in ~/.cache/blood.
  export BLOOD_OBJ_CACHE=0
  /usr/bin/time -f "%e %M" -o /tmp/budget.time timeout 530 blood build server.main -o /tmp/t3-budget >/tmp/budget.log 2>&1 || { tail -30 /tmp/budget.log; exit 1; }'
largest=$(boat ssh "$vm" 'export PATH=~/.blood/bin:$PATH; cd ~/budget; ulimit -v 24000000
  # Names only: `--symbols` also writes debug types since 0.0.22, for a bigger and slower build.
  BLOOD_KEEP_SYMS=1 timeout 530 blood build server.main -o /tmp/t3-budget-sym >/tmp/budget.log 2>&1 || { tail -30 /tmp/budget.log; exit 1; }
  nm -S --size-sort /tmp/t3-budget-sym | grep -i " t " | tail -1 | while read -r _ size _ name; do echo "$((16#$size)) $name"; done; rm -f /tmp/t3-budget-sym')
read -r seconds kb bytes < <(boat ssh "$vm" 'echo "$(tail -1 /tmp/budget.time) $(stat -c %s /tmp/t3-budget)"')
bad=0
row() { # name, value, limit, unit
  local mark=ok; if (( ${2%.*} > $3 )); then mark=OVER; bad=1; fi
  printf '%-5s %-18s %12s  (limit %s %s)\n' "$mark" "$1" "$2" "$3" "$4"
}
row "peak memory" "$kb" "$MAX_KB" "KB"
row "clean build" "$seconds" "$MAX_S" "s"
row "binary" "$bytes" "$MAX_BYTES" "bytes"
row "largest function" "${largest%% *}" "$MAX_FUNCTION" "bytes: ${largest#* }"
echo "      $WANT"
HARNESS_COPY=budget harness/run.sh "$vm" 'T3_BLOOD=/tmp/t3-budget node runs/scenarios.ts blood stop' || bad=1
exit $bad
