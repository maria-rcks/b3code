#!/usr/bin/env bash
# harness/speech/run.sh [differential.ts options]: run inside the VM. Compares the voice routes and what
# each server sends upstream. Everything runs in a private network and mount namespace where
# api.openai.com, api.x.ai, openrouter.ai and huggingface.co are a fake on loopback with its own
# certificate authority, so the servers are unmodified and nothing can reach the network.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d "${TMPDIR:-/tmp}/t3-speech.XXXXXX")
trap 'rm -rf "$dir"' EXIT
hosts="api.openai.com api.x.ai openrouter.ai huggingface.co cdn.huggingface.test"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=fake root" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
  -keyout "$dir/ca.key" -out "$dir/ca.pem" 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=fake" \
  -keyout "$dir/key.pem" -out "$dir/csr.pem" 2>/dev/null
printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n' "$(printf 'DNS:%s,' $hosts | sed 's/,$//')" > "$dir/ext"
openssl x509 -req -in "$dir/csr.pem" -CA "$dir/ca.pem" -CAkey "$dir/ca.key" -CAcreateserial -days 2 -extfile "$dir/ext" -out "$dir/cert.pem" 2>/dev/null
{ echo "127.0.0.1 localhost"; for h in $hosts; do echo "127.0.0.1 $h"; done; } > "$dir/hosts"
export T3_FAKE_DIR=$dir T3_FAKE_HERE=$here
unshare -Urmn bash -c '
  ip link set lo up
  mount --bind "$T3_FAKE_DIR/hosts" /etc/hosts
  mount --bind "$T3_FAKE_DIR/ca.pem" /etc/ssl/certs/ca-certificates.crt
  cd "$T3_FAKE_HERE" && exec node differential.ts "$@"' bash "$@"
