# harness

Tooling that treats a T3 Code server as a black box started by a command. Servers:

| name | command |
| --- | --- |
| `ts-src` | `node src/bin.ts` in the checkout's `apps/server` |
| `ts-bundle` | `node dist/bin.mjs` (build first: `vp run --filter t3 build` in the checkout) |
| `blood` | `$T3_BLOOD`, default `t3-blood` on PATH |

Each is run as `<command> serve --base-dir <dir> --port <n> --host 127.0.0.1 <project>` and is ready
when it prints `Token: <pairing credential>` and answers `/.well-known/t3/environment`.

## Check your methods

```sh
harness/parity.sh <vm> --only 'vcs.*'          # about 15 s
harness/parity.sh <vm>                         # all 274 RPC methods and the HTTP routes, about 40 s
```

The resource and process rows need the TypeScript server's native monitor, which a source checkout does
not ship. Build it once on the VM and name it, or those rows differ for want of it on the reference side:

```sh
(cd ~/t3code/native/resource-monitor && CARGO_TARGET_DIR=~/monitor-target cargo build --release)
T3CODE_RESOURCE_MONITOR_PATH=~/monitor-target/release/t3-resource-monitor harness/run.sh <vm> ...
```

Set `T3_BLOOD=/path/in/vm/t3-blood` if the binary is not on the VM's PATH. The VM needs `~/t3code`
at the pinned commit with dependencies installed. `--verbose` prints every differing step,
`--out <file>` writes the JSON, `--help` lists the groups.

Each method ends as one of:

| status | meaning |
| --- | --- |
| `pass` | same answer, and at least one step really succeeded on TypeScript |
| `pass-error` | same answer, but TypeScript only ever errored here, so only the error path is proved |
| `differ` | a step answered differently; the first difference is printed |
| `not-implemented` | the candidate said it does not implement it |
| `blocked` | the group stopped before reaching it, usually because setup such as creating a project failed |

The `scope` column replays each payload from a session that lacks the permission and compares the
refusal. Ids, times, ports, paths and hashes are normalized; values that describe the machine or the
moment compare by keys and types (`shape` in the step). Errors always compare by value.

Steps are in `parity/steps/`; add one beside its neighbors. Methods that would update the server,
download software or reach the public network are only called without permission.

## Managed policy

```sh
harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node policy.ts'   # both servers under 20 policies, about 25 s
harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node parity/feedback-cross.ts'   # feedback cards of the TypeScript server, answered by both
```

Compares starts, exit codes, refusals, what clients are told, effective settings, refused writes, the
saved file and the `tailscale` commands run. `tools/policy/diff.sh ~/t3code` compares the rules alone on
about 2300 generated policies and 12000 writes.
## Reads over one database

`reads/output.ts` fills a database with random turn items of every shape, starts both servers on copies of it and compares
`getTurnItem`, `subscribeCommandOutput`, the preview theme stream and the transcript route, with bytes and latency:
`harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node reads/output.ts --items 600'`, about a minute.

## Moving from V1

`legacy.ts` starts both servers on one V1 home (300 threads of 40 messages) and compares the lifecycle stream, a read and a
command that arrive during the import, every stored row, a second start, a start stopped half way and a V1 database that cannot be imported:
`harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node legacy.ts'`, about 75 seconds.

`reads/threads.ts` puts the same random threads (finished, running, folded, forked, imported, deleted, hundreds of turns) into
both running servers' databases and compares `getThreadProjection`, `subscribeThread` with every opt-in and cursor, and the HTTP
snapshots, history pages and jumps, by value and by bytes before compression; the last line says which paths it took.
`--seed n`, `--old` (rows of older builds), `--pruned`, `--replay` (threads the reference makes with Replay turns instead),
`--only transcript`, `--time`. `reads/live.ts` watches Replay turns and checks every live frame against the TypeScript server
reading the same log.

`lifecycle-cross.ts` gives both servers the same threads and runs one sequence of commands and turns on each (rewinds, forks, provider
switches, restored worktrees, restarts), then compares every row, file, git ref and request: `node lifecycle-cross.ts [--only a,b]`,
about 25 minutes for all. `LC_OUT=<folder>` keeps both results, `LC_ROOT=<name>` lets two run at once.

