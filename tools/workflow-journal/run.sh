#!/usr/bin/env bash
# Starts a server (either one) on a base dir holding fixture.ts and fires its webhook, leaving runs
# parked on a question. The server stays up until it is killed.
#   run.sh <base-dir> <port> <webhook body> -- <server command...>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base=$1 port=$2 body=$3; shift 4
mkdir -p "$base/userdata" "$base/workflows" "$base/project"
[ -f "$base/userdata/settings.json" ] || echo '{"workflowsEnabled":true}' > "$base/userdata/settings.json"
cp "$here/fixture.ts" "$base/workflows/fixture.ts"
setsid "$@" serve --base-dir "$base" --port "$port" --host 127.0.0.1 "$base/project" > "$base/server.log" 2>&1 &
echo $! > "$base/server.pid"
node - "$base/userdata/statev2.sqlite" "$port" "$body" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const [db, port, body] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const query = (sql) => {
  try {
    const d = new DatabaseSync(db, { readOnly: true });
    const rows = d.prepare(sql).all();
    d.close();
    return rows;
  } catch {
    return [];
  }
};
(async () => {
  let hook;
  for (let i = 0; i < 300 && !hook && body !== "-"; i++) {
    hook = query(`SELECT hook_id, token FROM workflow_hooks WHERE hook_id = 'wf-${process.env.WJ_FLOW ?? "journal"}.go'`)[0];
    await sleep(200);
  }
  if (!hook && body !== "-") throw new Error("no hook appeared");
  if (body !== "-") {
    const answer = await fetch(`http://127.0.0.1:${port}/api/hooks/${hook.hook_id}/${hook.token}`, { method: "POST", body, headers: { "idempotency-key": body } });
    console.log(answer.status, await answer.text());
  }
  const until = process.env.WJ_UNTIL ?? "SELECT 1 FROM workflow_waits WHERE request_json IS NOT NULL AND signalled_at IS NULL";
  for (let i = 0; i < 300; i++) {
    if (query(until).length) return;
    await sleep(100);
  }
  throw new Error(`never reached: ${until}`);
})();
JS
