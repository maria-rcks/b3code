# Architecture

`t3-blood serve` is one process, one binary, a fixed set of threads and a registry of packages. A
subsystem is a package that wraps four small service chains and adds one line to
[`pkg/server/registry.blood`](../pkg/server/registry.blood). Start from
[`pkg/example`](../pkg/example/notes.blood): it is compiled and tested, and every snippet here is
from it.

## Packages

| Package | Holds |
|---|---|
| `core` | config and paths, ids, timestamps, the event bus, background loops, short commands, secrets, contributions |
| `rpc` | Effect RPC's protocol, the socket reactor, the method registry, scopes per method |
| `web` | the HTTP route registry and the contract's error bodies |
| `store` | the database pool |
| `auth` | pairing, sessions, tickets, and the checks routes use |
| `environment` | descriptor, lifecycle events, server config |
| `t3cli` (`pkg/cli`) | the command line: parsing, help, completions, configuration, the commands |
| `server` | startup, shutdown, the registry |
| `db` | one connection to `statev2.sqlite`, its migrations ([DB.md](DB.md)); the engine is `vendor/bsqlite/engine` |
| `contracts` | the contract's types and codecs ([CONTRACTS.md](CONTRACTS.md)) |
| `telemetry` | trace files, OTLP export, metrics, diagnostics, product analytics |
| `example` | the template; not in the registry |

Dependencies point one way: `core` <- `rpc` <- `web` <- `auth` <- `environment` <- `server`, and
subsystems sit between `auth` and `server`. New packages go in `pkg/<name>` and are picked up by
the workspace glob; packages at the top level are listed in `workspace.blood`.

## Adding a subsystem

1. Copy `pkg/example`, rename it, and declare in `package.blood` the packages it uses. Every
   `Dep` on a workspace package repeats that package's `caps`, or the build says a package
   "hands X the capability Y it may not reach".
2. Export `pub bundle Live = { Thing.Live, Thing.Rpc, Thing.Http, Thing.Loops }`, leaving out what
   it does not have.
3. Add `thing.Live,` to `Packages` in `registry.blood` and a `Dep` to `pkg/server/package.blood`.
4. Run `node tools/weave/gen.mjs` and commit `pkg/server/weave/` with it.

That is the whole wiring. Run step 4 again after changing an operation of a service that another
package uses, and after a merge that touched `pkg/server/weave/`: never resolve those files by hand. The four chains work the same way: a layer wraps the one below it,
handles its own names and passes the rest on.

| Chain | For |
|---|---|
| `rpc.Methods` | RPC methods |
| `web.Routes` | HTTP routes |
| `core.Loops` | background work |
| `environment.Contrib` | fields of the server config, capability flags, config events |

```blood
pub layer Notes.Rpc: rpc.Methods needs { rpc.Methods, Notes, core.Bus } {
    fn list(mut out: rpc.Table) {
        out.add(.IssuesCreate, .Fast)
        out.add(.OrchestrationSearchThreadStream, .Fast, 8)
        rpc.Methods.list(mut out)
    }
    fn call(c: rpc.Call) -> rpc.Exit {
        match c.method {
            .IssuesCreate => add(c)
            _ => rpc.Methods.call(c)
        }
    }
    ...
}
```

A method is a `contracts.RpcMethod`, so a misspelled one does not compile, and whether it streams comes
from the contract. Before it runs, the reactor has checked the session for `method.scope()`. A check that depends on the payload is
the handler's: `c.require("providers:manage")`. A method of the contract nobody registered answers
with a defect naming it, and the log says so.

Set a capability flag in `Contrib.capabilities` only when the feature works. Clients hide what is
not advertised, which is the honest form of "not ported yet".

## Worlds

Blood compiles a layer anew for the exact layers below it and hands it their state as hidden
arguments, one for each state field on each path. Two services that share a third carry it twice, so
the cost of one static chain grows exponentially with its depth: with 353 layers one RPC layer took
22,000 arguments, and the build was killed at 30 GB.

