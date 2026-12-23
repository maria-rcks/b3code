#!/usr/bin/env bash
# tools/check-all.sh <vm> [commit]: is this commit good? From a clean clone on the VM it runs the weave and
# trap checks, `blood check`, `blood lint`, every package's tests one at a time, the build budget with its
# stop check, and the whole parity run against the TypeScript server. Exits 1 when any of them fails.
#
# The VM has ~/t3code with its dependencies installed. About half an hour on 16 cores.
set -uo pipefail
vm=${1:?usage: tools/check-all.sh <vm> [commit]} ref=${2:-HEAD}
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 2
commit=$(git rev-parse --verify "$ref^{commit}") || exit 2
export HARNESS_COPY=check

bundle=$(mktemp)
trap 'rm -f "$bundle"' EXIT
git bundle create -q "$bundle" HEAD "$commit" 2>/dev/null || git bundle create -q "$bundle" HEAD || exit 2
boat ssh "$vm" 'cat > ~/check.bundle' <"$bundle" || exit 2

# Long steps run detached and are waited for in short calls: a `boat ssh` of more than some minutes dies.
boat ssh "$vm" "cat > ~/check-packages.sh" <<EOF
#!/bin/sh
export PATH=\$HOME/.blood/bin:\$HOME/.local/share/vite-plus/bin:\$PATH
rm -rf \$HOME/check && git clone -q \$HOME/check.bundle \$HOME/check && cd \$HOME/check && git checkout -q $commit || { echo "FAIL clone"; echo DONE; exit; }
blood pkg lock >/tmp/check-lock.log 2>&1 && blood pkg fetch >>/tmp/check-lock.log 2>&1 || echo "FAIL pkg fetch"
step() { # name, command...
  name=\$1; shift
  if "\$@" >/tmp/check-step.log 2>&1; then echo "ok   \$name"; else echo "FAIL \$name"; tail -15 /tmp/check-step.log; fi
}
step "weave is what the registry asks for" node tools/weave/gen.mjs --check
step "no operation can end the server unproved" node tools/traps/check.mjs
step "blood check" blood check
step "blood lint" blood lint
packages=0 failed=0 tests=0
for d in pkg/*/ agentproc/ vendor/*/ vendor/bsqlite/*/; do
  [ -f "\$d/package.blood" ] || continue
  ls \$d*_tests.blood >/dev/null 2>&1 || grep -rqE '^test "' \$d || continue
  packages=\$((packages + 1))
  blood test \${d%/} >/tmp/check-test.log 2>&1 || { failed=\$((failed + 1)); echo "FAIL tests of \${d%/}"; grep -E -A6 ' fail |refused' /tmp/check-test.log | head -20; }
  passed=\$(tail -1 /tmp/check-test.log | sed -n 's/.* passed=\([0-9]*\).*/\1/p')
  tests=\$((tests + \${passed:-0}))
done
echo "\$([ \$failed -eq 0 ] && echo 'ok  ' || echo FAIL) tests: \$tests passed in \$packages packages, \$failed packages failed"
echo DONE
EOF
log=$(mktemp)
boat ssh "$vm" 'rm -f /tmp/check-packages.log; nohup sh ~/check-packages.sh >/tmp/check-packages.log 2>&1 </dev/null &' || exit 2
until boat ssh "$vm" 'grep -q ^DONE /tmp/check-packages.log' >/dev/null 2>&1; do sleep 60; done
boat ssh "$vm" 'grep -v ^DONE /tmp/check-packages.log' | tee "$log"

bad=0
grep -q '^FAIL' "$log" && bad=1
rm -f "$log"

echo "== build budget and stop"
tools/weave/budget.sh "$vm" "$commit" || bad=1

echo "== parity"
boat ssh "$vm" 'cd ~/t3code/native/resource-monitor && CARGO_TARGET_DIR=~/monitor-target cargo build --release -q' || bad=1
# The harness is copied first; the run itself takes longer than a `boat ssh` lives.
harness/run.sh "$vm" true >/dev/null || bad=1
boat ssh "$vm" "rm -f /tmp/check-parity.log ~/check-parity.json; cd ~/t3code/scripts/.blood-harness-$HARNESS_COPY && PATH=\$HOME/.local/share/vite-plus/bin:\$PATH T3_BLOOD=/tmp/t3-budget T3CODE_RESOURCE_MONITOR_PATH=\$HOME/monitor-target/release/t3-resource-monitor nohup sh -c 'node parity/parity.ts --out \$HOME/check-parity.json; echo DONE \$?' >/tmp/check-parity.log 2>&1 </dev/null &" || bad=1
until boat ssh "$vm" 'grep -q "^DONE" /tmp/check-parity.log' >/dev/null 2>&1; do sleep 30; done
parity=$(boat ssh "$vm" 'cat /tmp/check-parity.log')
echo "$parity" | grep -E ' differ | not-implemented | blocked |"(methods|pass|passErrorOnly|differ|notImplemented|blocked|scopeDiffer)"'
echo "$parity" | grep -qx 'DONE 0' || bad=1

[ $bad -eq 0 ] && echo "ALL GOOD $commit" || echo "NOT GOOD $commit"
exit $bad
