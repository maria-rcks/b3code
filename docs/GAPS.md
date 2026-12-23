# Gaps

## foundation (core, rpc, web, auth, environment, server)

- **HTTP answers are not compressed**, which costs bandwidth on remote links, not correctness. The RPC socket is
  (`permessage-deflate`, `vendor/deflate`); the packages' own sockets (`web.Sockets`: device, preview, browser) do not offer it.
- **IPv6.** `pkg/http` listens on IPv4 only; `--host ::1` is refused with a message, and `--lan` judges IPv4 peers.
- **Defect texts** for undecodable payloads and invalid JSON are worded differently from Effect's. Effect also decodes a
  payload before it checks the scope; only `server.getNpmRelease` does so here.
- **macOS** label and machine kind come from `scutil`, `ioreg` and `sysctl`. The code is compiled for Linux here and
  was never run on a Mac, and neither was the older-service check's `launchctl` side.
- **Older-service and legacy-owner checks** are proven for the legacy owner (a live process refused, a reused id
  accepted); no pre-lock service was installed to run the older-service check against.

### Environment capabilities left off

Every other flag of `ExecutionEnvironmentCapabilities` is set by the package that serves the feature, after a
comparison with the TypeScript server (parity, the decision goldens, or `harness/runs`).

| Flag | Why it is off | To turn it on |
|---|---|---|
| `pullRequestStackActions` | No comparison runs a stack action to success; `harness/pulls` only covers its refusals. | A fake forge with stacks. |
| `issueTrackerAccounts` | `issueTrackers.connect` only reaches its error path: no Linear or Jira stand-in. | A fake tracker for parity. |
| `mcpHostedApproval` | No comparison approves a sign-in over a T3 Connect address. | A step in `harness/connect.ts`. |
| `fastWorktreeCheckout` | macOS only, and nothing was run on a Mac. | A Mac run of the vcs comparisons. |
| `voiceTranscription` | No local speech engine; see speech. | See speech. |

`serverBrowser` rests on `tools/server-browser/e2e.mjs` on two servers, and `localServerStop` is Linux only, where
local servers are found.
- **Auth routes.** Missing: `pairing-token`, pairing link and client revocation, T3 Connect devices, everything under
  `/oauth/mcp`, `subscribeAuthAccess`, the reusable dev token and desktop bootstrap tokens. `Auth.revoke` exists and
  closes a session's sockets, but only re-pairing a browser uses it.
- **The packages' own WebSockets** (`web.Sockets`: device hub, preview tunnel, browser stream) do not offer `permessage-deflate`;
  the TypeScript server compresses those too. The RPC socket does.
- **Compressed messages are shared between clients only when the bytes and the history they point into are equal.** Clients
  that numbered their requests differently get their own. The protocol's shared window allows no more.
