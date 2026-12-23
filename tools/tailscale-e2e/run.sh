#!/bin/sh
# `serve --tailscale-serve` against a `tailscale` that is a script, and an HTTPS proxy on loopback in
# place of the tailnet:
#
#   blood build server.main -o /tmp/t3-blood && tools/tailscale-e2e/run.sh /tmp/t3-blood
#
# Runs in its own mount namespace, where the throwaway certificate authority is trusted and the fake
# MagicDNS name is this machine. Nothing outside it changes, and no Tailscale is contacted.
set -eu
[ "${IN_NAMESPACE:-}" = 1 ] || exec env IN_NAMESPACE=1 unshare -rm "$0" "$@"
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$(mktemp -d /tmp/t3-tailscale-e2e.XXXXXX)"
trap 'rm -rf "$DIR"' EXIT
NAME=box.tailnet.ts.net
cd "$DIR"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=t3 e2e CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$NAME" -keyout tls.key -out tls.csr 2>/dev/null
printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature\nbasicConstraints=CA:FALSE\n' "$NAME" >ext
openssl x509 -req -in tls.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 -extfile ext -out tls.pem 2>/dev/null
cat /etc/ssl/certs/ca-certificates.crt ca.pem >roots.pem
printf '127.0.0.1 localhost %s\n' "$NAME" >hosts
mount --bind "$DIR/roots.pem" /etc/ssl/certs/ca-certificates.crt
mount --bind "$DIR/hosts" /etc/hosts
mkdir bin
printf '#!/bin/sh\nexec "%s" "%s/tailscale.mjs" "%s" "$@"\n' "$(command -v node)" "$HERE" "$DIR" >bin/tailscale
chmod 755 bin/tailscale
PATH="$DIR/bin:$PATH" node "$HERE/drive.mjs" "$1" "$DIR" "$NAME"
