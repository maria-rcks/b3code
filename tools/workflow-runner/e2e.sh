#!/usr/bin/env bash
# A workflow through the built server: a file in the workflows folder, its webhook, parallel steps, a
# question nobody can answer from here, and an agent step. Reads the database for the outcome.
#   tools/workflow-runner/e2e.sh <t3-blood binary>
set -euo pipefail
bin=$1
base=$(mktemp -d); port=4931
mkdir -p "$base/userdata" "$base/workflows" "$base/project"
echo '{"workflowsEnabled":true}' > "$base/userdata/settings.json"
cat > "$base/workflows/e2e.ts" <<'TS'
const { step, sleep, agent, webhook, WebhookRequest, workflow } = T3;
const word = (name: string) => step(name, { returns: Schema.String }, Effect.sleep("200 millis").pipe(Effect.as(name)));
workflow("parallel", { version: 1, payload: WebhookRequest, triggers: [webhook("go")] }, (request) =>
  Effect.gen(function* () {
    const words = yield* Effect.all([word("one"), word("two"), word("three")], { concurrency: "unbounded" });
    yield* sleep("rest", "1 second");
    return { words, body: request.body };
  }),
);
workflow("agents", { version: 1, payload: WebhookRequest, triggers: [webhook("go")], resumeAfter: [] }, () =>
  Effect.all([agent("left", { prompt: "say left" }), agent("right", { prompt: "say right" })], { concurrency: "unbounded" }),
);
TS
"$bin" serve --base-dir "$base" --port $port --host 127.0.0.1 "$base/project" > "$base/server.log" 2>&1 &
server=$!
trap 'code=$?; kill $server 2>/dev/null || true; [ $code = 0 ] || { echo "failed $code"; tail -20 "$base/server.log"; }; rm -rf "$base"' EXIT
db="$base/userdata/statev2.sqlite"
query() { node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1],{readOnly:true});for(const r of d.prepare(process.argv[2]).all())console.log(Object.values(r).join("|"))' "$db" "$1" 2>/dev/null || true; }
for _ in $(seq 100); do [ -f "$db" ] && [ "$(query 'SELECT count(*) FROM workflow_hooks')" = 2 ] && break; sleep 0.2; done
query 'SELECT hook_id, token FROM workflow_hooks ORDER BY hook_id' | while IFS='|' read -r id token; do
  curl -s -X POST "http://127.0.0.1:$port/api/hooks/$id/$token" -H 'idempotency-key: e2e' -d hello; echo
done
for _ in $(seq 100); do [ "$(query "SELECT count(*) FROM workflow_runs WHERE status IN ('completed','paused')")" = 2 ] && break; sleep 0.2; done
query 'SELECT workflow, status, detail, result_json FROM workflow_runs ORDER BY workflow'
query 'SELECT r.workflow, s.name, s.kind, s.status, s.attempts FROM workflow_steps s JOIN workflow_runs r USING (run_id) ORDER BY r.workflow, s.name'