`replays/run.ts` runs the TypeScript repo's recorded provider fixtures through both whole servers: `replays/cli.mjs` stands in for the
provider's program and plays the transcript, and the final projections are compared. `node replays/run.ts [--only codex/,simple]`, about
12 minutes for all. Not run: Cursor and OpenCode (recorded below their process) and scenarios that move the test clock.

`telemetry/run-metrics.ts` compares what both count for finished runs.

## Benchmark

```sh
harness/run.sh <vm> 'node bench/bench.ts --servers ts-bundle,blood --rounds 3 --out ~/bench.json'
```

`--quick` shortens every window, `--only startup,quiet,turns,working,reconnect,rpc,fanout` picks
scenarios. A full run takes about 6 minutes per server per round; keep the VM otherwise idle.
`baseline/bench.json` holds the TypeScript numbers (16 vCPU AMD EPYC, 31 GB, 3 rounds) for `ts-src`
and `ts-bundle`. `ts-bundle#b` is the same server run again, and `noiseFloorPct` is how far the two
medians were apart: a difference inside it is not a result. A `#suffix` on any server name makes
such a second copy.

### Reconnect compression

Use this script from the repository root for both release binaries. It compares each with Node's
default raw zlib compressor. Each of 24 clients starts with an empty window and receives a shell,
a status update and ten thread snapshots. Both decoders must recover the original messages.
The script also checks parked streams with zlib after Blood drops its match tables between messages.

```sh
blood build tools/deflate-compare --release -o /tmp/deflate-compare
node tools/deflate-compare/compare.mjs /tmp/deflate-compare --reconnect |
  awk '/^reconnect-/ {raw += $4; zlib += $7; blood += $12; parked += $17} END {print raw, zlib, blood, parked}'
```

On Linux with Blood 0.0.22 and Node 24.22.2, the 5,632,584 input bytes compressed to 321,897 bytes
at `cb22c77`, 311,947 with the distant match check (also 311,947 parked) and 319,821 with zlib.
The 800 small updates stayed at 24,766 bytes in both Blood builds. These totals count compressed
message payloads. The full server benchmark above also measures framing and connection setup.

### At rest

`node bench/idle.ts --servers ts-bundle,blood` counts wakeups, CPU and memory without a client, with one, with 20 quiet
threads and after; `--detail` lists the busiest threads. `bench/wakeups.sh <binary>` says what each thread does, with
strace. `bench/react.ts` times how soon a client hears of a changed file or checkout, how late a scheduled task runs, and
a stop. `blood@/path/to/binary` names a build, so two compare in one run. A run of minutes needs `nohup` on the VM.

### How it measures

- Everything about the server comes from `/proc`: its own process and its descendants separately.
  Nothing uses a Node inspector, so a native binary is read the same way.
- Servers alternate per scenario and the order flips each round. Each value is the median of the
  rounds, with min and max.
- The fake Anthropic API runs in its own process; the report prints its event-loop delay, and every
  window records its CPU and the harness's.
- Throughput comes from separate load processes. `clientCpuPctAtMax` is the busiest one (100 is one
  core) and `gainFromMoreClientsPct` is what doubling them added. Both low means the server was the
  limit.

## Fuzzing

```sh
node fuzz/run.ts --seconds 300                 # RPC, git repositories, HTTP, WebSocket frames, terminals, database rows, files, forge programs, deep nesting
node fuzz/run.ts --again                       # only fuzz/regressions.json: inputs that once ended the server
node replays/run.ts --fuzz 4                   # the recorded provider transcripts with changed and broken frames
node fuzz/crash.ts --rounds 20                 # ends the server under load; nothing acknowledged may be missing, no agent may stay
```

Every case follows from its seed. A server that dies, stops answering or works on with nothing to do is reported once for each
place, with the input. Add the smallest form of a new one to `regressions.json`. RPC cases need `~/payloads.ndjson`
(`tools/contracts-gen/payloads.sh`); methods that update, install or stop the server are not called.
