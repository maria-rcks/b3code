# MCP

`pkg/mcp` is the `/mcp` server agents connect to, the gateway at `/mcp/up/<name>` to the user's own
servers with its OAuth sign-in, the stdio bridge (`t3-blood acp-mcp-bridge`, `acp-mcp-call`) and the
`mcpGateway.*`, `tools.list`, `tools.agentMcpServers`, `mcpApps.*` and `provider.mcpSignIn.*` methods.
There is no `mcp_apps` package: MCP Apps live in `pkg/mcp` too (`app_*.blood`).

## For the other packages

- **A provider session** calls `mcp.SessionDesk.prepare(request, held)` before each turn and `end(setup)`
  when it closes. The answer holds the credential to register as `t3-code` (`issued.endpoint`,
  `issued.authorization_header`), the user's servers with references filled in and gateway routes
  applied, and the skills turned off. The credential stays while it still fits, so compare setups to
  decide whether a running process is stale. `sign_in_required`, `keep_app` (an MCP App's page) and
  `pending_wake` are there too. Only a loop needs what these read, so an adapter needs one service.
- **Orchestration.** The tools read threads through `orch_model.Records` and `orch_shell`, decide
  through `orch_model.Orchestrator` (with the caller's modes as the limit) and launch through
  `orch_threads.ThreadLaunch`. Caller and target checks are in `access.blood` and
  `thread_common.blood`.
- **A tool** is a case in one of the layers that wrap `mcp.Handlers` (`Handlers.Threads`, `Work`,
  `PullRequests`, `Issues`, `Preview`, `Device`, `Html`, `PreviewControls`). The arguments already match
  the schema. Checks that read the calling thread or the target belong to the handler.
- **The server is woven:** after adding a service a layer needs, run `node tools/weave/gen.mjs` in a VM
  and commit `pkg/server/weave`. A service whose operations take functions cannot cross worlds, which is
  why the browser host sits in `server.BrowserWorld`.

## Which tools run

All 100 have a handler, and successful answers are compared on both real servers:

| Compared by | Tools |
|---|---|
| `tools/mcp-work/compare.ts` (outside clients) | projects, worktree list, schedules, workflows, theme, environment, MCP server settings, launch, import, link list and unlink |
| `tools/mcp-probe/threads.ts` (an agent and clients) | threads, delegation, attachments, queue, questions, secrets, background wait, feedback, `send_to_user`, `t3_environment_link` |
| `harness/mcp-forge/run.ts` (a fake GitHub) | pull requests, CI, issues, `tool_search`, `tool_call` |
| `harness/runs/tools.ts` (a real Claude turn) | preview, worktree status and handoff, `html_render`; with `DEVICE=1`, the device tools over stand-in device tools |
| `harness/runs/peer-tools.ts` (two linked servers) | `delegate_task`, `t3_thread_*` and `t3_project_*` on a linked environment, `t3_thread_handoff`, `t3_workflow_stop` of a running workflow |
| `harness/mcp-forge/approval.ts` (Claude, `PROVIDER=codex`, and hand-written clients) | `pull_request_create` with push hooks, and opening a new pull request |

## Approving push hooks

`pull_request_create` below full access runs a repository's `pre-push` hooks only once the person
approved them as they are (`client_input.blood`, `vcs/hooks.blood`). Claude and Codex show the question
as an approval card, and for them only the answer in the app counts: a client that replies "accept" by
itself, with a made-up state, or a second time gets nothing pushed.

## The catalog

Names, descriptions, schemas and annotations are tuned by evals, so none are written by hand.
`tools/mcp-gen/run.sh <t3code checkout>` asks the TypeScript server, running unmodified with stubbed
services (`rig.ts`), what it lists to every kind of caller in both protocol revisions, and writes
`catalog_gen.blood` with its bytes, each tool's visibility and access rule, and its parameter schema
compiled for `validate.blood`. A new hand-written schema filter or visibility predicate stops the
generator. Run it in a VM and copy the two generated files back.

## Proofs

In the VM, with `server.main` built as `/tmp/t3-blood` and `mcp_probe.main` as `/tmp/mcp-probe`:

```sh
tools/mcp-gen/parity.sh ~/t3code                                 # catalog and protocol bytes
tools/mcp-gen/automation.sh ~/t3code /tmp/mcp-probe              # preview and device over scripts
node tools/mcp-gen/e2e.mjs /tmp/t3-blood /tmp/mcp-probe          # gateway, OAuth, bridge, claude CLI
T3_BLOOD=/tmp/t3-blood node tools/mcp-work/compare.ts
T3_BLOOD=/tmp/t3-blood node tools/mcp-probe/threads.ts
T3_BLOOD=/tmp/t3-blood node mcp-forge/run.ts                     # through harness/run.sh
T3_BLOOD=/tmp/t3-blood node runs/tools.ts                        # through harness/run.sh; DEVICE=1 too
T3_BLOOD=/tmp/t3-blood node reads/apps.ts                        # through harness/run.sh
T3_BLOOD=/tmp/t3-blood node mcp-forge/approval.ts                # through harness/run.sh; PROVIDER=codex too
T3_BLOOD=/tmp/t3-blood node runs/peer-tools.ts ts-src:ts-src blood:ts-src ts-src:blood blood:blood
T3_BLOOD=/tmp/t3-blood node runs/peer-renew.ts ts-src:ts-src ts-src:blood blood:blood
T3_BLOOD=/tmp/t3-blood node runs/app-notes.ts ts-src blood
```

`parity.sh` gives 3445 answers the same and 6 different:

- five empty answers (403, 204, 400, 405) carry `content-type: text/plain`, which `pkg/http` adds;
- `server/discover` advertises no `events` capability, since events are not ported.

The differences left elsewhere, each with the package it comes from:

- `t3_workflow` `signal` takes a value the wait cannot read, where TypeScript refuses it at once
  (`workflows`, 5 rows of `compare.ts`).
- `t3_thread_read` leaves out a tool item's `output` where TypeScript keeps a stored `null`
  (`contracts`).
- A `restart` send can answer `started` where TypeScript answers `steered`, and the thread then holds
  one item fewer (`orch_run`).
- `orchestrator_capabilities` lists a different constraint for a provider without an adapter
  (`providers`).
