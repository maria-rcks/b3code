#!/bin/sh
# Records testdata/*.ndjson.gz. Usage: run.sh <scratch copy of the t3code checkout> <out dir>
# The copy's apps/server/src is rewritten in place, so never point this at a checkout you keep.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
node "$here/wrap.mjs" "$1/apps/server/src"
rm -rf "$2" /tmp/t3-agy-golden
mkdir -p "$2" /tmp/t3-agy-golden
cd "$1/apps/server"
# An empty environment: the recorder writes down what the code under test was given, tokens included.
env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 AGYREC_OUT="$2" TMPDIR=/tmp/t3-agy-golden vp test run ntigravity agyfuzz || echo "some TypeScript tests failed" >&2
node "$here/pack.mjs" "$2" "$here/.."
