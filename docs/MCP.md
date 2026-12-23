# MCP

`pkg/mcp` is the `/mcp` server agents connect to, the gateway at `/mcp/up/<name>` to the user's own
servers with its OAuth sign-in, the stdio bridge (`t3-blood acp-mcp-bridge`, `acp-mcp-call`) and the
`mcpGateway.*`, `tools.agentMcpServers`, `mcpApps.*` and `provider.mcpSignIn.*` methods. There is no
`mcp_apps` package: what exists of MCP Apps is two typed refusals in `pkg/mcp`.

## For the other packages

- **A provider session** calls `mcp.SessionDesk.prepare(request, held)` before each turn and `end(setup)`
  when it closes. The answer holds the credential to register as `t3-code` (`issued.endpoint`,
  `issued.authorization_header`), the user's servers with references filled in and gateway routes
  applied, and the skills turned off. The credential stays while it still fits, so compare setups to
  decide whether a running process is stale. `sign_in_required`, `keep_app` (an MCP App's page) and
  `pending_wake` are there too. Only a loop needs what these read, so an adapter needs one service.
- **Orchestration** replaces `mcp.ThreadFacts.None` (project, tool overrides, full access, forge) in
  `pkg/mcp/mcp.blood`. Until then no thread may change the environment and no route survives the
  gateway's recheck in the server.
- **A tool** is ported by a layer that wraps `mcp.Handlers`, answers its names and passes the rest
  on. The caller is already admitted and the arguments already match the schema. Checks that read the
  calling thread or the target (a live caller, runtime mode limits) belong to the handler.

## Live tools

The other 93 answer a typed `OrchestratorMcpFailure` (`orchestration_error`,
`This server does not run <tool> yet.`).

| Live | Needs |
|---|---|
| `tool_search`, `tool_call` | |
| `t3_environment_read` | settings, environment. `machine` is left out, as the schema allows |
| `t3_mcp_servers_read` | settings |
| `t3_mcp_server_update` | settings. Full-access clients only until `ThreadFacts`; no project servers, no `secretRef` |
| `t3_preview_list`, `t3_preview_close` | preview sessions. No server-rendered tabs |

| Waiting on | Tools |
|---|---|
| orch (threads, runs, projections) | `orchestrator_capabilities`, `delegate_task`, `task_status`, `task_cancel`, `create_threads`, `t3_thread_*`, `t3_queue`, `t3_pending_request`, `t3_submit_output`, `t3_background_wait`, `request_secret`, `send_to_user` |
| projects | `t3_project_*`, `t3_worktree_*`, `t3_attachment_*` |
| pull requests, issues | `*pull_request*`, `ci_logs`, `ci_rerun`, `*_issue*` |
| scheduled, workflows | `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now`, `t3_workflow`, `t3_workflow_stop` |
| preview automation, device, html render | `preview_*`, `device_*`, `html_*` |
| remote, peer, theme, feedback | `t3_environment_links`, `t3_environment_link`, `t3_environment_unlink`, `t3_environment_preferences_update`, `t3_theme_*`, `t3_feedback` |

## The catalog

Names, descriptions, schemas and annotations are tuned by evals, so none are written by hand.
`tools/mcp-gen/run.sh <t3code checkout>` asks the TypeScript server, running unmodified with stubbed
services (`rig.ts`), what it lists to every kind of caller in both protocol revisions, and writes
`catalog_gen.blood` with its bytes, each tool's visibility and access rule, and its parameter schema
compiled for `validate.blood`. A new hand-written schema filter or visibility predicate stops the
generator. Run it in a VM and copy the two generated files back.

## Proofs

```sh
tools/mcp-gen/parity.sh ~/t3code                              # in the VM, about 15 s
node tools/mcp-gen/e2e.mjs /tmp/t3-blood /tmp/mcp-probe       # in the VM, about 30 s
```

`parity.sh` sends the same requests to the TypeScript rig and to `tools/mcp-probe` (this package
behind a token that names its caller) and compares status, headers and bytes. Last run: 3455 the
same, 6 different:

- five empty answers (403, 204, 400, 405) carry `content-type: text/plain`, which `pkg/http` adds;
- `server/discover` advertises no `events` capability, since events are not ported.

It also lists 33 tools where TypeScript refused from checks inside the handler, before any service.
The handler's owner has to make those checks.

`e2e.mjs` runs the real server and the probe against a scripted upstream server (`upstream.mjs`:
stdio, HTTP without sign-in, HTTP with OAuth) and a fake Messages API: sign-in over RPC, the gateway
relay with token refresh and sign-out, the `claude` CLI calling a T3 tool, the gateway server and the
stdio server, and the stdio bridge.
