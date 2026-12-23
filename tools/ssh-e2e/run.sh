#!/bin/sh
# End to end over a real sshd on loopback, with throwaway keys and a throwaway home:
#
#   blood build ssh_e2e.main -o /tmp/ssh-e2e && tools/ssh-e2e/run.sh /tmp/ssh-e2e ~/t3code
#
# The remote server is the TypeScript one from that checkout: as a source checkout, then as a `t3` the
# host already has. The third run has a key with a passphrase, which ssh asks for through the helper.
set -eu
BIN="$1"
T3CODE="$2"
DIR="$(mktemp -d /tmp/t3-ssh-e2e.XXXXXX)"
PORT="${SSH_E2E_PORT:-22422}"
mkdir "$DIR/home" "$DIR/bin"
cleanup() {
  kill "$(cat "$DIR/sshd.pid" 2>/dev/null)" 2>/dev/null || true
  rm -rf "$DIR"
}
trap cleanup EXIT
# The launcher waits for a 200 at `/`, which a checkout only gives with a built web app beside it, and
# that checkout is not ours to write to.
SRC="$DIR/t3code"
mkdir -p "$SRC/apps/web/dist"
cp -a "$T3CODE/packages" "$SRC/packages"
cp -a "$T3CODE/apps/server" "$SRC/apps/server"
cp -a "$T3CODE/package.json" "$SRC/"
ln -s "$T3CODE/node_modules" "$SRC/node_modules"
echo '<!doctype html><title>T3 Code</title>' >"$SRC/apps/web/dist/index.html"
ssh-keygen -q -t ed25519 -N '' -f "$DIR/host"
ssh-keygen -q -t ed25519 -N '' -f "$DIR/user"
ssh-keygen -q -t ed25519 -N 'open sesame' -f "$DIR/locked"
cat "$DIR/user.pub" "$DIR/locked.pub" >"$DIR/authorized"
VERSION="$(node -p "require('$T3CODE/apps/server/package.json').version")"
NODE="$(command -v node)"
printf '#!/bin/sh\n[ "$1" = --version ] && { echo "t3 v%s"; exit; }\nexec "%s" "%s/apps/server/src/bin.ts" "$@"\n' "$VERSION" "$NODE" "$SRC" >"$DIR/bin/t3"
chmod 755 "$DIR/bin/t3"
cat >"$DIR/sshd_config" <<EOF
ListenAddress 127.0.0.1:$PORT
HostKey $DIR/host
AuthorizedKeysFile $DIR/authorized
PidFile $DIR/sshd.pid
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
SetEnv HOME=$DIR/home PATH=$DIR/bin:$(dirname "$NODE"):/usr/bin:/bin SHELL=/bin/sh
EOF
/usr/sbin/sshd -f "$DIR/sshd_config" -E "$DIR/sshd.log"
printf '[127.0.0.1]:%s %s\n' "$PORT" "$(cut -d' ' -f1,2 "$DIR/host.pub")" >"$DIR/known_hosts"
cat >"$DIR/ssh_config" <<EOF
Host box locked
  HostName 127.0.0.1
  Port $PORT
  UserKnownHostsFile $DIR/known_hosts
  IdentitiesOnly yes
  IdentityAgent none
  # Neither may hijack what T3 runs.
  RemoteCommand echo hijacked
  RequestTTY force
Host box
  IdentityFile $DIR/user
Host locked
  IdentityFile $DIR/locked
EOF
printf '#!/bin/sh\nexec /usr/bin/ssh -F "%s" "$@"\n' "$DIR/ssh_config" >"$DIR/ssh"
chmod 755 "$DIR/ssh"
status=0
run() {
  echo "== $*"
  "$BIN" "$DIR/ssh" "$@" || { status=1; tail -n 20 "$DIR/sshd.log"; }
  # The servers are gone once their launch records are.
  left="$(cat "$DIR"/home/.t3/ssh-launch/*/pid 2>/dev/null || true)"
  echo "remote pid files left: ${left:-none}"
}
run box node "$SRC/apps/server/src/bin.ts"
run box archive "$VERSION"
run locked node "$SRC/apps/server/src/bin.ts" 'open sesame'
exit "$status"
