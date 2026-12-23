# Managed policy

`pkg/policy` reads the administrator's policy file and answers what it allows. The server reads it once at
startup and provides `policy.Policy`; a policy it cannot enforce fully stops the server with exit code 77.

Two kinds of calls:

- **Settings.** Nobody but `settings` lays the policy over settings. Everyone else reads `Settings.current()`,
  which already has locks, provider pins and the clamped default runtime mode.
- **Refusals.** Pure functions over `policy.Policy.document()` (`.None` when unmanaged) return the refusal text,
  or `.None` when the thing is allowed. Use the text as it is: clients and tests know it.

```blood
if policy.mode_denial(policy.Policy.document(), mode) is .Some(why) { fail .Refused { message: why } }
```

In tests: `policy.Policy.Of(policy.unmanaged())`, or `policy.Policy.Of(policy.of_text(json)?)`.

## Enforced here

| Where | What |
|---|---|
| `server` (main, managed.blood) | reads the policy, exit 77; refuses a host or client kind before binding; closes Tailscale Serve routes to this server; writes the fingerprint to `server-runtime.json` |
| `settings` | defaults, locks, provider pins, allowed drivers, ceiling on default runtime modes; refuses writes with `write-managed-setting` and `use-disallowed-provider` |
| `auth` | ends pairings the policy rules out at startup; `auth.refuse_pairing_link()` for every route or command that mints a link |
| `environment` | `managedPolicy` in the server config |
| `providers` | an instance of a driver the policy leaves out is listed unavailable with the reason, is not probed and never starts a session |
| `server` (main) | `T3CODE_CODEX_LAUNCH_ARGS` is dropped from the environment packages read |
| `provider_acp_registry` | refuses to prepare an agent when the ACP registry is not allowed |
| `scheduled`, `workflows` | webhook tasks and hook URLs off, runtime mode ceiling on saved and enabled tasks |
| `folders` | worktree layout commands off, or no thread in Full access |
| `server` (managed.blood) | `Decisions` gives `orch_core` the ceiling for every command that sets a mode or starts a run |
| `server` (policy_cli.blood) | `t3-blood policy show, check, settings, templates` |

## What each owner must ask

TypeScript file on the left, the call that replaces its check on the right. `doc` is `policy.Policy.document()`.

| TypeScript | Owner | Call |
|---|---|---|
| auth/http.ts `pairing-token`, auth/EnvironmentAuth.ts `createPairingLink` | cli (auth routes) | `auth.refuse_pairing_link()`; answer 403 `EnvironmentHttpForbiddenError { message }` |
| auth/McpOAuth.ts, mcp/McpHttpServer.ts, mcp/WorktreeMcpService.ts, mcp/toolkits/pullRequests | mcp | `policy.ceiling(doc)` for the listed modes, `policy.mode_denial(doc, mode)` before a write |
| o2/RuntimePolicy.ts (before every turn) | orch-run | `policy.mode_denial(doc, mode)` then " Switch this thread's mode to continue." |
| o2/ThreadLaunchService.ts, project/AgentSessionImporter.ts, peer/PeerClientPairing.ts | orch-threads, remote | `policy.clamp_mode(doc, mode, modes)`; `.None` means refuse |
| textGeneration/TextGenerators.ts | misc | `policy.restricts_drivers(doc)`: no text generator runs under an allow-list |
| preview/PreviewTunnel.ts | preview | `policy.denied_by(doc, .PreviewTunnel)` beside the `enablePreviewTunnel` setting |
| telemetry/AnalyticsService.ts, cloud/relayTracing.ts, ws.ts `relayTracingAllowed` | misc, remote | `policy.denied_by(doc, .Telemetry)`: record nothing |
| cloud/CloudLink.ts, ManagedEndpointRuntime.ts, http.ts, server.ts (relay client, link reconcile), cli/connect.ts | remote, cli | `policy.allows_connect(doc)`; refuse with `policy.refuse_connect(doc).message()`, unlink at startup, and refuse the connector install with reason `managed_by_policy` |
| cloud/selfUpdate.ts, cli/update.ts | cli, lifecycle | `policy.update_refusal(doc, channel)` and `policy.update_mirror(doc)`, which wins over the environment |
| cli/pair.ts, cli/up.ts | cli | `policy.allows_remote_clients(doc)`; `policy.refuse_remote_clients(doc, detail).message()` |
| cli/project.ts, environment.ts, feedback.ts (offline settings) | cli | provide `policy.Policy.Of(policy.load(...)?)` with `policy.Machine.Live` beside `Settings.Live` |

`limits.browserCookieImport` is enforced by the desktop app, which reads the file itself.

## Proof

- `harness/run.sh <vm> 'T3_BLOOD=... node parity/feedback-cross.ts'`: feedback cards an agent opened on the TypeScript server, answered by each.
- `tools/policy/diff-scrub.sh ~/t3code 100000`: the feedback scrubber, traces and subjects on generated texts.
- `tools/policy/diff.sh ~/t3code 600`: the TypeScript rules and these on generated policies, files and writes.
- `harness/run.sh <vm> 'T3_BLOOD=... node policy.ts'`: both servers under the same policies.
- `tools/policy/cli.sh ~/t3code <t3-blood>`: the `policy` commands of both programs, byte for byte.
- `tools/policy/gen.sh ~/t3code` rewrites `tables.blood` (drivers, their fields, manageable settings) after an
  upstream schema change. The settings diff fails until it is run.