So each line of `Packages` is a **world**: it is built once, on its own thread of `provide`, and
reaches the others through **gates** (`pkg/gate`). A gate is an address in a table; behind it the
owner answers with its own layers. The generator writes, for each service that crosses, a layer
`…Via` with the same operations, so callers and tests see the ordinary service. A call through a gate runs on the caller's
thread, so lanes, task scopes and cancellation are unchanged.

What a package may put in `needs`:

- **Its own services**, as many as it likes, but they still multiply inside the world. Prefer a few services
  with state at the bottom over a tower of layers that each need the one before.
- **The ground** (`Ground` in `registry.blood`: `core.*`, `store.Store`, `policy.Policy`, ...) and
  `std.*`. These are passed directly. Adding to the ground costs every layer of every world.
- **A service of another package.** It costs one argument. Its operations cross as values: arguments
  and results are copied, and an operation that takes a function cannot cross.

Rules that follow:

- A layer that takes a name **another package lists** must say so in `list` with `out.wraps(.Method)` (or
  `out.wraps("route")`), and pass on what does not concern it. The server otherwise goes straight
  to the package that listed the name. The later line in the registry is asked first.
- A `let` step may call another package only if that package's world opens first. The generator orders worlds by
  their needs; where two need each other, the registry's order decides, and a call that comes too
  early ends the process with the gate's number.
- If a layer in a bundle uses a service that a later line of the registry wraps, the generator refuses: split the bundle.
- `node tools/weave/gen.mjs --list` prints every world with what it carries and where its needs come from.

`node tools/weave/gen.mjs --unused` lists the layers no world has, and the stand-ins (`None`, `Unavailable`) still
registered.

Tests are not affected: they `provide` layers directly, as before.

### The budget

`tools/weave/budget.sh <vm>` builds a commit cold under a memory limit, prints peak memory, time, binary size and the
largest function against their limits, and checks that a server with an open socket, a running turn and an open terminal
stops within five seconds of SIGTERM and leaves no child. An empty store is not a cold build: compiled objects are also
kept in `~/.cache/blood`, and `BLOOD_OBJ_CACHE=0` turns that off.

The goal was 6 GB and 60 s. With every package registered it is 9.7 GB and 85 to 115 s, and wiring no longer explains it: the largest
functions are the contract's codecs, LLVM alone needs 57 s of all 16 cores, and the cost now grows with the amount of
code (96,000 functions), not with the depth of the registry. Fewer workers, checking in a process of its own, `--opt 1` and the
allocator's settings change neither number much. What would: less generated contract code, or fewer copies of the generic
containers (a third of all IR is a function compiled again for other types).

## Commands

`t3cli` parses the command line the way Effect CLI does. `pkg/cli/tree.blood` declares every command
of the TypeScript CLI and is written by `tools/cli-gen/gen.mjs`, so help, usage errors and
completions of a command exist before its port does. A command runs when a layer over
`t3cli.Commands` in `CliCommands` (`registry.blood`) handles its path; until then it says that it is
not available. The head of [`pkg/cli/commands.blood`](../pkg/cli/commands.blood) shows such a layer.
`main` parses with `t3cli.begin`, runs `serve`, `start` and the bare invocation itself because the
server's threads may not use services a layer holds, and ends with `t3cli.finish`.

`harness/cli/compare.mjs` runs the same command lines through both CLIs and compares exit status,
standard output and standard error:

```sh
T3_BLOOD=/tmp/t3-blood node harness/cli/compare.mjs            # everything
T3_BLOOD=/tmp/t3-blood node harness/cli/compare.mjs usage --only 'auth pairing'
```

## 1. Concurrency

| Threads | Work | May block |
|---|---|---|
| 1 HTTP reactor (main) | `pkg/http`: accept, parse, write, `/ws` upgrades | no |
| 1 socket reactor | every WebSocket: frames, acks, scopes, heartbeats | no |
| 4 press threads | compression of WebSocket messages over 8 KB, and of any for a connection whose tables were dropped | no |
| 6 fast workers | RPC methods in lane `.Fast`: memory and database | milliseconds |
| 2 to 24 slow workers | lane `.Slow`: child processes, network, big files | yes |
| 8 HTTP workers | `web.Routes` handlers | yes |
| 1 + loops | `core.Loops` | yes |

