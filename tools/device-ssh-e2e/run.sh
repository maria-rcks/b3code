#!/bin/sh
# SSH device hosts end to end over a real sshd on loopback, with throwaway keys and a throwaway home:
#
#   blood build device_ssh_e2e.main -o /tmp/device-ssh-e2e && tools/device-ssh-e2e/run.sh /tmp/device-ssh-e2e
#
# npm, the Android SDK, expo-device-hub and agent-device are stand-ins that answer as the ones in the
# TypeScript tests do. No device, simulator or account is touched.
set -eu
BIN="$1"
DIR="$(mktemp -d /tmp/t3-device-e2e.XXXXXX)"
PORT="${SSH_E2E_PORT:-22423}"
NODE="$(command -v node)"
SDK="$DIR/sdk"
# The bootstrap looks here first, before /usr/local/bin and the npm that may be there.
TOOLS="$DIR/home/.local/bin"
mkdir -p "$TOOLS" "$DIR/fake" "$DIR/server/userdata" "$SDK/platform-tools" "$SDK/emulator" "$SDK/cmdline-tools/latest/bin"
cleanup() {
  kill "$(cat "$DIR/sshd.pid" 2>/dev/null)" 2>/dev/null || true
  rm -rf "$DIR"
}
trap cleanup EXIT
echo env-1 >"$DIR/server/userdata/environment-id"
program() { cat >"$1"; chmod 755 "$1"; }
program "$SDK/platform-tools/adb" <<'SH'
#!/bin/sh
echo "Android Debug Bridge"
SH
printf '#!/bin/sh\nexit 0\n' | program "$SDK/emulator/emulator"
printf '#!/bin/sh\nexit 0\n' | program "$SDK/cmdline-tools/latest/bin/avdmanager"
cat >"$DIR/fake/hub.mjs" <<'JS'
import * as http from "node:http";
const args = process.argv.slice(2);
const token = args.includes("--require-token") ? "printed-token" : undefined;
http.createServer((_request, response) => response.end("ok")).listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1", () => {
  console.log("  Local:   http://localhost/" + (token ? "?token=" + token : ""));
});
JS
cat >"$DIR/fake/agent.mjs" <<'JS'
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { spawn } from "node:child_process";
const [command, action] = process.argv.slice(2);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (command === "serve") {
  const state = process.env.AGENT_DEVICE_STATE_DIR;
  const server = http.createServer((_request, response) => response.end("ok"));
  server.listen(0, "127.0.0.1", () => fs.writeFileSync(path.join(state, "daemon.json"), JSON.stringify({ pid: process.pid, httpPort: server.address().port, token: "daemon-token" })));
} else if (command === "devices") {
  const file = path.join(process.env.AGENT_DEVICE_STATE_DIR, "daemon.json");
  spawn(process.execPath, [process.argv[1], "serve"], { detached: true, stdio: "ignore" }).unref();
  while (!fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 50));
} else if (command === "daemon" && action === "stop") {
  const file = path.join(process.argv[process.argv.indexOf("--state-dir") + 1], "daemon.json");
  if (fs.existsSync(file)) {
    const { pid } = JSON.parse(fs.readFileSync(file, "utf8"));
    if (alive(pid)) process.kill(pid);
    while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(file);
  }
}
JS
program "$TOOLS/npm" <<SH
#!/bin/sh
[ "\$1" = --version ] && { echo 10.0.0; exit; }
echo "\$*" >>"$DIR/npm.log"
case "\$6" in
  expo-device-hub@*) at="\$3/node_modules/expo-device-hub/dist/server"; mkdir -p "\$at"; cp "$DIR/fake/hub.mjs" "\$at/cli.mjs" ;;
  agent-device@*) at="\$3/node_modules/agent-device/bin"; mkdir -p "\$at"; cp "$DIR/fake/agent.mjs" "\$at/agent-device.mjs" ;;
  *) exit 1 ;;
esac
SH
for key in host user locked; do ssh-keygen -q -t ed25519 -N '' -f "$DIR/$key"; done
cat >"$DIR/sshd_config" <<CONF
ListenAddress 127.0.0.1:$PORT
HostKey $DIR/host
AuthorizedKeysFile $DIR/user.pub
PidFile $DIR/sshd.pid
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
SetEnv HOME=$DIR/home PATH=$(dirname "$NODE"):/usr/bin:/bin SHELL=/bin/sh ANDROID_HOME=$SDK
CONF
/usr/sbin/sshd -f "$DIR/sshd_config" -E "$DIR/sshd.log"
printf '[127.0.0.1]:%s %s\n' "$PORT" "$(cut -d' ' -f1,2 "$DIR/host.pub")" >"$DIR/known_hosts"
: >"$DIR/no_hosts"
cat >"$DIR/ssh_config" <<CONF
Host unknown
  UserKnownHostsFile $DIR/no_hosts
Host closed
  Port 1
Host nowhere
  HostName nowhere.invalid
Host locked
  IdentityFile $DIR/locked
Host box unknown closed nowhere
  IdentityFile $DIR/user
Host *
  HostName 127.0.0.1
  Port $PORT
  UserKnownHostsFile $DIR/known_hosts
  GlobalKnownHostsFile none
  StrictHostKeyChecking yes
  IdentitiesOnly yes
  IdentityAgent none
  # None of these may get in the way of the forward.
  RemoteCommand echo hijacked
  RequestTTY force
  ClearAllForwardings yes
  ControlMaster auto
  ControlPath $DIR/cm-%C
  ControlPersist 5
CONF
# Records the forward's pid, so that the run can end it.
printf '#!/bin/sh\ncase " $* " in *" -L "*) echo $$ >"%s/forward.pid" ;; esac\nexec /usr/bin/ssh -F "%s/ssh_config" "$@"\n' "$DIR" "$DIR" | program "$DIR/ssh"
# The real npm would install the real tools.
npm="$("$DIR/ssh" -o RemoteCommand=none -o RequestTTY=no -o ControlPath=none box 'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; command -v npm')"
[ "$npm" = "$TOOLS/npm" ] || { echo "the host would run $npm, not the stand-in" >&2; exit 1; }
status=0
"$BIN" "$DIR" || { status=1; tail -n 20 "$DIR/sshd.log"; }
grep -q expo-device-hub@ "$DIR/npm.log" && grep -q agent-device@ "$DIR/npm.log" || { echo "the stand-in npm did not run" >&2; exit 1; }
echo "npm ran: $(sed 's/--prefix [^ ]*/--prefix .../' "$DIR/npm.log" | tr '\n' ';')"
# Nothing that ran from this folder may be left.
left=""
for record in "$DIR"/home/.t3/device/hosts/*/hub.json "$DIR"/home/.t3/device/hosts/*/daemon.json; do [ -e "$record" ] && left="$left $record"; done
kill -0 "$(cat "$DIR/forward.pid")" 2>/dev/null && left="$left forward"
echo "left after the server ended:${left:- nothing}"
exit "$status"
