#!/bin/bash
# Runs the same commands with the TypeScript CLI and t3-blood, each in a throwaway home, and prints
# what differs. Usage: compare.sh <t3-blood binary> [t3code checkout]
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
BIN=$1; TS=${2:-$HOME/t3code}/apps/server/src/bin.ts
ROOT=$(mktemp -d /tmp/cli-b-compare-XXXX); trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/bin"; cp "$BIN" "$ROOT/bin/t3"
same=0; differ=0
strip() { sed -E -e 's/^\[[0-9:.]+\] //' -e '/^ +at /d' -e 's/ \{$//' -e '/^  \[cause\]:/d' -e '/^\}$/{N;/exit/!b};s/^\}\n//' -e '/runs from a Node script/d' -e "s#$ROOT/(ts|blood)#HOME#g" -e "s#t3@[0-9][0-9A-Za-z.-]*#t3@VERSION#g"; }
run() { # <ts|blood> <args...>
  local who=$1; shift
  local home=$ROOT/$who; mkdir -p "$home"
  local -a prog=("$ROOT/bin/t3"); [ "$who" = ts ] && prog=(node "$TS")
  (cd "$home" && env -u SSH_CONNECTION -u SSH_TTY -u SSH_CLIENT HOME="$home" PATH="$(dirname "$(command -v node)"):$ROOT/bin:/usr/bin:/bin" ${EXTRA:-} "${prog[@]}" "${@//HOMEDIR/$home}" </dev/null; echo "exit $?") 2>&1 | strip
}
check() {
  local a b; a=$(run ts "$@"); b=$(run blood "$@")
  if [ "$a" = "$b" ]; then same=$((same + 1)); echo "same    t3 $*"; [ -n "${SHOW:-}" ] && echo "$b" | sed 's/^/          /'
  else differ=$((differ + 1)); echo "DIFFER  t3 $*"; diff <(echo "$a") <(echo "$b") | sed 's/^/          /'; fi
}
for c in "service" "service install" "service restart" "service uninstall" "service status" "service protect" "service update" update install uninstall app up status __service-preflight __service-launcher; do check $c --help; done
check service status
check service status --base-dir HOMEDIR/other
check service restart
check service uninstall
check service protect --undo
check service protect
check service bogus
check status
check status --json
check status --json --base-dir "HOMEDIR/with space"
check up
check up --connect
check up --no-lan
check up --lan=maybe
check app
check app ./project
EXTRA="SSH_TTY=/dev/pts/9" check app
check app --base-dir HOMEDIR/x /tmp
check uninstall
check uninstall --yes
check update 1.2
check update not-a-version
check update 0.0.1
check update --channel weekly
check update --channel preview --github-token ""
check __service-preflight --database-path HOMEDIR/none.sqlite --launcher-protocol 4
check __service-preflight --database-path HOMEDIR/none.sqlite --launcher-protocol 3
check __service-preflight --database-path HOMEDIR/none.sqlite --launcher-protocol 9
echo "not a database" > "$ROOT/bad.sqlite"
check __service-preflight --database-path "$ROOT/bad.sqlite" --launcher-protocol 4
for sql in "" "insert into effect_sql_migrations(migration_id,name) values(9001,'FromTheFuture')" "update effect_sql_migrations set name='Other' where migration_id=(select max(migration_id) from effect_sql_migrations)"; do
  rm -f "$ROOT/db.sqlite"; node "$HERE/seed-history.mjs" "$(dirname "$TS")" "$ROOT/db.sqlite" "$sql"
  check __service-preflight --database-path "$ROOT/db.sqlite" --launcher-protocol 4
done
check __service-launcher
echo "$same same, $differ differ"
[ $differ = 0 ]
