#!/usr/bin/env bash
# Builds a t3-blood with a short registry (auth, settings, secrets, providers, device, environment),
# enough for the device methods and the hub proxy while the whole server does not fit in the
# compiler's memory:  tools/device-parity/build.sh [out]   (run in the VM, from the repo root)
set -euo pipefail
out=${1:-/tmp/t3-device}
copy=/tmp/device-build
mkdir -p "$copy"
rsync -a --delete --exclude .git --exclude .blood ./ "$copy/"
python3 - "$copy" <<'PY'
import re, sys
root = sys.argv[1]
path = root + "/pkg/server/registry.blood"
text = open(path).read()
start = text.index("pub bundle Packages = {")
end = text.index("\n}\n", start) + 3
short = """pub bundle Packages = {
    auth.Live,
    settings.Live,
    secrets.Live,
    forge.Net.Live,
    providers.Live,
    device.Live,
    lifecycle.Live,
    environment.Live,
}
"""
open(path, "w").write(text[:start] + short + text[end:])
PY
cd "$copy"
blood pkg lock >/dev/null
blood pkg fetch >/dev/null
/usr/bin/time -v blood build server.main -o "$out" 2>/tmp/device-build.time || { grep -v '^\s' /tmp/device-build.time | head -60; exit 1; }
grep -E 'Elapsed|Maximum resident' /tmp/device-build.time