Nothing is per connection. Idle threads are parked; [numbers.md](numbers.md) has what the server holds at rest and at work.

**The bus** (`core.Bus`) carries everything from threads that work to clients that watch. Each RPC
request owns a feed, a bounded queue the socket reactor drains as the client acknowledges chunks.

- A stream **fed by events** follows a topic, pushes its snapshot, and skips what the snapshot
  covers. Follow before you read, or a change in between is lost:

  ```blood
  core.Bus.follow(c.feed, TOPIC)
  for r in Notes.after(0)? { c.push(r.1.title); core.Bus.skip_through(c.feed, r.0.to_u64()) }
  .Open
  ```

- A stream **woken by events** watches a topic, and `pull` builds the next values from the
  database when the topic fired and the client has room. Its position lives in the feed's memo. Use
  this for anything large or per client, threads above all: a slow client costs a position, not a
  queue.
- An event is encoded once and copied to its subscribers. If clients need different shapes,
  publish to different topics and let `open` pick.
- `Bus.listeners(topic)` is `0` when nobody watches: skip the work.
- A feed over 64 MB closes its connection. The client reconnects and gets a new snapshot.

**Nothing polls at rest.** The server wakes about once a second with a client and quiet threads; a loop that
sleeps and looks undoes that. `harness/bench/idle.ts` measures it and `harness/bench/wakeups.sh` names the culprit.
- A repeating loop names what makes it due: `on: ["settings"]`, `core.ACTIVITY`, or a signal of your own sent with
  `core.Spawner.signal(name)`. `every_ms` is then only for what has a clock, an hour if nothing does.
- A deadline is `core.Spawner.within(loop, ms)`: call it at the end of a run for the next one.
- A file is `core.Spawner.watch(path, signal)`.
- A long-lived loop waits with `core.Spawner.pause(key, signals, ms)`, `false` at shutdown.
- A thread with its own `Poller` waits with `core.wait_woken` and must be rung to stop (`core.ring_at_end`).
- Threads that wait for each other's state use `core.Bell`: count, look, wait.

**Memory.** With a hundred threads, what each of them keeps is most of the server. A parked thread holds the deepest
stack it ever had, the free end of its own heap and a 72 KB queue of Blood's runtime.
- A long wait goes through `core.Spawner.pause`, `rpc.Queue`, `rpc.Press`, an HTTP worker or a session's loop. After
  two seconds in vain these call `agentproc.give_back`, which returns the dead stack and the heap's end
  (`pkg/server/resting.blood`). A provider's loop asks for it with `orch_model.SessionHost.resting` right before it waits.
- Blood ends idle pool threads only from the last one started down, so one long-lived thread started during a burst
  keeps every idle one before it. Start what lives long at boot, and let what was started for a burst end.
- `std.sync.Channel.new(n)` takes the room for `n` items at once. Use `0`, which grows, and compare `len()` with the limit.
- Strings up to 56 bytes come from 16 KB slabs of the thread that made them. A few that live long keep a slab each, and
  those another thread drops are found again only by chance. So drop what a job made when the job ends and on the same
  thread, move a list to the next thread and do not copy it, and do not leave values of the last job in a buffer that is
  kept, as the SQL engine did with its rows.
- Read connections are lent last-in first-out, so only as many are warm as are needed at once. `store.Store.shed` drops
  their caches 3 s after the last turn.

**Loops.** `Loop { name, every_ms }` repeats and never overlaps itself; `every_ms: 0` runs once and
may live as long as the server. Start one at run time with `core.Spawner.start("thing.session", id)`
(list it with `on_demand: true`). A long-lived loop holds a thread: one per provider session is
fine, one per client is not. Shutdown cancels the loops' task scope, so wait with
`std.tasks.sleep(d)?` or a timeout and stop when it fails.

**Child processes.** `core.run` is for commands that end: it captures output, kills the child on
timeout, on too much output, or when the request it was given (`cancel: .Some(c.feed)`) is
cancelled. A CLI that lives as long as a session is `agentproc`'s: one loop owns the `Proc`, polls
its `watches()`, and publishes what it reads to a topic.

**Cancellation.** A client's interrupt or disconnect closes the request's feed at once. The worker
notices through `c.cancelled()`, or because `c.push` answered `false`; check it in long work.

