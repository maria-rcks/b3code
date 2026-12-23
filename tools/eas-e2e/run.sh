#!/bin/sh
# Runs the Expo Simulators host of both servers against harness/lib/fakeExpo.mjs and compares what they answered
# and what they asked Expo. On a VM, from the repository root: tools/eas-e2e/run.sh ~/t3code
set -eu
ts=$1
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
blood build eas_e2e.main -o "$work/eas_e2e" >/dev/null
step="$ts/apps/server/src/device/easE2eSteps.ts"
cp "$here/steps.ts" "$step"
fakes=
trap 'rm -rf "$work" "$step"; [ -z "$fakes" ] || kill $fakes' EXIT
side() { # name port command...
  name=$1 port=$2
  shift 2
  node "$here/../../harness/lib/fakeExpo.mjs" "$port" "$work/$name-ca" >"$work/$name-ready" 2>&1 &
  fakes="$fakes $!"
  until grep -q ready "$work/$name-ready"; do sleep 0.1; done
  NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:$port NO_PROXY=127.0.0.1,localhost NODE_EXTRA_CA_CERTS="$work/$name-ca/ca.pem" EXPO_TOKEN=fake-token \
    "$@" "$work/$name-state" "$port" >"$work/$name.raw" 2>"$work/$name.err" || { cat "$work/$name.raw" "$work/$name.err"; exit 1; }
  curl -s --noproxy '*' "http://127.0.0.1:$port/__calls" >"$work/$name.calls"
  sed -i "s/127.0.0.1:$port/FAKE/g; s/· [0-9a-f]\{6\}/· HEX/g; s/\"recordedAt\":[0-9]*/\"recordedAt\":0/g" "$work/$name.raw" "$work/$name.calls"
}
side ts 4977 node "$step"
side blood 4978 "$work/eas_e2e"
node "$here/compare.mjs" "$work"
