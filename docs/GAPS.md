# Gaps

## foundation (core, rpc, web, auth, environment, server)

- **Database.** `db_interim` stands in for `db`: it makes only `auth_sessions` and `auth_pairing_links`, records no
  migration, and cannot open a database the TypeScript server made. Replace it in `store`, `auth` and `server`.
- **DPoP.** No proof checks, so proof-bound tokens and tickets are refused, `dpop-access-token` is not in the auth
  descriptor and `accessTokenRenewal` is not advertised. Needs ES256 verification and replay markers.
- **Auth routes.** Missing: `pairing-token`, pairing link and client revocation, T3 Connect devices, everything under
  `/oauth/mcp`, `subscribeAuthAccess`, the reusable dev token and desktop bootstrap tokens. `Auth.revoke` exists and
  closes a session's sockets, but only re-pairing a browser uses it.
- **Client address.** `pkg/http` does not tell a handler who connected, so `client_ip_address` is known only from
  `X-Forwarded-For`, and `--lan` (private networks only) cannot be enforced; the flag is refused as unknown.
- **WebSocket compression** (`permessage-deflate`) is not negotiated and HTTP answers are not gzipped. Both cost
  bandwidth on remote links, not correctness. `std.compress` has the codecs.
- **IPv6.** `pkg/http` listens on IPv4 only; `--host ::1` is refused with a message.
- **Defect texts** for undecodable payloads and invalid JSON are worded differently from Effect's.
- **`serve` flags** not accepted: `--bootstrap-fd`, `--log-websocket-events`, `--tailscale-serve`, `--lan`,
  `--completions`. `serve` prints the pairing URL but no QR code or app link.
- **Startup.** No older-service check, legacy-owner check, managed policy, expired-upload sweep, no-copy-on-write
  mark, tracing, OTLP export, analytics or `anonymous-id`. The lock file is not watched for being replaced.
- **Server config** has empty `providers`, `keybindings` and `availableEditors` and default settings until the
  packages that own them add a `Contrib` layer.
- **Machine kind and label** are detected on Linux only.

## agentproc

- Linux only: exit readiness uses `pidfd_open` and the fcntl constants are Linux's. macOS needs `EVFILT_PROC` and its own values.
- Only the child's process group is stopped. Descendants that call `setsid` survive; the TS server also tracks them by process table and records the pid so a restarted server can reap it.

## provider_claude

The adapter reproduces the TypeScript event stream for the 37 recorded Claude transcripts. Not ported:

- Typed entities: events are `std.json.Value` records with the wire field names, not the `contracts` types (that package had not landed). Needs a pass once it does.
- Orchestrator-facing adapter operations (`ensureThread`, `resumeThread`, `forkThread`, `rollbackThread`, model selection changes) and reading Claude's history files to find fork/rollback cursors. The launch flags for resume, resume-at and fork exist; fork and resume-at were not run live.
- Live command output (`command_output.delta`): the host must tail Claude's task output file.
- Continuation turns do not republish the provider thread when the turn starts (the TS adapter does, at a point unordered against the CLI's frames).
- Workflow sub-agents, forked-skill transcripts, recovering sub-agents after a restart, sub-agent model/effort from transcripts.
- Goals, monitor and scheduled-wakeup notices, wake report notifications, `background_work.updated`/`lost`.
- Stopping background tasks (`stop_task`) when a turn is interrupted or fails; backgrounding foreground sub-agents on steer; holding a result until a queued steer is read.
- The unanswered-request and provider-retry watchdogs, and the "conversation not found" recovery.
- MCP Apps, MCP sign-in notices; elicitations and user dialogs are declined.
- Attachments other than images (PDF budget, file paths), skills, app context, session titles, prompt suggestions, usage-limit publishing.
- Task-list tools (`TaskCreate`/`TaskUpdate`) do not feed the todo list; `TodoWrite` does.
- Most of `ClaudeAdapterV2.test.ts` (116 cases): ported are the runtime query policy, approval presentation and permission-decision cases; behavior is otherwise pinned by the replay fixtures.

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
- Decoding is slower than `@derive(std.Json)` on the same struct (see docs/CONTRACTS.md). One pass could go by making the readers check punctuation themselves instead of validating the text first.
