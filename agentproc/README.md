# agentproc

Spawns and supervises long-lived agent CLIs (Claude, Codex app-server, ACP agents, OpenCode, Pi,
Muse) without a thread per child. Wire `provide { agentproc.Os }` once at the root; everything that
touches a child `needs { agentproc.Os }`.

## Interface

| Call | What it does |
|---|---|
| `claim(state_dir)` | Once at server startup: announces this server and stops the recorded CLIs of servers that died. `release()` it on shutdown. |
| `spawn(Spec { program, args, cwd, env, limits, state_dir })` | Starts the child in its own process group with three nonblocking pipes. `env` is the whole environment. With `state_dir`, the child is recorded before it may run. |
| `p.send(line)` | Queues `line\n` for stdin and writes what fits. `SendError.Full` past `max_pending_input`, `.Closed` once the child is gone. |
| `p.watches()` | Descriptors to register in your poller. Re-read after every `send` and `pump`. |
| `p.pump(mut lines)` | Never blocks. Flushes stdin, appends complete stdout lines, keeps the stderr tail, reaps. |
| `p.finished()` | `Exit { code, signal }` once the child ended and stdout is drained. |
| `p.exited()`, `p.is_connected()`, `p.release()` | The exit before stdout is drained, whether stdout is open, and letting go of a stdout a detached grandchild holds. |
| `p.dropped_lines()` | Lines over `max_line`, which were skipped. |
| `p.stderr_tail()` | The newest `stderr_tail` bytes of stderr. |
| `p.stop(now_ms)` then `p.tick(now_ms)` | Close stdin, then SIGTERM, then SIGKILL on the group. `tick` returns the next deadline; call it while the child runs too, for the tree reads below. |
| `p.terminate(now_ms)` | SIGTERM at once with stdin left open, then SIGKILL after `kill_grace_ms`. |
| `p.kill()` | SIGKILL the group and everything else the child started, now. |
| `p.work()`, `p.settle()` | Optional: read the child's tree every second only while it works. Call `work` when a prompt is sent and `settle` when its turn ends. |
| `p.wait(timeout_ms)` | Blocking poll on one child, for callers without a loop and for tests. |
| `Env.inherited()`, `set`, `remove`, `remove_all` | Build the child environment; drop ambient credentials before spawning. |
| `LineBuffer`, `Tail` | The bounded NDJSON framing and ring used above. |
| `Rpc` | JSON-RPC 2.0 ids, pending requests and message classification. `versioned: false` for Codex. |

Call `pump` until `finished()` is `Some`, or the descriptors stay open.

The child runs under a small `/bin/sh` watcher holding a pipe only this process writes to. If this
process dies, the watcher stops the child's group (SIGTERM, then SIGKILL after 5 s). A program that
is missing shows up as exit code 127 with the shell's message on stderr.

## What is stopped besides the group

A job that calls `setsid` leaves the group, and nothing points back to the child once its parent
exits. So the tree is read from `/proc` every second while the child works, and once more by `stop`
and `kill`. After the child exits, each known job is SIGKILLed if its pid still has the start time
that was seen. A process is only ever known as the child of one already known. A job whose parent
exits before any read is missed, as it is by the TypeScript server's poll.

`claim` and `state_dir` use the TypeScript server's files (`STATE_DIR/provider-processes/ID.json`)
and rules, so either server cleans up after the other: a record counts only for the same host and
the same `state_dir` spelling, its owner must be gone, and only the recorded CLI is killed, if its
boot id and start time match.

Linux only today: exit readiness uses `pidfd_open`, and `O_CLOEXEC`/`F_DUPFD_CLOEXEC` are the Linux
values.
