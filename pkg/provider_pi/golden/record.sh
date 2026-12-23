#!/bin/sh
# Records testdata/unit from the TypeScript adapter's own unit tests.
# pkg/provider_pi/golden/record.sh T3CODE_CHECKOUT OUT_DIR   (a checkout with dependencies installed)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
src=${1:?}/packages/provider-pi/src/server
out=${2:?}
mkdir -p "$out"
rm -f "${out:?}"/*.ndjson
cp "$here/adapter.recording.ts" "$src/adapter.recording.ts"
trap 'rm -f "${src:?}/adapter.recording.ts" "${src:?}/zz_recording_adapter.test.ts" "${src:?}/zz_recording_rollback.test.ts"' EXIT
for name in adapter rollback; do
  sed 's#from "./adapter.ts"#from "./adapter.recording.ts"#' "$src/$name.test.ts" >"$src/zz_recording_$name.test.ts"
done
cd "$1/packages/provider-pi"
T3_RECORD_PI=$out vp test run --config ../../vite.config.ts --dir . zz_recording || echo "some cases failed under recording"
ls "$out" | wc -l
