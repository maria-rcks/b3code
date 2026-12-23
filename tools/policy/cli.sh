#!/usr/bin/env bash
# tools/policy/cli.sh <t3code checkout> <t3-blood>: `policy show|check|settings|templates` of both programs,
# output, exit code and files written, byte for byte (times, random UUIDs and JavaScript stacks aside).
set -uo pipefail
ts=$1/apps/server; blood=$2; work=$(mktemp -d); failed=0
trap 'rm -rf "$work"' EXIT
export HOME=$work/home T3CODE_DEV_MANAGED_POLICY_PATH=$work/installed.json; mkdir -p "$HOME" "$work/base/userdata"
echo '{"schemaVersion":1,"organization":"Example <&> \"Corp\"","supportUrl":"https://it.example/t3?a=1&b=2","settings":{"storageCleanup.logsAfterDays":{"value":30,"locked":true},"branchNamePrefix":{"value":"x/","locked":false}},"limits":{"maxRuntimeMode":"auto","providers":{"instances":{"codex":{"locked":true,"environment":[{"name":"A","value":"<b>"}]}}}}}' > "$work/good.json"
echo '{"schemaVersion":1,"organization":"E","settings":{"worktreeCleanup":{"value":null,"locked":true}}}' > "$work/null.json"
echo '{"schemaVersion":1,"organization":"E","limits":{"x":1}}' > "$work/bad.json"
run() { # run <name> <args...>
  local name=$1; shift
  (cd "$ts" && node src/bin.ts "$@" > "$work/ts.out" 2> "$work/ts.err"; echo $? > "$work/ts.code") &
  "$blood" "$@" > "$work/blood.out" 2> "$work/blood.err"; echo $? > "$work/blood.code"; wait
  for f in ts blood; do sed -i -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<uuid>/g; s/\x1b\[[0-9;]*m//g; s/\[[0-9:.]+\] (INFO|ERROR)( \(#[0-9]+\))?/<log>/; /^ +at |^  \[cause\]|^\}$/d; s/fixes this\. \{$/fixes this./' "$work/$f.out" "$work/$f.err"; done
  if cmp -s "$work/ts.out" "$work/blood.out" && cmp -s "$work/ts.code" "$work/blood.code" && cmp -s "$work/ts.err" "$work/blood.err"; then echo "same   $name (exit $(cat "$work/ts.code"), $(wc -c < "$work/ts.out") bytes)"
  else echo "DIFFER $name"; diff "$work/ts.code" "$work/blood.code"; diff "$work/ts.out" "$work/blood.out" | head -12; diff "$work/ts.err" "$work/blood.err" | head -12; failed=1; fi
}
run "show without a policy" policy show --base-dir "$work/base"
run "check a good file" policy check "$work/good.json"
run "check a bad file" policy check "$work/bad.json"
run "check a missing file" policy check "$work/none.json"
run "settings" policy settings
run "templates into no name" policy templates " "
run "templates of a policy with null" policy templates "$work/out" --policy "$work/null.json"
for p in "" "--policy $work/good.json"; do
  run "templates $p" policy templates "$work/out" $p
  (cd "$ts" && node src/bin.ts policy templates "$work/a" $p > /dev/null); "$blood" policy templates "$work/b" $p > /dev/null
  find "$work/a" "$work/b" -type f -exec sed -i -E 's/[0-9a-f]{8}-[0-9a-f-]{27}/<uuid>/g' {} +
  if diff -r "$work/a" "$work/b"; then echo "same   $(find "$work/a" -type f | wc -l) template files"; else failed=1; fi
done
cp "$work/good.json" "$work/installed.json"
for loaded in 'null' '{"source":"/etc/t3code/policy.json","organization":"Other","fingerprint":"0123456789ab"}' "{\"source\":\"x\",\"organization\":\"E\",\"fingerprint\":\"$("$blood" policy check "$work/good.json" | sed -nE 's/.*fingerprint ([0-9a-f]+).*/\1/p')\"}"; do
  echo "{\"version\":1,\"pid\":$$,\"port\":3773,\"origin\":\"http://127.0.0.1:3773\",\"startedAt\":\"2026-01-01T00:00:00.000Z\",\"managedPolicy\":$loaded}" > "$work/base/userdata/server-runtime.json"
  run "show beside a server that loaded ${loaded:0:40}" policy show --base-dir "$work/base"
done
echo "{\"version\":1,\"pid\":$$,\"port\":3773,\"origin\":\"http://127.0.0.1:3773\",\"startedAt\":\"2026-01-01T00:00:00.000Z\"}" > "$work/base/userdata/server-runtime.json"
run "show beside an older server" policy show --base-dir "$work/base"
exit $failed
