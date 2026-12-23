# Orchestration

The interfaces between the orchestration packages. They are in `pkg/orch_model`: types, services and
pure functions, no behavior. Later changes are additive and announced in docs/STATUS.md.

**State today:** `orch_core` implements `EventSink` and `Commits` (`orch_core.Live`). `Orchestrator`,
`Records`, `Outbox` and the effect worker do not exist yet: test against a layer of your own until
STATUS.md says they landed.

## Who implements what

| Service or chain | Implemented by | Used by |
|---|---|---|
| `Orchestrator.dispatch` | orch_core | everyone who changes a thread |
| `EventSink`, `Commits`, `Outbox`, `Records` | orch_core | orch_run, orch_threads, reactors, mcp |
| `Reads` | orch_thread_view | orch_output (transcripts), mcp, orch_threads |
| `SessionHost`, `LiveSessions` | orch_run | provider packages; orch_core |
| `Adapters` (chain) | one layer per driver: provider_claude, provider_codex, provider_acp, ... | orch_run, orch_core |
| `Instances` | providers | orch_run, orch_core |
| `Effects` (chain) | see below | the worker in orch_core |

## A provider session

`Adapters.run(input)` is one whole session on the thread that called it. That thread owns the CLI
process; nobody else touches it. Everything else goes through `SessionHost`:

- `opened` once the runtime accepts operations. Failing before that is a failed open.
- `next` gives the next `Ticket { id, op }` or `.None` at once. `wake_fd` is readable while there is
  one: poll it beside the child's descriptors.
- `reply` exactly once per ticket, later and from another thread if the operation is slow.
- `emit` queues events, which are stored in order, and waits while too many are queued. `false` means
  stop the runtime and return.

Optional operations are announced in `SessionTraits`; without the flag they fail `Unsupported`. The
operations of `Adapters` other than `run` are called inside command decisions: answer from memory.

Events are `contracts.ProviderAdapterV2Event`, generated from the TypeScript schema. Its two
`turn.terminal` shapes are `.TurnTerminal` (completed, interrupted, cancelled) and `.TurnTerminal2`
(failed). `SessionHost.Scripted` is a host for adapter tests.

## Commands

`Orchestrator.dispatch(command)` takes a `contracts.OrchestrationV2ServerCommand`: the client's commands
and the server's own in one union. It is idempotent by command id; a repeat answers `replayed: true`
with the first result. `DispatchError.tag` is the TypeScript error's name, `message` is what a user may
see, `detail` is the innermost cause.

What a user or agent intends is a command. What the server observed (provider output, recovery) is
`EventSink.write`. A `Write` holds events and effects that commit together, under a `Guard` checked
inside the transaction; if the guard fails nothing is written and `committed` is false. `write_all`
commits several groups at once, for batches of provider events. Never call either inside a `store.write`
block.

## Effects

Work outside the database is an effect: a row committed with the events that caused it. The worker
claims rows in order, one at a time per thread (titles have their own lane, an interrupt passes a
waiting steer), and calls the `Effects` chain. Wrap the chain, match your requests, pass on the rest.

| Request | Handler |
|---|---|
| `provider-turn.*`, `provider-session.*`, `runtime-request.respond`, `provider-runtime.continue` | orch_run |
| `checkpoint.capture` | orch_run finalizes the run and calls orch_threads for the capture |
| `provider-thread.rollback`, `thread-title.generate`, `delegated-tasks.stop` | orch_threads |
| `thread-content.purge` | orch_output (`Output.Effects`) |
| `terminal.cleanup` | terminal; it also releases the thread's devices |
| `preview.cleanup`, `attachment.cleanup` | preview |
| `scheduled-tasks.cleanup` | workflows |

A handler may run twice after a crash, so make it idempotent. It returns `.Failed` to be retried with
backoff (five attempts, except the ones that own a starting run) or `.FailedForGood`. When
`will_retry` is false, settle what the user sees before returning. A long handler polls
`Outbox.is_cancelled`. An effect nobody handles fails and says so in its row.

## Reads

`Records.thread(id, fields, filter)` is `getThreadRecords`: the thread row and the collections you ask
for. Compose what you need from it (a turn start, a rollback) in your own package. `Reads` is what
screens and tools show.

## Topics

| Topic | JSON |
|---|---|
| `EVENTS_TOPIC` | every committed `OrchestrationV2StoredEvent`; `seq` is its sequence |
| `thread_topic(id)` | the same, one thread |
| `PROJECTS_TOPIC` | every committed `ApplicationProjectEvent` |
| `suggestion_topic(thread)` | the predicted next prompt, never stored; orch_run publishes |

Live command output has no topic of its own to publish to: whoever runs a command calls
`orch_output.CommandOutput.append(thread, item, chunk)` for each raw chunk, escapes included, and `finish(thread, item)`
right before it commits the settled item. `orch_output.Viewers.is_viewed(thread)` says whether a client has the thread open;
a stream that shows a thread watches `orch_read.viewing_topic(thread)` to count as one.

Publication follows commit order. A loop inside the server should not hold a feed: use
`Commits.wait(after, timeout_ms)` and read from `Records.events`, which loses nothing when it falls behind.

## Ids

`orch_model.run_id`, `root_node_id`, `provider_thread_id` and the rest produce the TypeScript server's exact
text. Stored rows and retries depend on it, so never build one by hand.