**Traps** end the process: `v[i]` and `s[a..b]` past the end, a cut inside a character, `a - b` below zero, a number past
its range, a failed `assert`, a stack overflow. Data from outside goes through `pkg/within` (`cut`, `rest`, `part`,
`word`, `octet`, `less`, `ns`, `stamp`), which has an answer for every input, or `get_view` and typed failures.
`node tools/traps/check.mjs` walks every function and fails on an operation it cannot prove; put `within` there, or, once
you have read it, add it with a reason: `--allow 'reason' pkg/x/y.blood:12`. `within.less` stops at zero, so do not let
it be what ends a loop.

A trap cannot be contained in Blood 0.0.19. Recovery (`_setjmp` at an `@export` or `@c_fn`) exists only in libraries
(`--emit cdylib`), an executable always calls `_exit(101)`. In a library it still does not reach our code: a closure
passed to C runs with recovery switched off, and layers, workers and gates are closures. Where it does work, it
skips every `defer` and poisons each lock held, which for the bus or the database pool ends all requests anyway. The
newer standard library in blood-src has `std.rt.pool_live_drain`, which reports a task's trap to the scope that owns
it; it depends on the same recovery. So a crash has to be cheap instead: commits are durable before they are
acknowledged, `processes.ProviderProcesses` stops the agents a dead server left, and the service manager starts the next
server about 5 s later, though not after a fifth crash within 300 s (`StartLimitBurst`, as in TypeScript's unit).
`harness/fuzz/crash.ts` proves the first two, `tools/service/e2e.mjs` the third.

## 2. RPC and HTTP registration

Above. HTTP handlers return an `http.Outcome`, so server-sent events, streamed bodies and proxying
are `pkg/http`'s own. `auth.require(req, scope)` gives the session or the response to send. A route
asks for a bigger body with `max_body` (up to 64 MB); with `gated: true` a `web.Gate` layer sees its head
first and can refuse it before the body is read. A body that keeps coming is a `web.Streams` stream: open
one, return `web.event_stream(id)`, and push `web.sse(json)` from any thread until it answers `false`. The `/ws` upgrade is the only check that
touches the database on a reactor thread: one indexed read, because `pkg/http` cannot upgrade from
a worker.

## 3. Services

Every service is a `shareable service`, because workers call it from other threads. That means its
layers may need only shareable services: no `std.sys.Env`, use `core.Config.env(name)`. State is
`std.sync.Shared<std.sync.Mutex<T>>` in a `let` step.

Tests replace what they do not test:

```blood
provide { std.sys.Host, core.Bus.Live, Notes.Broken, rpc.Methods.None, Notes.Rpc } {
    assert rpc.Methods.call(call("example.add", ...)) == .Fail { json: ... }
}
```

Compiler rules that cost time:

- A `let` step in a layer is one call without nested calls; put the rest in a function.
- A closure can hold neither another closure nor a `return`. Give `store.write` a block that calls
  one named function.
- `blood build` once refused two fork loops in `server.serve` with `UseUninit` after `blood check` had
  passed; small copies of the code build. If you meet it, fork from a helper with its own scope, as
  `rpc.run_workers` does.
- `view str` in a `const` passes `blood check` and fails `blood build`. Use `str`.
- `blood check` does not find everything `blood build server.main` does. Build before you push.

## Telemetry

`pkg/telemetry` traces every connection, request and HTTP route. Add to it with what you already have:

```blood
let s = std.Log.span("git.status", [.Str("git.cwd", cwd)])   // lands inside the request's span
s.end()                                                       // or .end_with(.Error, [.Str("error", "GitError: no ref")])
```

A log line written during a request becomes an event of its span, which is what Settings > Diagnostics
shows. A forked task is not part of its parent's span unless you pass it: `std.Log.span_at(.Info, "", .Some(c.mark.span), name)`.
Metrics are `telemetry.count(.GitCommands, [.Str("operation", op)])` and `telemetry.observe`. Product events are
`telemetry.record("feature.used", telemetry.Props.new().text(...))`: closed words and numbers only, never a path, an
id or text a person wrote. Name the services you use in `needs`; in a test provide `telemetry.Hub.None`
and `telemetry.Analytics.None`.

## 4. Database

[DB.md](DB.md) is the interface; `store` lends connections:

```blood
let rows = store.read { mut d => select_after(mut d, rowid)? }?
store.write { mut d => insert(mut d, note)? }?
```

There is one writer. `write` runs its block in `BEGIN IMMEDIATE`, commits when it returns and rolls
back when it fails, so read, decide and write in one block. Publish events after `write` returns.
Never call `read`, `write`, a process or the network inside a block. Eight readers serve `read`.

`store.Store.Open` migrates before anything else starts. Name `db`, never `bsqlite`.

## 5. Wire conventions

- **Types.** Use `contracts` for everything on the wire: `c.input<T>()`, `rpc.Exit.ok(v)`, `c.push(v)`,
  `web.answer(200, v)`. The comment beside each `RpcMethod` names its payload, success and error
  types. Never declare a second copy.
- **Errors.** A service fails with its own small enum. One function in the package turns that into the
  method's error union and returns `rpc.Exit.fail(...)`; see `failed` in the example. What the contract
  has no error for is `.Die { message }`. Messages are fixed text; causes go to the log. A payload that
  does not decode is a defect (`bad.exit()`), as in `RpcServer`.
- **Null or absent.** Absent is `Option<T>`; absent or null is `Option<Option<T>>`. `Schema.Void` is
  `null` (`rpc.Exit.void()`).
- **Time.** `core.iso(ms)` writes what `toISOString()` writes, always three digits; the database
  compares these as text. `core.now_ms()` is `Date.now()`.
- **Ids.** Branded ids are `contracts.ThreadId { value }` in wire types. Inside a service and in SQL use
  `str`.
- **JSON outside the contract** (files, tokens) uses `@derive(std.Json)`. `rename_all: "camelCase"` on
  an enum renames its variants, not their fields, and `rename_all_fields` is not in 0.0.19.
- **Already JSON?** Use `.Ok { json }`, `c.push_json` and `web.json`; do not decode to encode again.
- **Client capabilities** in the socket's URL are `c.param("clientCapabilities")`.

## 6. Contract types

`pkg/contracts` is generated from `packages/contracts`; [CONTRACTS.md](CONTRACTS.md) says how to find a
type and regenerate. A type that decodes or encodes differently from the TypeScript schema is a bug
in the generator, not something to work around in a handler.

The server config is assembled the same way everywhere: `environment.server_config` builds a
`contracts.ServerConfig` with empty defaults, and each package fills its fields in
`Contrib.config`. A package that owns settings, keybindings or providers replaces the defaults and
lists the topics that carry its `ServerConfigStreamEvent`s.

## Build times

On the 8-core VM, Blood 0.0.19:

| | |
|---|---|
| `blood check`, nothing cached | 13 to 16 s |
| `blood check` after an edit in `core` / in a leaf | 1.4 s / 0.1 s |
| `blood build server.main`, nothing cached, 16 cores | 85 to 115 s, 9.6 GB |
| `blood build server.main` after an edit in `core` / in a leaf | 3.9 s / 4.5 s |
| the same with `--dev`, after an edit in a leaf | 3.0 s (7 s cold) |

An incremental build costs about the same wherever the edit is, because linking and the root's own
code dominate. Building with an unchanged tree takes 0.1 s.

- Work with `blood test pkg/<yours>`; it checks only what the tests reach.
- One package per subsystem, several files of a few hundred lines. Split a package when two people
  would edit it at once, not by size.
- `core` and `rpc` are under everything: keep them small and their public names stable. A type two
  subsystems share belongs to the one that owns it, not to `core`.

## Running it

```sh
blood pkg lock                                  # once per checkout, and after a manifest change
blood check && blood test pkg/<yours>
blood build server.main -o /tmp/t3-blood
/tmp/t3-blood serve --base-dir /tmp/home --port 4802 --static-dir ~/web ~/project
```

`tools/slice.ts` drives a running server with the unmodified TypeScript client; its first lines say
how to run it. `tools/raw.mjs` prints raw frames, for comparing an answer with the TypeScript
server's byte for byte.
