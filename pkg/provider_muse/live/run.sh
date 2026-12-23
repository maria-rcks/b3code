#!/bin/bash
# Runs live/main.blood against a real `muse` in a throwaway HOME, with its model API faked.
# usage: run.sh REPO MUSE_BINARY SCRATCH_DIR   (run it on the VM; nothing is logged in)
set -eu
repo=$1 muse=$2 dir=$3 port=${PORT:-18471}
rm -rf "$dir" && mkdir -p "$dir/home" "$dir/work"
git -C "$dir/work" init -q
# The adapter starts `muse serve ...`; the wrapper adds the fake API and a default model, which the
# fake catalog does not name.
cat > "$dir/muse" <<W
#!/bin/sh
[ "\$1" = serve ] || exec "$muse" "\$@"
shift
exec "$muse" serve --model muse-wonder-1.0 -c 'endpoint_transport.base_url="http://127.0.0.1:$port/v1"' "\$@"
W
chmod +x "$dir/muse"
node "$repo/pkg/provider_muse/live/fake_api.mjs" "$port" "$dir/api.log" &
api=$!
trap 'kill $api' EXIT
sleep 1
cd "$repo"
blood build provider_muse.live.main --dev -o "$dir/live"
code=0
env -i HOME="$dir/home" PATH=/usr/bin:/bin timeout 240 "$dir/live" "$dir/muse" "$dir/work" || code=$?
echo "model requests:" && grep -c responses "$dir/api.log"
cat "$dir/work/live.txt" 2>/dev/null || true
exit $code
