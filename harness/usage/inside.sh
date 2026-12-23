#!/usr/bin/env bash
# The VM's side of run.sh: certificates, hosts, and a network with nothing in it but this machine.
set -euo pipefail
certs=/tmp/usage-certs
if [ ! -e $certs/ca.pem ]; then
  mkdir -p $certs
  (
    cd $certs
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj "/CN=usage fake CA" -keyout ca.key -out ca.pem -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=raw.githubusercontent.com" -keyout key.pem -out leaf.csr
    printf 'subjectAltName=DNS:raw.githubusercontent.com,DNS:api.github.com,DNS:api2.cursor.sh\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\nbasicConstraints=CA:FALSE\n' > ext
    openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile ext -out cert.pem
  ) 2>/dev/null
fi
printf '127.0.0.1 localhost raw.githubusercontent.com api.github.com api2.cursor.sh\n' > /tmp/usage-hosts
args=""
for arg in "$@"; do args+=" $(printf '%q' "$arg")"; done
exec sudo unshare -n -m --propagation private bash -c "
  ip link set lo up
  sysctl -qw net.ipv4.ip_unprivileged_port_start=0
  mount --bind /tmp/usage-hosts /etc/hosts
  exec setpriv --reuid $(id -u) --regid $(id -g) --init-groups env HOME=$HOME USER=$USER PATH='$PATH' T3_BLOOD='$T3_BLOOD' node usage/compare.ts$args"
