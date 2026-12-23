# agentproc

Spawns and supervises long-lived agent CLIs (Claude, Codex app-server, ACP agents, OpenCode, Pi,
Muse) without a thread per child. Wire `provide { agentproc.Os }` once at the root; everything that
touches a child `needs { agentproc.Os }`.

## Interface

| Call | What it does |
|---|---|
| `spawn(Spec { program, args, cwd, env, limits })` | Starts the child in its own process group with three nonblocking pipes. `env` is the whole environment. |
| `p.send(line)` | Queues `line\n` for stdin and writes what fits. `SendError.Full` past `max_pending_input`, `.Closed` once the child is gone. |
| `p.watches()` | Descriptors to register in your poller. Re-read after every `send` and `pump`. |
| `p.pump(mut lines)` | Never blocks. Flushes stdin, appends complete stdout lines, keeps the stderr tail, reaps. |
| `p.finished()` | `Exit { code, signal }` once the child ended and stdout is drained. |
| `p.stderr_tail()` | The newest `stderr_tail` bytes of stderr. |
| `p.stop(now_ms)` then `p.tick(now_ms)` | Close stdin, then SIGTERM, then SIGKILL on the group. `tick` returns the next deadline. |
| `p.kill()` | SIGKILL the group now. |
| `p.wait(timeout_ms)` | Blocking poll on one child, for callers without a loop and for tests. |
| `Env.inherited()`, `set`, `remove`, `remove_all` | Build the child environment; drop ambient credentials before spawning. |
| `LineBuffer`, `Tail` | The bounded NDJSON framing and ring used above. |
| `Rpc` | JSON-RPC 2.0 ids, pending requests and message classification. `versioned: false` for Codex. |

Call `pump` until `finished()` is `Some`, or the descriptors stay open.

The child runs under a small `/bin/sh` watcher holding a pipe only this process writes to. If this
process dies, the watcher stops the child's group (SIGTERM, then SIGKILL after 5 s). A program that
is missing shows up as exit code 127 with the shell's message on stderr.

Linux only today: exit readiness uses `pidfd_open`, and `O_CLOEXEC`/`F_DUPFD_CLOEXEC` are the Linux
values.