- **Bodies in pieces** of more than 16 MB are sent as they are; TypeScript compresses them while it streams.
- **JSON nested deeper than 128 levels** is refused with a defect (`std.json`'s limit); `JSON.parse` takes thousands.
- **Defect texts.** 85% of 7,495 sampled bad payloads are refused in Effect's exact words (`harness/wire/payloads.ts`). The rest
  leave out `| null` for optional fields, name another of several problems, or come from handlers that read the payload
  leniently: `provider.auth.*`, `provider.consumeResetCredit`, `provider.chatgpt.*`, `workflows.saveDefinition`,
  `server.getProviderRuntimeModeLimits` accept 372 payloads TypeScript refuses.
- **Half a character** (a lone surrogate) in a message becomes U+FFFD; an answer that quotes it differs in that character.
- **`--host` takes addresses and `localhost`,** not other names, which Node resolves.
- **Paths.** `/../x`, `%00` and `%5C` answer 404 where TypeScript serves the web app; a broken escape answers 400 instead of 404.
- **`serve` output.** `serve` prints the pairing URL but no QR code or app link. The flags are parsed into
  `core.ServerInfo`; what each one does is the server's part.
- **Startup.** No older-service check, legacy-owner check, expired-upload sweep, no-copy-on-write
  mark. The lock file is not watched for being replaced.
- **Machine kind and label** are detected on Linux only.

## t3cli (the command line)

- **`--wizard`** is refused. It needs Effect's interactive prompts.
- **Log lines** name fiber 2 always, and an error's JavaScript stack and `[cause]` block are not printed.
- **Automatic port under WSL** does not ask Windows which ports it uses.
- **Command wording** assumes a standalone program: a copy started by `npx`, `pnpm dlx` or `bunx` is not recognized.
- **`__claude-history` and `__speech-worker`** are refused. They are helpers the TypeScript server starts for itself (the Claude
  SDK's history functions, a speech model in a worker process); this server does not start them.
- **`__speech-worker --help`** prints help; the TypeScript CLI run from source fails on it.

## service, update and storage (cli, lifecycle, service, storage)

A native binary is not an npm package, so what "a release" is differs:

- An update downloads `<base>/v<version>/t3-<version>-<platform>.tar.gz`, checks it against that release's `SHA256SUMS` and
  unpacks one executable, `t3`, into `runtime/versions/<version>/`. That is the layout of the TypeScript project's own
  standalone archives, and the default base is that project's GitHub releases. **No native releases are published**, so an
  update from the default base installs the TypeScript server. Until native archives exist, set `T3CODE_RELEASE_BASE_URL`
  to where they are. Needs a release job that builds and uploads them.
- The version of a track is still looked up in the npm registry (`t3@latest`, `t3@nightly`), which names TypeScript releases.
- `t3 install` puts the running standalone binary on PATH as TypeScript does. There is no offer to install on a first run:
  that belongs to `npx`, `pnpm dlx` and `bunx`.
- macOS and Windows: the service commands, the launcher and reclaim were only run on Linux.

## agentproc

- Linux only: exit readiness uses `pidfd_open` and the fcntl constants are Linux's. macOS needs `EVFILT_PROC` and its own values.
- Descendants are found through `/proc/PID/task/TID/children`; a kernel built without `CONFIG_PROC_CHILDREN` has no such file, and only the process group is stopped there.
- `provider_claude` does not yet pass `Spec.state_dir` or call `work`/`settle`, and no server calls `agentproc.claim` at startup, so records are written and reaped only once those callers are wired.

## provider_claude

The adapter reproduces the TypeScript event stream for the 37 recorded Claude transcripts, and covers 176 of the 182 cases of
`ClaudeAdapterV2.test.ts` and 13 of the 14 of `ClaudeAgentSdkQueryRunner.test.ts`: `pkg/provider_claude/testdata/adapter_cases.tsv`
names the test for each case, or why there is none. What differs:

- MCP: an app tool that finishes between turns, before its continuation turn starts, keeps a plain row. `${NAME}` references read the server's environment, not the login shell's.
- While a transcript is waited for (at most 500 ms, only when an agent ended before its last lines were flushed) the session thread
  takes no operations. TypeScript holds the CLI's messages for as long, but answers other calls.
- A turn can start Claude while `server.updateProvider` replaces it: `providers.Maintenance` keeps only two updates apart. Needs a lock that starting turns share.
- Native protocol logs (`providerEventLoggers`), and with them the logged `--settings` key names.
- A stalled start is tried a second time, as in TypeScript, but the turn is already running then: it ends as failed instead of not starting.
- A Claude too old for a catalog model keeps the first wording of the upgrade message once the newest version is known:
  `scope_upgrade_message` has no caller, because `providers.Drivers` has no step after the version advisory is filled.
- The context window shown before a session opens comes from the bundled models, not the fetched manifest. Turns use the fetched one.
- Finding Claude behind Windows launcher shims (npm, pnpm, WinGet). `agentproc` does not run on Windows; the lookup needs
  Windows path rules and `PATHEXT`.
- With gateway model discovery on, a status check takes the discovery grace (3 s by default) longer: the CLI is kept alive before
  the answer is returned, where TypeScript returns first and stops the CLI later. Needs a background task that owns the process.
- Model routes compare the user, project, local and managed settings files. The agent SDK also reads managed settings from macOS
  and Windows device management and from its remote cache; a turn is routed as if those were absent. They are the same for every
  folder, so they matter only when they override a project's model settings.
- Plugin names compare lowercased but without Unicode NFC, which Blood has no function for. Skill names with letters outside ASCII
  sort by byte, not by `localeCompare`.

## provider_codex and codex_session

`provider_codex` replays 212 recorded sessions of the TypeScript adapter (`tools/codex-golden`): its own 189 tests and all Codex replay
fixtures. `pkg/codex_session/live/run.sh` drives a real, signed-out `codex` against a fake Responses API, and
`PROVIDER=codex node runs/scenarios.ts <server>` runs whole turns through a server (`DUMP=<dir>` writes every stored row).

- **What the recordings do not say.** Events, frames and results are compared as three ordered streams, not as one; a child thread's
  `thread/read` and `thread/resume` are compared as a set; what follows the very last input is not checked.
- **A command the person stops** from the process list is reported as one that ended by itself, and wakes the agent:
  `terminal` and `processes` have no counterpart of `PortDiscovery.watchAgentCommandStops` to call `Core.command_stopped`.
- **Codex versions.** A version T3 does not support is not refused at the handshake: nothing hands the adapter the manifest's rules.
- **An MCP app that fails to show** keeps its stored page until the thread is deleted.
- **Pictures a reply embeds** are found by scanning for Markdown links, not by parsing the Markdown.
- **The native protocol log** (`logs/provider`, with its redaction) is not written.
- **Malformed notifications** are read field by field; TypeScript drops one whose shape does not fit its schema.
- **A signed-in account** was never used: rate limits, plans, reset credits and the token broker met only fakes.

## codex_host

`tools/codexproof/compare.mjs` runs this driver and the TypeScript one on the same isolated homes with a real `codex` and compares every
field, the shadow home's files and what the child receives.

- **Usage windows.** The read and its failures are done, but turning Codex's rate limits into windows is `provider_codex`'s
  `usage_limits.blood`; until it lands a signed-in ChatGPT account shows "not available on this server yet".
- **Model manifest and updates.** `apply_catalog` and `maintenance.blood` hold the Codex rules; nothing passes a manifest in or looks up
  versions yet, so legacy marks, "needs a newer Codex" and update offers are missing.
- **Managed accounts** (`setupMode: "managed"`) pass down the driver chain to `codex_account`.
- **A signed-in ChatGPT account** was only tested with a fake `codex`: two-pass catalog, usage and reset credits have not met the real backend.
- **Replies** are checked field by field where T3 Code reads them. A field it ignores with an unexpected type fails the TypeScript probe
  and not this one.
- **The child's `PWD`, `OLDPWD` and `_`** are the wrapper shell's, not the server's. Everything else it receives is the same.
- **Login changes** are found by looking at `auth.json` and its folder once a second instead of a file watch.
- **Linux only**: finding what a child still runs reads `/proc`, and Windows shims are not resolved.
- Transcript usage (`codexUsage.ts`, `CodexUsageHistory.ts`) is in `usage`, not here.

## provider_cursor

**Running a turn needs `@cursor/sdk`, a Node package this server does not contain.** Without a worker, opening an agent
fails with the runner error `worker.launch` / `CursorSdkUnavailable` and the instance's status is `error`, not `ready`.

- What: TypeScript also runs the SDK in a child, `t3 __cursor-sdk-worker`, over newline-delimited JSON. `worker.blood` speaks
  that protocol completely. Name a command in `T3CODE_CURSOR_SDK_WORKER`, a JSON array such as
  `["t3","__cursor-sdk-worker"]` from an installed T3 Code CLI, and everything below works.
- Why the SDK's own protocol is not spoken from Blood. The transport could be: Connect with protobuf to
  `api2.cursor.sh`, `agent.v1.AgentService/Run` (HTTP/2, both ways) or `RunSSE` plus `aiserver.v1.BidiService/BidiAppend`
  (HTTP/1.1). But the client of that stream *is* the local agent. Cursor's server sends the model's work back as requests
  the client must carry out: `ExecServerMessage` has 34 kinds (shell with streaming and background, read, write, delete,
  grep, ls, diagnostics, MCP calls and resources, hooks, sub-agents, allowlist and Auto-review checks, computer use), and
  `KvServerMessage` stores the conversation as blobs on this side. Each run also uploads a `RequestContext` of about 45
  fields: rules, skills, hooks, plugins, repository and permission state, all collected by the SDK. The protocol has 419
  message types in 52 modules with no published schema, in a 6.6 MB minified bundle that changes with each release, plus the
  `cursorsandbox` and `rg` binaries and tree-sitter grammars for the shell allowlist.
- What it would take: extract the schemas for a pinned SDK version and generate codecs; port the executors, the
  Auto-review and allowlist checks, hooks, rules, plugins, the MCP client and the SQLite and blob store; then test against
  Cursor's service with a paid account. Roughly a second agent CLI. A partial client is unsafe: skipping a permission
  check would run commands the user's policy forbids.

Also missing or different:

- Wakes for finished background commands are produced (`Out.Wake`) but dropped by `Cursor.Adapters`: `SessionHost` has no
  way in for a continuation request.
- User-configured MCP servers do not reach the turn: `mcp.Credentials` gives T3's own server only. The adapter passes on
  `tools.servers` when a host fills it in.
- The worker does not run in an agent scope (no memory cap) and is not recorded for a later server to stop, though the
  `agentproc` watcher ends it with this one. Native protocol logs are not written.
- `localeCompare` for skill names covers ASCII order only. `CursorSdk.ts`'s guards against the SDK's unhandled rejections
  live in the worker, so they come with it.
- Account usage is scheduled by `usage`. Its requests do not use a proxy, and a large account's pages were only tested
  against stubs.
- Text generation returns the raw reply; decoding the JSON and asking once more is the caller's part.
- Never run: anything against Cursor's real service. The browser sign-in's HTTP steps are tested one by one with stubs.

## forge_gitcafe

- `forge.Settings.secret` gets a secret reference as its JSON text (`{"provider":...,"reference":...}`). `Settings.Live`
  returns it unread, which GitCafe reports as an unresolved secret, as TypeScript does when the provider cannot be
  read. The server's settings layer has to answer it with `secrets.Resolver`.
- Tracing attributes (`gitcafe.list.*`, `http.response.status_code`) are not recorded; there is no span API here.
- `rerunChecks` starts runs one after another, where TypeScript starts two at a time.
- `forge.Git` relies on git's own `config.lock` and a retry instead of the TypeScript's lock per repository, and does not
  apply the repository-hooks policy.
- Not proven against TypeScript, only ported: the 30 s request, 10 s `cafe`, 5 s probe and 30 s repository admission
  timeouts, the 5 minute and 10 second lifetimes of tokens, and a source file whose text passes 1 MiB while its `size` does not.
## provider_pi

The adapter reproduces the TypeScript events, call results and outbound records for the 8 recorded sessions and for the
115 recorded unit cases in `testdata/unit` (3 more, with 57 MB of images, were replayed but are not committed). Only
clock values and random ids are normalized. In a case where the TypeScript test cancels a waiting call, that call's own
outcome is not compared: `SessionHost` cannot cancel an operation. Not ported or not connected:

- **Running in the server.** `Pi.Adapters` and `Pi.Host` are not in the registry: nothing there implements
  `orch_model.SessionHost` yet. Add both, `Pi.Adapters` after `orch_model.Adapters.None`, once `orch_run` does.
- **Turns for work Pi starts by itself.** The adapter buffers it, adopts it into a turn and can drop it
  (`wake_is_current`, `clear_wake`), but the interface has no way to ask for a continuation turn, so `Pi.Host.offer_wake`
  declines and the session ends with the TypeScript text for unowned work. Needs a request on `SessionHost` and two
  operations back.
- **MCP credentials** are issued by `Pi.Host` with default capabilities. The TypeScript session manager decides about
  browser tools and subagents; pass its credential in through `OpenSession` when it exists.
- **Workspace commands** (`workspace_commands`) have no caller yet: the per-folder snapshot belongs to `providers`.
- **Compatibility policy and updates.** No check refuses a Pi version the policy rates broken, and there is no version
  advisory or `pi update --self` / npm / mise maintenance: `providers` has no such services yet.
- **Port discovery** is not told that an agent runs (`trackAgent`).
- **Windows**: process trees, `PATH` lookup and home variables follow Linux only.
- Text that JavaScript would cut inside a surrogate pair loses that character instead: strings here are UTF-8.

## provider_opencode

The OpenCode 1.x adapter reproduces the TypeScript events, call answers, outbound requests and clock values of all 7 recorded
transcripts (only random ids are mapped, one to one), and ran live against OpenCode 1.19.5 (`pkg/provider_opencode/live/run.sh`).
OpenCode 2 instances are passed down the chain; `provider_opencode2` answers for them. Missing:

- **A turn through the whole server is not proven.** A server trimmed to accounts, settings and providers shows the OpenCode card and
  stops its processes on SIGTERM (`live/server_turn.ts OPENCODE blood card`). With orchestration, `blood build server.main` runs out
  of memory at a 16 GB limit even with OpenCode and Replay as the only providers. Turns are proven one level down, through
  `orch_model.Adapters.run` (`live_host`). Once main builds, run `live/server_turn.ts` without `card`.
- **`https://` servers.** `Link` speaks plain HTTP on a nonblocking socket; a configured `https` address fails with a message that
  says so. It takes TLS under `pkg/provider_opencode/link.blood` (`vendor/http/tls` has the streaming side).
- **Continuation runs.** When OpenCode starts a turn by itself to report background work, the adapter offers it through
  `Host.offer_continuation`, which answers false: `orch_run` has no request for one. The adapter then stops that work, as the
  TypeScript adapter does when nobody takes the offer. The offer carries what a `provider-runtime.continue` effect needs.
- **The user's own MCP servers and skill switches.** `Host.disabled_skills` is empty, and only T3's MCP server is added to a session.
  No package publishes either for a thread yet.
- **Version policy.** `Host.broken_version` answers null and the health check does not ask either: a release the compatibility
  policy rates broken is not refused. `providers` has no lookup for it.
- **Subagent threads from before ids were hashed** get a new child thread instead of the stored one: the lookup by native session is
  not in `orch_model.Records`.
- **Native protocol log.** TypeScript can write every OpenCode event to a log for debugging; nothing here does.
- **`opencode-servers/*.json`** (`OpenCodeServerLedger.ts`) is neither read nor written. `agentproc` records replace it, so a server
  that a crashed TypeScript T3 left behind is not cleaned up by this one, nor the reverse.
- **Models of a project's own `opencode.json`.** The health check reads the catalog of T3's own folder. `driver.ts` also publishes
  per-project snapshots, republishes a catalog that OpenCode fills after startup, and keeps the last good one when a check fails.
- **Updates.** The card has no update advice or command (`openCodeUpdateFor`: native installer, npm, bun, Homebrew paths), so
  `server.updateProvider` cannot update OpenCode.
- **Error text.** The cause of a failed resume inside `ensureThread` is one flat string instead of nested causes.
- **Whitespace.** Trims cover the characters of JavaScript's `trim` that OpenCode output was seen to hold, not all of Unicode's.

## provider_opencode2

The OpenCode 2 adapter reproduces the TypeScript events, call answers and outbound requests of all 23 recorded scenarios and of
108 of the 110 sessions its unit tests open. It ran live against OpenCode 2.6.7, killed server included
(`pkg/provider_opencode2/live/run.sh`), and the short server stored the same five runs as the TypeScript server
(`harness/opencode2.ts`). In the compared streams, clock values the recordings hold as 1970 are blanked and random ids are matched
by order. Missing:

- **It is not in the registry**, which is frozen (docs/STATUS.md has the line).
- **`https://` servers.** `Conn` in wire.blood speaks plain HTTP on a nonblocking socket; an https address fails with a message that
  says so. It takes TLS under `Conn` (`vendor/http/tls` has the streaming side).
- **Status, updates and the model list in Settings.** `providers.Drivers` has no layer for OpenCode 2: `load_catalog`,
  `read_usage_limits` and `Generation` answer its questions, but nothing builds the `ServerProvider` from them, watches the catalog
  or reads per-folder models. OpenCode 1 and 2 are one driver, so `provider_opencode`'s layer is the place to call them.
- **Continuation runs.** When OpenCode starts a turn by itself to report background work, `Host.offer_continuation` only logs it:
  `orch_run` has no request for one. The request is complete.
- **Results T3's own tools kept.** OpenCode's code mode hides what `send_to_user` and `html_render` returned; TypeScript takes them
  back from its MCP server. `pkg/mcp` keeps none, so `Host.take_tool_result` and `take_html_render` answer null, and such a call
  shows its input only.
- **Replacing an outdated background service** (`OpenCode2Service.ts`), the servers ledger, and token usage read from OpenCode's own
  database for the usage page are not ported. A server left by a crashed T3 is not found again.
- **Two recorded cases are not played**: both cancel the caller while a steered message is being sent, and a call here cannot be
  cancelled by its caller.
- **Calls waiting at once.** One session thread serves everything. While a request waits, other operations and events are handled on
  top of it, two deep; a third operation waits, and an outer request's answer is picked up after the inner one ends.
- **Time limits TypeScript leaves out.** A request with none there ends after 10 minutes here, or 1 minute when it holds the
  session's events.
- **Replies are read by field.** Events are checked strictly as TypeScript's schemas do; of other replies only the used fields are.
- **Skill names after a currency sign.** `$skill` handling knows the common currency signs, not all of `\p{Sc}`; `trim` removes ASCII
  white space only.

## provider_muse

The adapter reproduces the TypeScript events, call answers and outbound frames of all 8 recorded Muse transcripts, with ids and
clock compared as they are, and ran live against Muse Code 1.5.4 (`pkg/provider_muse/live/run.sh`). The one field left out of the
contract round trip is `providerThread.contextUsage.updatedAt`: the TypeScript adapter sets it, the schema drops it. Missing:

- **The whole server with Muse is not proven**, because `server.main` does not build (docs/STATUS.md). A conversation through a server
  is: the short server (`pkg/server/turns.blood`) with Muse and `mcp` in place of Claude ran three turns over the WebSocket API with
  the real CLI and a faked model API: a streamed reply, an approved command, and a turn that remembered the first. The model was
  offered T3's MCP tools; no turn has called one.
- **Device tools' environment.** `mcp.SessionSetup` has no `agentDeviceEnvironment` (the `agent-device` folder for `PATH`), so
  `with_device_tools` has nothing to add and is not called.
- **Continuation runs.** When Muse starts a turn itself to report background work, `Host.Server.offer_continuation` only logs it. The
  request is complete; orch_run has to turn it into a `provider-runtime.continue` effect. The frames stay held for the next turn.
- **Text extracted from documents** (`DocumentText.ts`) is not named beside an attachment's path.
- **Usage limits show at the next status check**, not at once: `providers.Registry` has no way to change a snapshot without a probe.
  Usage history (transcripts, Muse's home) is in `pkg/usage`.
- **Updates.** `update_plan` says how the official launcher updates itself, but `server.updateProvider` has no runner. Installs
  owned by mise are not recognized: they get Meta's release channel instead of mise's answer, and no update command.
- **A text generation request** (`generate_json`) cannot be cancelled before its 3 minutes.
- **AppImage variables** (`stripAppImageRuntimeEnv`) are passed on to Muse.
- **The provider event log** is off: `Config.log_native` emits the records, nobody writes them.
- **Windows**: launcher shims under `cmd.exe` and verbatim workspace roots. `agentproc` is Linux only.
- Small differences: a last line without a newline is read instead of reported; the wait before an overloaded turn start is sent
  again is half the SDK's ceiling, not random below it; URLs in failure texts are normalized by hand, not by a WHATWG parser.

## contracts

Where `pkg/contracts` differs from the Effect schemas, or does not cover something:

- Strings are UTF-8: a lone surrogate (which JavaScript keeps) decodes to U+FFFD.
- `Schema.Struct({})` hands back whatever non-null value it was given; `contracts.Empty` and the empty structs write `{}`.
- An `optional` key that arrived as `null` is left out when written again; TypeScript writes `null` if the object still holds the key.
- `DateTimeUtc` reads ISO-8601 forms only. JavaScript's `Date.parse` also takes forms such as `March 5, 2020`.
- Speech dictionary uniqueness lowercases but does not apply Unicode NFC. It needs a normalizer in Blood.
- The URL checks (`http_url`, base URL, https feed URL) split the string by hand instead of running a WHATWG URL parser.
- Nesting deeper than `std.json.MAX_DEPTH` (128) is refused; the TypeScript codecs have no such limit.
- Encoders trim as the schemas do but run no checks: an invalid value built in Blood is written as is.
- `contracts.RpcMethod.scope()` is the base scope. The payload-dependent rules of `requiredScopesForRpcCall` (settings patches, asset resources, sign-out prompts, secret references) belong to the server and are not generated.
- Effect RPC's envelope (request, chunk, exit) is not a schema here. Provider adapter events are TypeScript-only types in `apps/server`, as are its persistence row schemas: neither is generated.
- The notification and background-task kind lists in `rewrite.blood` are written by hand; a new kind upstream must be added there (the corpus catches it).
- The corpus run of 2026-12-23 had 2 mismatches in 214,000: a `"NaN"` interval in `BackgroundActivityOverrides` is kept where TypeScript makes it 0,
  and one sampled `ServerConfig` (with an issue index of 5.5e31) is accepted where TypeScript refuses it.
- Decoding is slower than `@derive(std.Json)` on the same struct (see docs/CONTRACTS.md). One pass could go by making the readers check punctuation themselves instead of validating the text first.

## db (vendor/bsqlite/engine, pkg/db)

Every statement the TypeScript server runs works, checked by replaying what its own tests sent to `node:sqlite`. SQL it
does not use is refused with SQLite error 1 and a message, never ignored, except where noted:

- **Temporary objects, views, `CREATE TABLE AS`, STRICT and generated columns, REINDEX, `RIGHT`/`FULL`/`NATURAL` joins,
  column renames, conflict clauses inside table definitions.** Each needs its own parser and executor work; temporary
  triggers would need a second in-memory schema. Only the TypeScript tests use any of them.
- **ATTACH.** `t3 doctor` counts records left only in the old database with it. Here: open both files with `db.open` and
  compare the ids. The doctor commands themselves are not ported.
- **`printf`/`format`** and JSON5 input are unknown to the engine.
- **`ANALYZE` does nothing** (the server deletes its statistics anyway); the planner always uses SQLite's no-statistics guesses.
- **Accepted and ignored pragmas:** `cache_size`, `mmap_size`, `temp_store`, `journal_size_limit`, `checkpoint_fullfsync`,
  `optimize`, `query_only`. So the log file keeps its largest size until the last close, and on macOS a checkpoint does not
  flush the drive's cache.
- **Foreign keys** are checked at the end of each statement; `DEFERRABLE INITIALLY DEFERRED` is treated as immediate, and
  `SET DEFAULT` and `ON UPDATE` actions are refused. The schema has none.
- **Windows** over grouped rows and frames other than the default, `ROWS UNBOUNDED PRECEDING` and the whole partition; `ORDER BY`
  inside a recursive common table.
- **FTS5** covers the server's one table shape (contentless, `contentless_delete=1`, trigram). A scan of the search table without
  `MATCH`, ranking and auxiliary functions are refused. Segments merge whole at 16 rather than in small steps, so one commit
  in many takes longer.
- **Durability** was tested by killing the process, not by cutting power.
- **Fairness.** A Blood writer that never pauses can starve a waiting `node:sqlite` writer past its 5 s timeout, because SQLite's
  own retry sleeps up to 100 ms between tries. With 5 ms between transactions both made progress.

## orch_threads

Ported and wired: checkpoints of a thread's folder and of every tracked repository and submodule it reaches
(baselines, captures, diffs, rewind), the kept capture index, the time budgets and git's object publishing.
`tools/checkpointproof/run.sh` compares them with the TypeScript services: refs, commits, trees, object modes, recorded
events, diffs and the folders after a rewind; both servers can take over each other's kept index.
`harness/checkpoint-turns.ts` compares what a client reads after Replay turns. Also `agentSessions.scan` and `import`
(`compare-sessions.ts`, parity); the V1 thread importer at startup, in the background, before commands and before
history reads (`tools/legacyproof`, `harness/legacy.ts`).

Not ported. Nothing below is blocked by a missing interface; it is unwritten. In the order to do it:

Thread launch is in (`orch_threads.ThreadLaunch.Live`): `launch`, `retry_preparation`, `prepare_run`,
`check_worktree_base`, `is_non_git`, `resolve_client_strategy`. `harness/parity/launch-rows.ts` compares the stored
rows of both servers; the one known difference is `contracts` writing `null` for a provider thread's unset
`contextUsage`, `nativeMetadata`, `goal` and an empty `pendingBackgroundTasks`.

Launch gaps:

- Checkout progress jumps to 100 and submodule paths are not listed while git runs: only one `vcs.Lines` can be
  wired and `git_actions` holds it.
- A cancel does not interrupt the model call that names the branch; its result is dropped.
- `scheduled.Launcher.consume_secret` answers an error: `workflows` owns that layer.

Rollback, settlement, fork, context handoff and provider switching, deletion, resource cleanup, thread import and
native history import are in. `harness/lifecycle-cross.ts` runs them through `server.main` and the TypeScript server
from the same database and repository and compares rows, files, refs and the prompts the model got.

Gaps there:

- Turn start does not do two recoveries of the TypeScript server: Codex refusing a stored native history, and a native
  session found gone only when the prompt is sent (ACP agents that restart under a loaded thread).
- A handoff's size budget takes no model window from the adapter (`getModelContextWindow`), and the prompt does not
  carry `inlineContextLength`.
- A turn after a server restart is not told what background work the restart cancelled.
- A rewind on a provider instance that was turned off is accepted by both servers; no shipped provider refuses a rewind
  by capability, so that refusal has no run.
- `provider_replay` differs from the ACP adapter in item ids, tool output, plan status and turn token usage; a new
  session in the same agent process also goes on in its recorded turns instead of starting over.
- After a turn's checkpoint Blood stores no `checkpoint.capture` command receipt; TypeScript does. Claude sessions also
  report `provider-session.updated` once less on a turn after a switch or fork.
- `contracts` leaves out `opens` on a thread where TypeScript writes `null`.
- `contracts` writes `null` for a provider thread's unset `contextUsage`, `nativeMetadata`, `goal` and an empty
  `pendingBackgroundTasks`.

Pull request discovery, sync and watch, delegated task questions and stops, worktree branch sync and thread titles
are in (`orch_threads.Background`); the notification mailbox's two rules live in `orch_core`. `harness/reactors/run.ts`
runs them on both servers against one fake GitHub and model API and compares the rows and the servers' own commands;
`tools/reactorproof/run.sh` compares the watch and shell command rules on random input.

Gaps there:

- The branch's pull request is looked up by the saved upstream branch name alone. TypeScript also tries fork owner
  selectors, refuses a branch tracked by several remotes, rechecks the remotes' identity during the lookup and looks
  for merged pull requests in the head repository.
- A title's linked pull request and issue lookups have no 3 second limit of their own.
- Watch end metrics (minutes quiet, wakes, reads) are not logged; only the reason.
- Host change feeds (`changeRequestEvents`) and the branch of a repository tracked inside a workspace are linked by
  code no comparison runs: the fake GitHub has neither.

Gaps in what is ported:

- Checkpoint git commands are not capped server-wide (TypeScript runs at most eight git processes at once); one
  thread runs at most six repositories at a time.
- The first capture of a very large dirty workspace can take longer than the 30 seconds git gets, since each new
  object is flushed: 50,000 new files gave up on the test VM. The TypeScript server gives up there too.
- git older than 2.31 is handled as in TypeScript but was only exercised through paths that make newer git answer
  the same way. The retry on macOS volumes that refuse a full flush is tested as a function only.
- Session import: compressed rollouts over 512 MiB expanded are skipped (TypeScript allows 4 GiB); Linux file
  birth times are not read, so they are not compared; a message sent to an imported thread while the import
  refreshes it is not serialized against that refresh; titles are cut at approximate grapheme boundaries.
- V1 import: a stored time that names a zone only inside an unclosed parenthesis is read as UTC, in TypeScript as
  the server's local time.
- Diff file order follows the root collation for ASCII only.

## assets

- **`..%2F` and `%2e%2e%2F` in an asset path** are refused by the router with 400 (TypeScript: 404 from the handler);
  `%zz` and `%00` likewise answer the router's way. No client builds such a URL.
- **Document text extraction** (`DocumentText`: the `.txt` beside an uploaded PDF or office file) is not ported.
- **Source control media** (`github-media`) answers "not a media URL", on which clients load the original URL.
  It needs `fetchMedia` from the forge packages.
- **Native app icons** (macOS) resolve to 404.
- **Project favicons** are looked up each time (no cache), and only the common HTML character references are decoded.

## orch_run (sessions, turns, recovery)

The turn scenarios of `harness/runs/scenarios.ts` store the same items as the TypeScript server for Claude, Codex, OpenCode, OpenCode 2,
Pi, Muse and Replay. Not ported:

- **`/logout`** as a message starts an ordinary turn; TypeScript signs the provider out and records a command. Needs the accounts of `providers`.
- **A worktree that was deleted** is not checked out again when the next turn starts: the run fails with the missing folder's message
  (`restoreMissingWorktree`). `pkg/folders/restore.blood` has the pieces.
- **Composer context and citations** (`composerContextReferences.ts`, `assistantCitations.ts`): the prompt is the message's text, without the
  records quotes and element picks refer to.
- **Extra folders of a project** are not in the runtime policy, so agents hear of the main folder only.
- **Retry stall**: a provider that keeps announcing a retry for 15 minutes is not ended; Claude's own watchdog covers Claude.
- **Reset time from a usage hub** when a proxied CLI drops it (`usageLimitResets.resetAt`): such a run is not armed to go on.
- **Images inside tool output** are stored as they come; TypeScript moves their bytes out (`toolOutputImageBytes.ts`).
- **Unloading one idle thread** of a session several threads share: the session ends as a whole after two idle minutes.
- **Run metrics** (`RunMetrics.ts`): no counters or queue-wait times.
- After a crash of OpenCode's server the next message fails once, in TypeScript too; after a Codex crash both leave the cut reply `running`.

## orch_core

- **Palette picks of a thread open** (`pickedQuery`) are folded exactly for Latin letters, case and quotes. Other
  scripts lose their case only: Greek or Vietnamese accents stay, where TypeScript strips them by Unicode
  decomposition, so such a pick does not match its query again. Needs decomposition tables.
- **An imported thread's provider thread** is stored with `"pendingBackgroundTasks":[]`, which TypeScript leaves out. Both
  decode to the same row; the contract types cannot tell the two apart.
- **A new provider thread's row** also carries `contextUsage`, `goal` and `nativeMetadata` as null where TypeScript leaves them
  out, for the same reason.
- **A result's JSON Schema** (`outputSchema`) is refused for the keywords and references `SchemaRepresentation` cannot import.
  Overlapping unions inside an intersection, circular aliases and references below a nested `$id` are accepted here and
  refused there. Needs a port of that importer.
- **Run outcome metrics** (`RunMetrics`) are not recorded when a run ends.
- **A child's runs** are all read when its progress is worked out; TypeScript reads the newest 20 first and the rest only
  when they decide something. The answer is the same, a child with thousands of runs costs more. It would take
  `getDelegatedChildControls` as SQL.
- **Capture and continuation effects** do not yet call `orch_core.recover_delegated_task` when they end, nor does startup call
  `orch_core.recover_delegated_tasks`, so a task whose child ended while the server was down stays open (`orch_run`).
- **Capabilities of a live session** (may it be interrupted, does it take steering) come from its stored row. TypeScript asks
  the running session object. They are the same unless an adapter changes them without attaching the session again.
- **Malformed answers** to a question are refused with one fixed text naming the question; TypeScript shows the schema library's own.
- **Stopping a workspace retry while `prepared-run.retry` waits to be decided** is not refused with "Workspace preparation
  retry was stopped." TypeScript passes that flag along the fiber. The caller that retries (thread launch) must look at its
  own stop flag before it sends the command; the command itself decides at once, so the window is small.

## preview

The server's own browser is `pkg/server_browser`. Differences:

- A client's browser profiles stay listed after it disconnects; TypeScript drops that client's report.
- The desktop app is told of turns by looking at the runs twice a second (`desktop.blood`), where
  TypeScript is told by the run itself. It was driven with a stand-in desktop around the app's real
  `CdpRelay.ts` (`tools/server-browser/desktop.mjs`), not with the Electron app.
- The browser download and its setup diagnosis were run on Linux only; of the diagnosis only a missing
  sandbox is recognized, not missing libraries or running as root.
- Chrome is not started through `processes.AgentScope`.
- Terminal attribution of local servers needs the terminal package to call `preview.Ports.register_terminal`.
- **Local servers** are found on Linux only (`/proc`); Stop signals each process of the job rather than its group.

## vcs and git_actions

`harness/runs/textgen.ts` runs commits, pull requests, thread preparation and the agent's `pull_request_create` through
both servers against a fake GitHub.

- **Push hooks.** `pull_request_create` cannot ask a client to approve a repository's `pre-push` hook, so below full access
  it refuses such a repository. It needs `McpClientInput` and the approved-hooks guard of `GitVcsDriver` (`RepositoryHooks`).
- **Private pull requests** are ported but only the refusal is proved: no fake of a host that has them is wired.
- **Status pull request** is cached per branch (1 minute open, 5 otherwise). Head owners are not compared, so a fork that
  reuses a branch name can show its pull request; TypeScript's `matchesBranchHeadContext` is not ported.
- **Worktree removal** is `git worktree remove` and its own refusals. Annexed worktrees and links git leaves behind are
  not handled.
- **Copy-on-write worktree seeding** (`fastWorktreeCheckout`) is macOS only in the TypeScript server (`clonefile`
  through FFI). Not ported.
- **Status reads** run the git CLI, so `core.fsmonitor`, filters and ignore rules behave as git's do. `pkg/git`'s status
  was not used. Only the checked-out branch is read from `.git` directly.
- **Conflict markers** are read from the working file, not through `working-tree-encoding` or clean filters.
- **Ref lists** are kept until a ref or worktree file changes, so a branch made outside the server shows at once;
  the TypeScript server can serve its old list for up to two minutes.

## text_generation

`tools/textgen` holds the prompt extractor and the differentials; `harness/runs/textgen.ts` compares both servers.

- **A model API request** cannot be cancelled before its time limit, and neither can a CLI run whose caller went away.
- **Cursor, Pi, Muse and OpenCode** generate through their own packages' one-shot calls; those four are not covered by a
  run on both servers.

## provider_acp_registry

`tools/acp-registry-proof/run.ts` runs the same calls through both servers and compares answers, files, stored rows and sign-in states: groups `catalog`, `status`, `sessions` and `account`.

- **Turns** run on `provider_acp` with `flavor.blood`'s per-agent rules; see that section for what no agent has yet. A
  local or registry agent was only run as the scripted `harness/acp/agent.mjs` and the 12 recorded registry scenarios.
- **A client of its own.** `AgentLink` speaks ACP 1 and 2 for work outside turns, because `effect_acp` was not on main. Answers are read leniently where the TypeScript client checks them against the schema.
- **A local agent's first probe finishes sooner** than TypeScript's, so in a parity run that gets to
  `server.importAcpRegistrySession` within seconds of boot TypeScript still refuses it as unsupported and this server
  already imports. Both agree once TypeScript has probed (`--only 'server.*AcpRegistry*,subscribeServerConfig'` passes).
- **Version 1 sign-out** sends `logout`. The TypeScript server sends version 2's `auth/logout` to every agent: `AcpSessionRuntime.ts` builds the request before `initialize` has told the version.
- **Import** reads the history with `AgentLink`, not through `orch_threads.NativeHistory`, which needs the adapter. It writes under no thread lock: a rename in the milliseconds between reading the thread and marking it imported is lost.
- **Session closing** before a sign-in or provider change asks `orch_run.Engine` and waits at most 10 s.
- **Terminal answers.** `provider.auth.respond` returns once the text is queued, so a write that fails shows as the sign-in's failure, not as the call's.
- **Refreshing models** (`refreshModels`) does not drop the remembered probe: `providers.Drivers` has no such call.
- **`cause`** is left out of errors.
- **Archives are read more strictly than `tar` and `unzip` do.** A tar entry with an absolute path, a link that leaves the folder, a device or a sparse file refuses the whole archive; the TypeScript server refuses unsafe names only. Zip archives over 1 GB and encrypted or non-deflate entries are refused. ZIP archives are read into memory, tar archives stream.
- **`.tar.bz2`** runs `tar`, as the TypeScript server does for every format: Blood has no bzip2 decoder.
- **Linux and macOS only.** Windows rules (`.cmd` refusal, `PATHEXT`, `%TEMP%`, npm's flat prefix) are not ported; the Blood server has no Windows build.
- **musl.** The machine counts as glibc when its loader exists, because this binary needs it. The TypeScript server asks Node.

## device

`pkg/device` is ported and registered: local, SSH, Expo and Simlock hosts, the device RPCs and state stream, the hub proxy and
the thread cleanup. `harness/parity/steps/device.ts` compares both servers over stand-in tools (`harness/parity/device/`), a
loopback sshd, `harness/lib/fakeExpo.mjs` and `harness/lib/fakeSimlock.mjs`. Nothing has met a real simulator, emulator, Mac,
Expo account or Simlock gateway.

- **iOS on this machine or an SSH host** could not be compared: the machines used for it run Linux. Blood tests pin the
  `simctl` and helper commands.
- **TLS hub upstreams** (Expo preview hosts) take a thread per open stream or socket, because a TLS connection cannot be
  polled. Plain upstreams share one loop.
- **Request bodies** to the hub are read whole (up to 64 MB) and sent with `content-length`; TypeScript streams them chunked.
  `accept-encoding` is not sent to the hub, so it never compresses.
- **A `settings.json` edited by hand** is taken up by the next device call, `server.updateSettings` or state subscription.
  TypeScript reacts to the file itself, which matters only for a removed Expo host with a running session.
- **Windows** device hosts are not ported; the server has no Windows build.
- **SSH hosts that are this machine by IPv6** are recognized by binding a socket to the address, because Blood 0.0.19's
  `std.sys.Net.local_addrs` lists IPv4 only. An address that cannot be bound (a tentative or link-local one without its
  scope) counts as another machine. It would take an IPv6 interface list in `std`.
- **Simlock errors** carry the reason and no nested `cause`.

## html_render

`html_render` and `html_preview` work (pkg/html_render, pkg/mcp/html_tools.blood). Differences:

- The viewport-height and local-image scans walk the tags instead of running TypeScript's regular expressions:
  a length spelled with CSS escapes is missed, and image paths in HTML character references are not decoded.
- Published renders are not recorded for recovery (`McpProviderSessions.recordHtmlRender`).
- Publishing measures heights with a browser that is already there; previewing downloads the pinned one,
  as TypeScript does.

## mcp

- **Tools.** All have handlers; [MCP.md](MCP.md) says which answers are compared and which differ.
- **MCP events** (milestones, workflow events, webhooks with their pinned client) and
  `subscriptions/listen` are not ported and not advertised.
- **Asking a client** (`client_input.blood`) covers the one asker there is, `pull_request_create` in a
  repository with push hooks. A 2025-06-18 client that takes forms gets that tool's answer as an event
  stream even when nothing is asked, where TypeScript sends JSON. A question nobody answers ends the
  call after a day.
- **`t3_thread_launch`** does not move an outside client's default model to the fallback model when the
  default's usage is spent, and does not release claimed attachments when the launch is refused.
- **Kept tool results** cover what a script's `send_to_user` and `html_render` calls answered, for
  OpenCode 2. ACP agents that leave out or summarize a result are not given it back
  (`recordToolResult` and screenshot recovery in `packages/provider-acp`): `provider_acp` would need the
  claim and drain rules of its adapter.
- **Gateway.** A sign-in needed mid-turn is only logged, not posted to the timeline. IPv4 and the
  pre-alpha TLS of `pkg/http` apply.
- **Preview.** The bridge does not report live tabs (`focusHost`).
- **Device tools.** A thread counts as idle, and gives up its device, by its runs and pending background
  work; TypeScript reads the shell, which leaves out silent runs such as idle compaction.
- **Server icons** find the registrable domain from the common country-code shapes, not the public suffix
  list.
- **`${NAME}` references** read the server's environment only, not the login shell's.
- **Not ported around a call:** elicitation from the user's own servers through the gateway beyond what
  the providers show, `T3-Mode-Limit` on the gateway.
- **Credential endpoint** uses the configured port, so `--port 0` gives agents the wrong address.
- **`tools/mcp-home`** no longer builds (`forge.Settings` has no layer there). `harness/mcp-forge/run.ts`
  compares the server itself with `T3_BLOOD`.

## workspace (files, listings, search)

- **Content search** is `git grep` on every call (what the TypeScript server does only until fff's content index is warm),
  so hits come in path order, not fff's. A folder outside git is scanned file by file within 250 ms, with `pkg/regex` for
  regex mode. No content index is built.
- **Name ranking** reproduces fff 0.11.0 scores (checked against `@ff-labs/fff-node`, `match_tests.blood`). Order among
  equal scores differs; fff's own is arbitrary there. Gap spread uses fff's AVX-512 lane widths; TypeScript's own scores
  vary by CPU.
- **The index is rebuilt** after a change, not patched: at most once per four times the last build, on the watcher's thread.
- **Case folding is ASCII** in queries, constraints and browse prefixes; `localeCompare` order is reproduced for ASCII only.
- **Windows and macOS** path rules (drive letters beyond WSL's `wslpath`, UNC, `/dev/fd`) are untested here.
- **Writes** refuse anything that is not a regular file; the TypeScript server would block on a FIFO.
- **Passive refresh** after a turn: `workspace.refresh(cwd, true)` is exported; orch-run has to call it.

## provider_acp, provider_kiro, provider_fx

Proved by the recorded replay scenarios (17 Kiro, 11 fx, 12 registry), by `provider_acp/after_tests.blood` (the end of
a prompt, frame by frame) and by `harness/runs/acp.ts` through `server.main` with scripted agents, which the
TypeScript server passes too except where the script says. No real Kiro, fx or registry agent was run.
`pkg/provider_acp/testdata/adapter_cases.tsv` lists every case of the TypeScript adapter tests with its proof or why
there is none; most ported behavior has no case of its own yet. Missing:

- **Claude over ACP** (`followAgentWorkState`): native child sessions, their state reports and the runs that follow them.
- **Work carried between runs**: subagents of a finished turn are not handed to the next one, a steering interrupt does
  not keep them, and parked Antigravity swarm workers are not adopted (`detached_children_at_work` is not called).
- **Grok's background task ids and monitors**: no flavor here has them.
- **Hard teardown failures** (`durably poisons start and resume` and its siblings).
- **Stop** does not end an MCP-over-ACP call in flight, and one that arrives while Antigravity waits for its MCP
  servers still sends the prompt.
- **Recovered tool results** cover `send_to_user` and `html_render`, the two the MCP server keeps.
- **MCP over ACP** goes through one `acp-mcp-bridge` process per connection. The TypeScript server answers the scripted
  agent's `mcp/message` with -32603; why was not found, so that step runs on this server only.
- **Updates that cannot be read** are not tracked for the edit policy, a `session/load` that answers after the open is
  not adopted, and a native steer carries no `appContext`.
- **A turn the agent starts** carries no background-work notification saying what woke it.
- **Attachments** have no extracted text path.
- **Native protocol logs** and usage history are not written. Windows launchers are not ported.
- **fx status** probes its backends one after another, and its update ownership does not know macOS older than 24,
  where TypeScript offers no update.

## providers (settings, secrets, providers, provider_replay)

- **Provider drivers.** The registry only lists what a `providers.Drivers` layer answers; any other instance shows as
  unavailable ("Driver 'x' is not registered in this build."). Cursor, OpenCode, Pi, Muse, Antigravity, Kiro,
  fx and ACP status probes are those packages' to add (docs/PROVIDERS.md).
- **Maintenance.** `server.updateProvider` and version advisories cover codex, Claude, OpenCode and Pi. Missing: T3's
  managed Codex and Antigravity updates, the winget and Chocolatey rules (Windows), muse advisories, one shared
  `npm outdated` run for several packages, live progress lines and draining running turns before an update
  (`ProviderInstallationGate`, needs orch-run).
- **Sign-in.** `providers.AuthFlows` is the state machine drivers build on; only Cursor signs in today (its own).
  ChatGPT (`CodexChatGptAuth`, codex), Antigravity and ACP registry sign-in belong to their packages. Stopping
  live sessions when credentials change and signing out from a chat prompt need orch-run.
- **Managed installs** of Codex and Antigravity are answered by `codex_account` and `provider_antigravity`, each tested
  against a local release server (`install_tests.blood`). Neither server takes a release host from the environment, so no
  install was driven through the built binary or compared with TypeScript.
- **Usage limits.** Reset-time fallbacks from hubs and live updates from running turns are not ported.
- **Model manifest.** Claude's adapter block is checked by its driver only, which falls back to the bundled copy.
- **Known wire differences.** An invalid settings patch is worded as TypeScript's schema error for booleans, strings,
  numbers and instance ids, not for enums or nested unions. Replay (dev) accepts an unknown model where TypeScript fails
  to open the session, and stores no `thread.metadata-updated` when a launched thread learns its branch (orchestration).
- **Workspace snapshots.** `refreshProviders` with a `cwd` scans Claude, Codex, Cursor and Pi over real folder trees; Claude, Codex and Pi
  give the same answers as TypeScript, Cursor the same skills (`harness/workspace-scan.ts`). Missing: OpenCode and managed Codex scans (fx lists its skills),
  per-folder models and options, `providerCatalogsOnDemand`, rescans a session asks for itself, the git-root scan
  directory of a deleted worktree, and dropping the entry from other on-demand clients' config stream.
- **Document text** (`pkg/document_text`) covers docx, pptx, xlsx and ipynb, on claim only (not at upload, guest shares
  or MCP attachment tools), in-process with no 15 s limit. Missing: rtf in code pages other than 1252 and UTF-8, epub tables with column spans and image descriptions; image descriptions;
  heading levels from custom styles; `_xHHHH_` escapes;
  vMerge matching by column; notebook carriage-return and erase replay. So hidden content in those cases appears in the
  sidecar where TypeScript drops it. Four sample files in `extract_tests.blood` extract byte for byte as TypeScript does.
- **`packages/provider-core`** is ported only as far as the registry needs: snapshot builder, display names, custom
  models. Process probe helpers, maintenance and turn-usage helpers are left to the drivers.
- **Providers stream.** Status events are sent on every change, without TypeScript's debounce, so there are more of them.
- **Managed policy** (locked and defaulted settings, allowed providers) is not applied.
- **Secret requests.** `secrets.answerRequest` and the reference store are in `pkg/secret_requests`. The MCP
  `request_secret` tool (mcp) and `scheduled.Launcher.consume_secret` do not call it yet; pasted secrets have no
  caller. Saving a secret reference does not rebuild instances until the next probe.
- **Scopes of `server.updateSettings`.** The reactor requires `settings:write` before the payload rules run, so a
  session holding only `providers:manage` or `access:write` is refused where TypeScript accepts it.
- **File watching** is a 250 ms read of both files, not inotify.
- **Schema messages.** Invalid keybinding entries and undecodable patches report shorter texts than Effect's.

## policy

- **Windows registry.** Group Policy values are read by ported code, but `Machine.Live` has no Win32 reader, so a Windows
  server refuses to start with "cannot load its registry reader". Needs `RegOpenKeyExW`, `RegEnumValueW` and
  `RegEnumKeyExW` behind `policy.Machine.registry`.
- **macOS profile.** The `plutil` path is written and its answers are tested, never run on a Mac.
- **IPv6.** A policy that approves `::1` returns it, and the server then refuses it as `pkg/http` binds IPv4 only.
- **The mode ceiling** is applied to thread commands, scheduled tasks, before every turn and to outside MCP clients. It has
  no differential run for the last two: `harness/policy.ts` compares the commands.

## feedback

- **Switching to Off while a report is stored** is caught by reading the mode again and taking the report back, where
  TypeScript holds the settings lock. The outcome is the same.
- **Input no client can build** (a missing or misspelt field) is refused with the generated decoder's text (`Expected
  AgentFeedbackAnswerInput.turnItemId at byte 30`), where TypeScript says `Missing key at ["turnItemId"]`. This is so for
  every method.
- **Defect details** of a failed write carry the database's text as `cause`; TypeScript nests Effect's `SqlError`.

## forge_bitbucket

Everything `packages/source-control-bitbucket` does is ported. What differs:

- An answer that breaks off after its status line reads as "Failed to send the Bitbucket request.", where TypeScript
  keeps the status (a cut-off 404 stays "not-found"). `forge.Net` would have to return the status with the failure.
- When one of several parallel reads fails, the others run to their end before the failure is returned; TypeScript
  interrupts them. The answer is the same, later by at most the slowest read.
- A request cancelled while it waits for one of the four shared slots notices once it has the slot.
- `sanitize_branch_fragment` (a fork's local branch name) folds accented Latin letters only. Full-width and other
  compatibility letters become `-`, where TypeScript's NFKD makes them ASCII. It needs a Unicode table Blood's `std` lacks.

## projects

- **Error causes.** A failed `threads.moveWorkspace` or project change names what refused, but not the file system's own
  words below it (`NotFound: FileSystem.realPath (...)`). Clients show only `message`.
- **Setup and settle scripts** have no caller yet. `projects.begin_script` opens the terminal and `projects.finish_script`
  types the command and waits for its exit code; a launch or settle runs them from a loop and provides
  `projects.ScriptWatch` for the output lines and the permission check. `ScriptTerminal.Live` is in `projects.Live`. When the
  shell is narrower than the typed command, readline breaks its echo and the pieces show up as output lines: the filter is
  TypeScript's own rule. The shell is named from `/proc/<pid>/exe`; on macOS from the terminal's label.
- **Late editor discovery.** The first config waits up to 5 s for the scan and later ones answer from it, refreshed once a
  minute. TypeScript also pushes a new snapshot when the refresh found something else; here the next config has it.
- **Windows.** The launcher, folder rules and WSL share check are for Linux, WSL and macOS. macOS paths were only tested on
  Linux with a described desktop.
- **Remote identity refinement.** `RepositoryIdentityResolver`'s `refine`, which asks a host's CLI about a remote nobody
  recognizes, is not wired to `forge.Drivers.refine_unknown_remote`.

## orch_thread_view

- **Stored rows are decoded and encoded again**, not passed through: nothing says whether a row was written with today's fields,
  and an older one needs its defaults. For 500 rows (about 700 kB) it is 2.6 ms of a 10 ms snapshot.
- **A slow client's buffer** is the event log itself. The stream ends with "The live event buffer is full" when more than 1,000
  coalesced events or 8 MB wait, as in TypeScript, but it coalesces across the whole backlog first, so it ends later.
- **An absent `progress`, `explanation` or tool `output`** is left out where TypeScript writes `null`; both decode to absent.
- Ids that only ICU collation orders (letters outside ASCII) are ordered by byte value after the ASCII ones.

## orch_shell

- A client that stops reading is not failed with "The live event buffer is full": its next pull coalesces what it missed.
- Provider threads created in the same millisecond order by id bytes, not by ICU.

## workflows

- **Needs a JavaScript runtime.** Workflow files are user-written TypeScript using `effect`, and Blood has no
  JavaScript engine. Each load, webhook key and pass over a run is a short-lived `node` process (22.18 or newer,
  `node` on PATH or `T3CODE_NODE`) running `tools/workflow-runner/runner.mjs`, bundled with `effect` into the binary.
  State, journal, timers, triggers and agent calls stay in Blood. Without a runtime the server boots and everything else
  works: each definition file reports "Workflows need Node.js 22.18 or newer...", saving is refused with the same text,
  and a run that already exists is paused with it.
- **Agent steps in another environment** fail with a message.
- **Ported but not proved against TypeScript:** `issues.*` and `pullRequests.*` (calls and triggers), pools, `signal`,
  `start` and `cancel` from inside a step. `tools/workflow-journal/cross.sh` covers pools only.
- A body must reach the server through the primitives: a bare `Effect.sleep` or other asynchronous wait outside a step
  can be taken for the end of a pass.
- A payload that does not fit the workflow's schema pauses the run instead of refusing the start. Signal values are
  checked against the wait's schema by the body, not at delivery.
- **Smaller:** no `unlisted` counts, long results are listed whole, no `changes: true` deltas (every update is a full
  list), no pruning of skipped runs, no single-file `T3CODE_WORKFLOWS`, and imports of local helper files are not watched.
- The MCP workflow tools do not call `workflows.Engine` yet (`mcp`).

## scheduled

- **Time zones** come from the system's zoneinfo (`TZDIR` honored), where Node uses ICU's copy, so a machine with older
  tzdata computes older rules. Names Debian moved to `tzdata-legacy` (such as `US/Pacific`) need that package.
  `pkg/time` refuses the all-year daylight-saving footer of `Africa/Casablanca`; the loader drops the footer for such a
  file, which gives the same offsets (`docs/blood-bugs/time-casablanca.md`).
- **Host power** is never reported to `scheduled.BackgroundPolicy`, so only what clients report pauses background work.
- **Milestones:** the hub and both feeders exist, but `mcp` does not read the hub, so no client sees them yet. The
  orchestration feeder is unit tested and seen to tell settled runs on a live server, not compared with TypeScript.
- **`secretRef`** on a webhook save is wired to `secret_requests` but has not run end to end.

## tracker_linear, tracker_jira

Every operation of the two TypeScript trackers is ported. What differs:

- **Not wired yet.** `pkg/server/registry.blood` must list `tracker_linear.Live` and `tracker_jira.Live`. They read the
  credentials `pkg/issues` saves (`forge.stored_issue_credential`, the same names and format as `IssueTrackerConnections.ts`).
- **Jira markdown** is parsed by `pkg/md`, not micromark. Of 4000 generated documents with ordinary formatting 3980 convert
  to the same Atlassian document. Known differences: runs of four or more `*`, `~` crossing `*`, a table whose
  delimiter row starts with `- |`, a one-column table with no outer pipes, indentation inside a code span that spans lines,
  an escaped `\[^1]` whose footnote exists, and files mixing CRLF and LF. Exact parity needs a micromark port.
- **Jira dates** in a form other than ISO 8601 are shown as sent; JavaScript's `Date.parse` reads more forms.
- **Header values** outside ASCII are sent as UTF-8; `fetch` sends Latin-1. No API key has such characters.
- **Answers over 64 MB** are refused; the TypeScript clients have no limit.

## folders

- **Thread launches and turn start do not call it yet** (opening a terminal restores through it). `vcs.createWorktree` and `vcs.removeWorktree` make and
  remove task folders. A worktree launch has to call `folders.plan` and `folders.create`, storage cleanup and thread
  deletion `folders.remove`, turn start and terminal launch `folders.restore`, a branch rename
  `TaskFolders.rename_branch`, and a provider session `TaskFolders.for_thread` for the folders to grant.
- **`Repos.Cli`** makes worktrees with plain git calls. Missing against `GitVcsDriver.createWorktree`: checkout and
  submodule progress, the index refresh after a checkout, the shared-config lock (two creations in one repository can
  lose a config write; the worktree is still made), and removing a worktree whose creation was cancelled mid-checkout
  while Git still locks it. Removal is `git worktree remove`, so a folder Git can only partly delete is no longer
  registered.
- **Threads** are read with SQL here. Move `Records.thread` to `orch_model.Records` once a live layer exists.
- **`TaskFolderError.cause`** is not sent; causes go to the log.
- **Windows** is not handled: POSIX paths and `sh` only.
- An empty folder where a checkout belongs counts as gone when a task folder is removed. The TypeScript server keeps it and
  its record for good, which happens whenever a layout command is refused in a project that is a repository.

## hast (raw HTML in chat Markdown)
- Where the JavaScript throws, and thread find fails with it, the port gives a tree: raw HTML that stops inside a tag
  or comment when an element from Markdown follows and more raw HTML after that (`<div`, blank line, `*x*`, blank line,
  `<b>`), a `template` inside `svg`, hexadecimal references with hundreds of leading zeros, and a few thousand levels
  of nesting. There is nothing to compare those with.
- Misnested formatting elements stop being reopened after 250,000 copies in one document (`<p><b id=1><p><b id=2>…`),
  where parse5 goes on until memory runs out. Text is not affected.
- Half of a surrogate pair becomes U+FFFD, since a `str` cannot hold it.

## chat_md

Nothing is known to be missing or different.

## orch_output

- **Live output** of a command shows once its provider host calls `CommandOutput.append`; until then `subscribeCommandOutput`
  shows stored output.
- **Causes.** The three error answers leave out `cause`; TypeScript sends its internal error text there.
- **Text cut inside a surrogate pair** never holds half a character here. JavaScript can keep a lone half in the middle of a
  final output of more than 256 K units that has no line break near the cut.

## terminal

`terminal/Manager.test.ts` is ported as `pkg/terminal/manager_tests.blood` (real PTYs, a shell that records what it
reads), and `harness/terminal.ts` compares what clients see on both servers: shared size, query replies, split writes,
held long lines, settlement. Not ported:

- **Windows.** No ConPTY behavior (initial-clear rewrite, PowerShell and cmd candidates, Windows environment rules).
- **macOS is unverified.** A shell's exit is watched with `kqueue` (`EVFILT_PROC`); busy terminals are found with `ps`.
  A throwaway entry over `terminal`, `processes` and `telemetry_host` compiles to `aarch64-apple-darwin` IR
  (`blood build --target macos-arm64 --emit ir`, `blood check` has no `--target`); it was never linked or run. The
  whole `server.main` is refused for that target in `pkg/server/weave/world_workspace.blood`.
- **Workspace lease:** an open waits for the worktree's lease, not for a restore of an overlapping folder.
- **Canonical-mode watch:** `tcgetattr` on the PTY replaces `stty`.

## processes

- **Agent scopes** run for terminals, OpenCode and Pi, and are tested against a real systemd user manager
  (`scope_tests.blood`). Every provider with a process starts in one but Cursor, which has no worker yet.
- **Orphan reaping** is Linux only, as in TypeScript. Proven through the server: a CLI that survived `SIGKILL` of the
  server was stopped by the next start.

## telemetry_host

The native resource monitor is replaced by reading `/proc` in the server.

- **macOS is unverified** (compiled to IR only, never run): `ps` for the process table, memory and start times, `top` and
  `sysctl` for CPU and load, `vm_stat` for memory. No storage counters without `proc_pid_rusage`.
- **Desktop telemetry** (the Electron app's descriptor: power, idle, thermal, speed limit, Electron processes and roots) is
  not read, so `power` is unknown, `speedLimitPercent` is none, there is no battery-aware sample interval, and macOS memory
  pressure depends on `sysctl`.
- **No sidecar.** `health` has no `sidecarVersion` or `sidecarPid`, `server.retryResourceTelemetry` answers
  `accepted: false`, and the process lists have no monitor or spawn worker among the server's children.
- **Attribution** has the server's trace appends. TypeScript also counts its provider event log, which this server
  does not write.

## forge_gitlab

- **CLI slots.** `VcsProcess` runs at most 8 processes at once, 4 of them not git, and gives background syncs
  slots of their own. `forge.run_cli` starts every command it is asked for; one merge request page can run six
  `glab` at once. It takes a shared semaphore in a `forge` service that every CLI host's layer needs.
- **Refining a repository identity.** The TypeScript asks the server's registry, which asks every host's CLI and
  caches the answer. `refine_repository_identity` asks `glab` directly, uncached, until the registry is ported.

## forge_github, transport and pull request reads

- **Event streams** (`changeRequestEvents`, `gitHubPullRequestEvents.ts`). Not ported, and not listed in the host's
  `optional`, so watches poll. It needs an HTTP client that hands over a response while it is still open; `forge.Net`
  answers only once a body has ended. GitHub offers it to the app sign-in alone.
- **`gh config get http_unix_socket`.** The TypeScript server sends GitHub traffic through that socket when gh is
  configured with one. `forge.Net` has no Unix socket connections, so the setting is ignored.
- **Cancelling a shared lookup.** Summaries and watch fingerprints asked for within 10 ms share a document. A caller that
  goes away does not leave it, and requests side by side finish before a failure among them is reported, where the
  TypeScript interrupts them.
- **Answer shapes** are checked against the operations' result schemas in a compact form: an actor or check named with a
  known `__typename` but missing that type's fields passes as another type, where the TypeScript refuses the answer.

## forge_forgejo

Every operation of `packages/source-control-forgejo` is ported and compared (`tools/forge-proof/run.sh forgejo`). What differs:

- **Transport failure codes.** TypeScript puts Node's code in the text of an fj API failure. `forge.Net` keeps no code, so
  an untrusted certificate always reads `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, an unreachable server `ECONNREFUSED`, a failed
  lookup `ENOTFOUND` and a cut connection `UND_ERR_SOCKET`. Only the last one is compared. A code on `forge.NetError` would fix it.
- **Plain HTTP servers** are not compared end to end: Node tunnels `http://` through the proxy and the fake only speaks TLS in a tunnel.
- **A CLI that is present but cannot start** reads as not installed, without TypeScript's advice for a binary built for
  another CPU (macOS). `forge.CliError.Missing` does not tell the two apart.
- **Windows** locations of fj's key file.
- **Discovery** runs `fj version` before fj's sign-in check instead of beside it, and skips the check when the version fails.
- **The server-wide limit of four host CLIs at once** (`VcsProcess`) does not exist in Blood; one call makes at most four reads at a time.
## forge_azure

- **Windows.** TypeScript runs the Azure CLI's own `python.exe` in UTF-8 mode there (`azureCliLauncher.ts`); this port
  always runs `az`. Needed only once the server runs on Windows.
- **Interrupted reads.** When one of several `az` reads of a work item, its candidates or a file's two sides fails,
  TypeScript kills the others; here they finish first, and the same error is returned.

## forge_tanstack and forge_cursor

- **Live pull request events (TanStack Source).** `changeRequestEvents` follows Source's `/events` stream so a change
  shows at once. `forge.PullRequests` has no such method and `forge.Net` reads whole answers, so clients poll instead. It
  takes a `forge.Net` request that hands over lines as they arrive, a method that publishes to a topic, and the frame
  reader of `tanStackSourceEvents.ts`.
- **Kept connections (Cursor Origin).** TypeScript holds TLS connections to `api.cursor.com` open and opens one while it
  asks who is signed in. `forge.Net` opens one per request, which costs a handshake each time. It takes a pool in `forge.Net`.
- **Interrupted reads.** When one of several requests sent at once fails, TypeScript cancels the others; here they run to
  their end. The answer is the same.
- **Sizes (TanStack Source).** An answer or asset past 64 MiB fails (an asset is cut, with `truncated` set), because it is
  held in memory. TypeScript has no limit and streams assets.
- **TanStack's checks, files and activity are read one after another**, where TypeScript reads them at once: with the
  server's gates `blood build` 0.0.19 refused those `all` blocks (UseUninit).

## codex_account

Tests run against a sign-in service and a release server written for them; `tools/codex-account-e2e/e2e.mjs` runs the server binary with
made-up credentials, the TypeScript token helper and `proper-lockfile`. No real account was ever used.

- **Sessions in the orchestrator.** Changing an account stops the sessions that hold a lease (`Runtime.open`, or `Accounts.enter`). Sessions
  known only to the orchestrator (`ProviderAuthService.stopSessions`) need a layer over `Sessions.Stopper`; `Sessions.LeasesOnly` stops none.
- **A managed instance's turns** go through `Runtime` (`codex_session`), tried only with no real account. Its skills per folder are missing.
- **Product analytics** go to `Analytics.None`. The events and counts are built and wait for the package that sends them.
- **Settings changes during a sign-in.** TypeScript ends a sign-in when its instance is rebuilt; here it runs to its end or five minutes.
- **Windows** is not covered: named pipes for the token listener, `codex.exe`, `.cmd` shims, and `tar.exe`. macOS is written but was not run.
- **The desktop app's own listener** (`shared/codexAuthCallback.ts`, `receiveCodexAuthCallback`) is Electron code that no server calls; the
  links it uses are in `handoff.blood`.
- **Redirects of form posts** to the sign-in service are refused, where `fetch` would follow them with the code or refresh token in the body.
- **A proxy** (`NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY`) carries sign-in and renewals, but not the download of T3's own Codex.
- **Endpoints** are cached for ten minutes, as the keys are; TypeScript keeps them as long as the instance lives.
- **Downloads** were not tried against GitHub. Certificates need TLS 1.3 on every host, because `pkg/tls` has nothing older.

## speech

### What the TypeScript server runs (e381aa7c078)

- **Engine.** transcribe.cpp 0.4.1 (MIT, C++ on ggml): `package.json` pins the npm package `transcribe-cpp`, which loads
  `libtranscribe` through koffi from `@transcribe-cpp/<platform>` (`speech/native.ts`). It is not a program: the server starts a
  copy of itself (`__speech-worker`, or `node -e`), which holds the library and the loaded model and talks over Node IPC.
- **Models.** 59 GGUF files from `https://huggingface.co/<id>/resolve/<revision>/<file>` (`speech/catalog.json`), plus the Silero
  v6.2 voice detector (`speech/silero.ts`, 1.2 MB), which runs in the same library.
- **Audio.** Clients send 16 kHz mono Float32 samples only, at most five minutes, after a length-prefixed JSON of options.
- **Acceleration.** `auto` and `cpu` are backend requests to the library (`cpu` also sets `TRANSCRIBE_BACKENDS=cpu`); `gpu:<id>`
  is one of its GPU devices. A failed `auto` run is retried on the CPU.

### What this server runs

The same engine through its own command line, `transcribe-cli`, one run per recording; a library is not linked into the server.
`tools/speech-engine/build.sh <folder>` builds it against the release's library files, byte for byte the npm package's
(sha-256 of all 18 `.so` files compared). Upstream's example needs one added line for that build,
`transcribe_init_backends_default()`: it is written for a static library, and without the line every model fails with
`failed to initialize CPU backend`. The server finds the program in `T3CODE_TRANSCRIBE_CLI` or on `PATH`; without it, local
transcription is reported unsupported, as before, and the five engine rows differ from TypeScript.

The other option, inference written in Blood, was not taken: the catalog spans about twenty model families. Only the voice
detector is in Blood (`speech/silero.blood`), because the program prints speech segments and the filter and the splits need
the probability of each frame.

Compared on one 16-core VM, CPU only (`harness/speech/local.ts`): moonshine-tiny, whisper-tiny.en, canary-180m-flash and
parakeet-unified, 14 recordings each of synthetic speech and a public-domain address up to three minutes, 56 of 56 texts equal.
All 17 voice rows of parity show no difference with the program on `PATH`.

### Differences

- **No model stays loaded.** The program exits after each run, so every request reads the model again: a 3 s recording took
  0.2 to 0.4 s more with models of 35 to 220 MB and 0.4 to 0.6 s more with parakeet (730 MB). Status never says `loaded`, and the
  unload timeout is kept as a setting with nothing to unload. `models/prepare` runs the model once over a second of silence.
  Against that, after the runs the server holds 260 to 400 MB where TypeScript holds 1.2 to 2.1 GB; the peak during a
  parakeet run is 1.3 to 1.6 GB against 1.9 to 2.4 GB.
- **Whisper is not repeatable, in either server.** When whisper falls back to sampling it seeds from `std::random_device`
  (`arch/whisper/model.cpp:1563`): the engine gave five different texts in five runs of the same 66 s clip, from Node and from
  the program alike. All compared recordings above happened to agree.
- **Live transcription** (`/ws/voice`) answers 501, and status says neither kind of streaming is supported, so clients send
  whole recordings. The program takes a file, not audio as it arrives.
- **A client that hangs up** does not stop its run (`pkg/http` gives a handler no sign of it); a server that stops does.
- **Capabilities of each model** (languages as the engine spells them, long recordings, vocabulary, longest input) are a table,
  `speech/abilities.blood`, read once from every catalog model with `tools/speech-data/abilities.mjs`. The program does not
  report them all. Regenerate it with a new engine version or catalog.
- **Not tried:** any GPU (the VM has none), macOS, Linux arm64. GPU ids and the CPU retry are covered by tests on fake output.
- **Downloads.** At most four requests wait for one download; a fifth is told `speech_busy`, because each holds one of the eight
  HTTP workers. Model files, `.verified` marks and partial files are the TypeScript server's, so either server resumes and uses
  what the other downloaded.
- **Cloud requests** go over IPv4, TLS 1.3 and HTTP/1.1 only, without a proxy, because that is what `pkg/http`'s client does. A client
  that hangs up does not stop its upload; the two-minute limit does.

## orch_core: effect worker
- `delegated-tasks.stop` has no 30 s bound: a handler is a thread, and Blood cannot end one from outside. A stop that hangs keeps its thread's lane until it returns. It would take a deadline inside the handler.
- The claim counters and queue-wait histogram (`orchestrationEffectClaimsTotal`, `orchestrationEffectQueueWait`) are not recorded.

## orch_threads: orchestration.dispatchCommand
- Client command analytics (`recordClientCommandAnalytics`) are not recorded.
- When claiming a file fails on a file system error, TypeScript shows the innermost system error; this server shows "Attachment 'x' cannot be sent: ...".


## usage

What is here is compared with the TypeScript server by `harness/usage/run.sh` (generated histories of every reader, prices
and Cursor's dashboard from local fakes) and by the `usage` and `usage-hubs` parity groups.

- **When a limited turn can go on.** `usage.LimitResets.reset_at(driver, endpoint, model)` answers for a turn that failed on
  a hub's limit without a reset time. No adapter asks it yet, so such a failure names no time.
- **Hub quotas in the config stream** come with the first snapshot (`config.usageLimitSources`) where TypeScript sends a
  `usageLimitSourcesUpdated` event right after it. Changes arrive as that event in both.
- **TLS failures of a hub** all read `UNABLE_TO_VERIFY_LEAF_SIGNATURE` when nobody vouches for its certificate; Node tells
  self-signed certificates and missing issuers apart. Needs the reason from `http.tls`.
- **Compressed Codex rollouts** (`.jsonl.zst`) are unpacked into memory whole. `std.compress.zstd` has no streaming decoder, so
  a scan's peak grows by the largest unpacked rollout, at most 8 GB. TypeScript streams them.
- **OpenCode's cache stamps** hold no creation time, which `std.sys.Stat` lacks. Each server reads the other's cache file but
  scans those databases again once. Totals are the same.
- **While OpenCode or Antigravity databases are scanned**, a provisional answer waits for that scan; TypeScript answers from
  what it had. The reader's state is locked during a scan; it needs a copy to answer from.
- **Dates in prose.** `Date.parse` also takes texts such as `Sat, 01 Aug 2026 10:00:00 GMT`; here such a record is skipped.
  ISO dates and V8's variants of them are read, and the agents write those.
- **Sorting** follows `localeCompare` for ASCII and code points beyond it, so rows of models with other letters may come in
  another order. **Lone surrogates** in a transcript become U+FFFD. Lines nested deeper than 400 levels are skipped.
- **Time zones** come from the machine's zone files. Without them every zone reads as UTC.
- **`UsageReadError`** carries no `cause`.
- **Windows and macOS** paths (drive letters, `%APPDATA%`, `~/Library`) are ported where they are plain path rules, and none
  of it has run there.

## DPoP (pkg/auth/dpop.blood)

**Security decisions that rest on Blood's unaudited cryptography.** Proof checks are what make a stolen
proof-bound token useless, so read this before trusting one:

- **Whether a proof was signed by the key it carries:** ECDSA P-256 verification by `pkg/tls`
  (`tls.ecdsa_verify`), Blood's own field and point arithmetic. A verifier that accepts a forged signature
  lets anyone holding a bound token or ticket use it, and renew its session. Checked against the RFC 7515
  A.3 ES256 example, proofs signed by WebCrypto that the TypeScript verifier accepts, and altered ones.
- **Which key that is, and which token the proof names:** SHA-256 (`std.crypto.sha256`) over the JWK and
  over the token. A collision is the only way it goes wrong.
- **That a proof counts once:** the replay mark's file name is a SHA-256 of key and `jti`; the file is
  created with an exclusive link, as in TypeScript, and removed after a day.
- **That the session token itself is genuine:** `std.crypto.hmac_sha256_verify`, as for every session.

ECDSA verification takes public inputs only, so its variable time leaks nothing. The method, URL, time
window and thumbprint checks are plain comparisons.

## peer (links between environments)

**Unaudited code this rests on:** `pkg/tls` for every connection to another environment (its certificate
check is what keeps the link's token and pairing code from a stranger), `std.crypto.sha256` for the PKCE
challenge, and `std.sys.Random` for verifiers, states and secret names. Plain HTTP is used only to
loopback and Tailscale addresses.

`harness/runs/peer.ts` links a Blood server with a TypeScript one, both ways, and two Blood servers, and
reads, hands off, pairs, answers the agent's cards and unlinks on each. `runs/peer-tools.ts` compares the
agent tools on a linked environment, and `runs/peer-renew.ts` a link's renewal. Missing or different:

- **A forwarded tool's answer** is passed on as the other side wrote it. TypeScript decodes it first and
  answers "did not match this version" when it cannot.
- **Following a task there** (`remote_tasks.blood`) holds one thread per open task and waits in pieces of
  20 s. A Stop here that owes a thread there a stop is picked up by a scan every 2 s, not by an event.
  It reads the thread's pages in order, without TypeScript's jump to the last page.
- **An open linked thread holds a thread here**, and only 32 may be open at once. The TypeScript server
  has no such limit.
- **A failed import** of a thread move can leave the branch the bundle created, at the sender's tip; the
  checkout is removed.
- **Certificate refusals** are reported as "did not answer", without the TLS code.

## guest

Guest links (`pkg/guest`, `pkg/guest_model`). A link opens a thread to someone without an account, so read this list before
turning the beta on.

**Security decisions that rest on Blood's unaudited cryptography** (`std.crypto`, nothing of our own):

- Whether an invite is genuine: HMAC-SHA256 truncated to 128 bits, compared with `std.crypto.ct_eq` (`token.blood`, `open_invite`).
  A wrong answer lets someone who knows a share's id, which a guest's page address shows, spend its unused link.
- Whether a guest's cookie is genuine, on every guest request: `std.crypto.hmac_sha256_verify` (`open_session`). A wrong answer
  lets anyone who knows a thread's and its share's id read that thread and the host images its replies show, and send messages.
- Whether an unauthenticated request may send a 10 MB body at all: the same check, on the head (`GuestShares.Gate`).
- That share ids and the signing key cannot be guessed: the kernel's generator through `std.sys.Random` (`core.random_bytes`, 16
  and 32 bytes, the key in `secrets/guest-share-signing-key.bin`).
- That comparing takes the same time for any wrong token: `ct_eq` and `hmac_sha256_verify` claim it; nobody measured it here.

Token bytes were compared with tokens the TypeScript signer made, both ways. That proves the format, not the timing or the
absence of flaws. Everything else (expiry, one use, revocation, the host check) reads the database and depends on no cryptography.

**Not ported or different:**

- **Document text.** Guests' office files are stored, but no `.txt` is made beside them (`DocumentText.ensure`), so agents do not read them
  as text.
- **Which images load** is decided by `pkg/md`, not by the clients' Markdown pipeline, and refuses when unsure: images in a reply that
  also has comments, scripts, SVG or similar raw HTML, `<picture>` variants for dark and light, addresses with character
  references other than `&amp;`, and `file:` addresses with dot segments. The guest misses a picture the owner sees.
- **Message bodies** are held in memory (10 MB each) instead of a temporary file, and one without `Content-Length` is refused.
- **Undecodable `guestShare.create` payloads** are worded differently (see foundation).

## remote_theme

- **Folder changes** reach clients after 0.25 to 0.5 s, by polling while a client listens; the TypeScript server watches the folder.
- **`t3_theme_read` and `t3_theme_set`** are not answered: `remote_theme.Themes.read` and `apply` are what they call. `t3 theme` is not ported.

## provider_antigravity

Ported and compared with the TypeScript functions' recorded answers (`testdata/*.ndjson.gz`, `testdata/record/run.sh`),
and a whole setup compared with the running TypeScript server (`testdata/walk.ts`). Google's real `agy` and a real Google
account were never used: `testdata/bin/agy` stands in for them. There are no Antigravity replay fixtures in the
TypeScript testkit to run. What is missing:

- **Turns** run on `provider_acp` (`acp.blood`). Its cases are in `pkg/provider_acp/testdata/adapter_cases.tsv`. Still
  missing: parked swarm workers in a later turn, and the instance's default model.
- **Usage history** (`Drivers/antigravityUsageReader.ts`) is not read for the usage page.
- **Refreshing models by hand** (`server.refreshProviders` with `refreshModels`) checks the status only. Models are read
  after sign-in and after an installation.
- **`server.updateProvider`** does not update the managed runtime, so the advisory says `canUpdate: false`; the setup page's
  Install does.
- **Installing** does not check free disk space first and reports progress four times a second from the size of the file.
- **Windows**: links into the profile (TypeScript uses junctions and copies), the browser helper, private folders and the
  `.exe` layout. `launch` answers a `SetupFault` there, because its helper is `/bin/sh`.
- **After sign-out** the limits disappear at once. TypeScript shows the old account's until its next health check.
- **Skill names** are ordered as `localeCompare` orders ASCII only.
- **Sorting** subagents with the same start by name compares digits as numbers and letters by code point, not by locale.
- **Times without an offset** in the agent's records count as unreadable; JavaScript reads them as local time.
## telemetry

`harness/telemetry/compare.ts` proves the formats against the TypeScript server. What differs or is missing:

- **Analytics is off unless `T3CODE_TELEMETRY_HOST` is set**, on purpose: this is a development build, and the TypeScript
  dev build would send to the public ingest from every machine it runs on. A release build sets
  `telemetry.RELEASE_CHANNEL`, and then the TypeScript rules apply unchanged.
- **Who records what.** Requests, connections, HTTP routes, `server.boot.heartbeat`, `install.owner_observed`,
  `client.thread.started`, `client.turn.requested` and `feature.used` are recorded. Provider turns, runs, delegated tasks
  and tool calls are not: `telemetry.TurnAnalytics` and `telemetry.tool_call_props` build their events and wait for their
  callers in `orch_run` and `mcp`. So do the `Metric`s for commands, effects, provider turns, runs, git, terminals,
  webhooks and secrets.
- **A command sent again after a restart** counts twice. The TypeScript server knows it was a replay; here only the ids
  seen since the start are known, because the answer on the wire does not say.
- **SQL spans.** `db` keeps one statement in 256, and every slow or failed one, and a span per write transaction. They
  have no parent and no `db.name`.
- **Spans inside a request.** Requests, child processes and calls through the weave gates have one; the TypeScript server
  also has one per function inside a service, about five times as many records (969 against 4,694 over six Claude turns).
  Spans noted by `db`, `core.run` and the gates are roots: they are written after the fact, without their caller.
- **The WebSocket's span** has no user agent, and no HTTP span has `client.address`: `pkg/http` does not say who connected.
  Requests refused before a route runs (failed upgrades, 404s from the router, bodies over the limit) have no span.
- **Event loop monitor, heap attribution, heap snapshots.** They watch Node's one loop and V8's heap. There is no
  counterpart for the socket reactor, so `eventLoopStall` is never reported to a client that reconnects.
- **`service.name` stays, the SDK's own names do not:** resources say `telemetry.sdk.name` `t3-blood` and
  `process.runtime.name` `blood`, and the instrumentation scope is `t3-blood`, not `effect`.
- **Invalid values** of `T3CODE_OTLP_HEADERS` and the number variables are logged and ignored; the TypeScript server
  refuses to start.
- **The desktop's late consent.** With `T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING=1` analytics stays off for the life of the
  process, because nothing here reads the login shell's answer later.
- **Memory and CPU gauges** read `/proc`, so they are Linux only.
- **Model names** come from a copy of the bundled manifest in `pkg/telemetry/models.blood`; regenerate it when
  `model-manifest.json` changes.
## orch_search (searchThreads, searchThread, searchThreadStream)

- `visible_rows` (find_rows.blood) reads what `readTimelineIndex` reads, for finding text only. Replace it with
  `orch_read.timeline_index` once that exists.
- A tool result whose kept metadata passes 8 KB loses its MCP app in TypeScript (`compactDynamicToolOutput`), so an empty
  reply beside it is found as "(empty response)" there and not here.
- Where the web renderer's JavaScript throws on a message (see hast), `searchThread` fails in TypeScript and answers here.
- Snippets are cut with `std.text`'s grapheme clusters, which know Unicode 18; Node's know 17. They differ only at
  characters Unicode 17 does not have. `jstext`'s tables are Node's own.
- Half a surrogate pair in a message reads as U+FFFD.

## cloud and relay

pkg/remote is `apps/server/src/cloud`, pkg/relay is `apps/server/src/relay`. Both talk only to the relay the environment
names in `T3CODE_RELAY_URL`; `harness/connect.ts` runs a server against a relay and a cloudflared on loopback.

Security decisions that rest on code nobody has audited:

- **Who may ask for this environment's health or for a pairing code.** `/api/t3-connect/health` and
  `/api/t3-connect/mint-credential` take no session. They trust an Ed25519 signature by the relay's key, checked by
  pkg/jwt over `std.crypto`. A verifier that accepts a forged signature hands a pairing code to a stranger. The checks
  around it (type, issuer, audience, linked user, environment, one exact scope, at most five minutes of life, key
  binding, one use) are plain comparisons, compared with the TypeScript server case by case in the `connect` parity steps.
- **That a relay proof counts once.** The marker's file name is a SHA-256 of the id (`std.crypto.sha256`). A collision
  could only refuse a good proof. The file is created with an exclusive link, as in TypeScript.
- **That others can trust what this environment signs.** Link, health, mint, tunnel recovery and activity proofs are
  Ed25519 signatures by pkg/jwt over `std.crypto`. For the same key and claims they equal the TypeScript server's byte
  for byte, and node verifies them. Whether signing leaks the key through timing was not looked at.
- **That the environment's key cannot be guessed.** A new key's 32 bytes come from `std.sys.Random`. A key the
  TypeScript server made is used as it is, and the other way around.
- **Whom the server talks to.** The relay credential, the CLI's sign-in tokens and the tunnel's token travel over
  pkg/tls, which checks certificates against the system's roots and `NODE_EXTRA_CA_CERTS`. A certificate accepted
  wrongly gives all three away.
- **Which cloudflared runs.** The download is compared with the pinned SHA-256 (`std.crypto.sha256`) before it is
  unpacked or made executable. The transfer's TLS is not relied on.
- PEM reading and writing is a fixed prefix in front of 32 bytes; anything else is refused, also keys a general DER
  reader would take.

Missing or different:

- **Built-in relay and sign-in values.** TypeScript releases have them compiled in. Here they come from the environment
  only, as in TypeScript source builds, so an installed binary needs them set.
- **Signing in** (`t3 connect`: browser and device login, its page) belongs to the CLI. The server reads, refreshes and
  clears the stored sign-in.
- **Not in pkg/remote:** `bootService*`, `selfUpdate`, `pinnedRuntime`, `npmRelease`, `servicePreflight`,
  `serviceProtection`, `serviceSelectionLock`, `serviceLauncher*`, `serviceProtocol`, `updateHandoff` and
  `userManagerOom` are the service's, in pkg/lifecycle and pkg/service.
- **Relay traces** (`traceRelayRequest`, `withRelayClientTracing`) are not sent, and debug lines are not written.
- **Network:** IPv4 only and no `HTTPS_PROXY`. Relay requests do not follow redirects. A server certificate that is its own
  root is refused even when `NODE_EXTRA_CA_CERTS` lists it; node takes it. A client install that is under way
  cannot be stopped in the middle of its download, only between steps.
- **A signing key that cannot be read** makes T3 Connect fail when it is used. The TypeScript server does not start.
- **Windows** gets no cloudflared download.
- `relay-client.ndjson` has no `fiberId`.
- **Agent activity** is one loop: while linked with publishing on, a change that comes from the log is picked up as it is
  committed, and a changed link or preference within a second. Publishing that another process turned off and on again
  starts over within five seconds, where TypeScript waits for the next event.





## ssh

- **Not in the server's registry.** The desktop app owns `ssh.Environments` in the TypeScript product; the server only runs
  commands (`device/SshDeviceHost.ts`), for which `ssh.run_command`, `ssh.base_args`, `ssh.Runner.Live("ssh")` and
  `ssh.Askpass.Live` are ready. Whoever keeps forwards open must also list `ssh.Loops`, which drains their standard error.
- **Windows** is not ported: `ssh.exe`, the Node askpass helper for Win32-OpenSSH, and quoting for cmd and PowerShell.
- **A release archive's download path** ran only up to its error text here. The archive launch was proved with a `t3` already on
  the host. A remote that runs this server instead of the TypeScript one needs `t3 __ssh-helper`, which is the CLI's.
- **The launcher scripts' own shell tests** (`launcherTestHarness.ts`, stale pid files, unreaped servers, older and newer
  clients) stay in TypeScript: the scripts are generated from it and pinned by digest in `launcher_tests.blood`.
  Rerun `tools/ssh-scripts/gen.mjs` when `packages/ssh/src/tunnel.ts` changes.
- **Host order** follows ICU for ASCII names only; others sort after them by code point.
- **Texts** of spawn failures and signals differ from Node's (`spawn ssh: No such file or directory`, a signal's number).
- **macOS** has not been run.

## tailscale

- **Two readers of `serve status`.** `pkg/policy/serve_routes.blood` has its own beside `tailscale.parse_routes_to`; policy
  could use this one.
- **`read_exit_node`** has no caller: `cloud/ConnectReachability.ts` is `remote`'s.
- **Config snapshots.** A late discovery sends a new snapshot to every subscriber, not only to the one that asked.
- **The check of the HTTPS name** uses `pkg/http`: TLS 1.3 only, IPv4 only, no redirects, and `NODE_EXTRA_CA_CERTS` is ignored.
- **`tailscale` is looked up on the server's own `PATH`**; nothing reads the login shell's (`fixPath`).
- **Windows** is not ported (`tailscale.exe`, host-only adapters told by MAC address). **macOS** has not been run.
- **The cloud check** (`--lan` on a VM) dials 169.254.169.254 as TypeScript does; only its effect on the list is tested.
## forge (registry, discovery, identity, repositories), source_control

- **Error causes.** `SourceControlRepositoryError.cause` is not sent; TypeScript serializes the underlying error there.
- **GitHub** has no `Sources` or `Drivers` layer yet, so it is missing from discovery, its lookup, publish and app sign-in answer
  as an unknown host does, and `sourceControl.signInWait`, `signInCancel` and `server.discoverSourceControl` differ in parity.
- **Full server build.** `server.main` with every package needs more memory than the VM has (docs/STATUS.md), so parity ran on a
  build whose registry held only the packages these methods need.
- **Sign-in wait** holds one of the 24 slow workers until the sign-in ends, and a client that disconnects does not
  release it. `Drivers.sign_in_wait` would need the request's feed.
- **Wrong-CPU hint.** On an Apple Silicon Mac an Intel-only tool reads as "failed" rather than "built for another CPU
  architecture": `core.run` does not pass on the spawn error number.
- **Login shell.** Discovery reads `PATH` from the login shell again, as TypeScript does, but nothing does so at startup
  (`fixPath`), and programs started without `core.env_with` or `forge.run_cli` keep the process's `PATH`. The account's shell
  is taken from `/etc/passwd`, so on macOS without `SHELL` it is zsh.
- **Publish** does not fetch before it pushes and does not apply the policy that limits a repository's push hooks
  (`RepositoryHooks`).
- **Lower case** is Unicode's one-to-one mapping: `İ` in a repository name lowers to `i`, in JavaScript to `i` and a combining dot.
- Windows paths and shells are not handled.

## orch_core: restore check

- A checkpoint restore is refused here in one case where TypeScript allows it: a finished subagent in the same worktree whose link card is still waiting.
