# harness

Tooling that treats a T3 Code server as a black box started by a command. Servers:

| name | command |
| --- | --- |
| `ts-src` | `node src/bin.ts` in the checkout's `apps/server` |
| `ts-bundle` | `node dist/bin.mjs` (build first: `vp run --filter t3 build` in the checkout) |
| `blood` | `$T3_BLOOD`, default `t3-blood` on PATH |

Each is run as `<command> serve --base-dir <dir> --port <n> --host 127.0.0.1 <project>` and is ready
when it prints `Token: <pairing credential>` and answers `/.well-known/t3/environment`.

## Benchmark

```sh
harness/run.sh <vm> 'node bench/bench.ts --servers ts-bundle,blood --rounds 3 --out ~/bench.json'
```

`--quick` shortens every window, `--only startup,quiet,turns,working,reconnect,rpc,fanout` picks
scenarios. A full run takes about 6 minutes per server per round; keep the VM otherwise idle.
Results in `harness/baseline/` are the TypeScript server's numbers.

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
