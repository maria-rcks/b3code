# A file watch keeps the pool's monitor awake (Blood 0.0.19)

`std.sys.pal_watch_linux_wait` calls `epoll_wait` without `std.rt.enter_blocking`, so a pool thread waiting for
file changes counts as running. While any thread does, the pool's monitor (`std/rt/sync.blood`,
`pool_rescue_loop`) stays armed and samples `/proc` and the cgroup files about 4.4 times a second, some 230 system
calls. `pkg/watch` waits this way; so does any `poll` through `std.os.Libc`. `Poll`, channels, locks and
`std.tasks.sleep` give their token back, and then the monitor sleeps until work comes.

There is no switch for the monitor, and `std.rt` is closed to packages. What we do instead:

- One inotify queue for the server, waited for with `std.sys.Poll` (`core.run_files`).
- `pkg/workspace` still uses `pkg/watch`, only while a folder is indexed (15 minutes after its last search).

Smallest fix in Blood: bracket the call in `std/sys/pal/watch/linux.blood` when `timeout_ms != 0`:

```blood
let tok = std.rt.enter_blocking(.Syscall)
defer std.rt.exit_blocking(tok)
```

Repro: a `scope` that forks one task looping over `Watch.next_batch(mut batch, 60_000)` and sleeps; `strace -c -f`
shows the monitor's reads. With `std.tasks.sleep` in the task there are none.

# `Poll.wait` in a task scope wakes every second

An armed wait looks for a cancelled scope every second (`CANCEL_POLL_BACKSTOP_NS`, `std/sys/poll/backend.blood`),
though the cancel also rings the queue. A `defer` runs with cancels masked, so a wait inside one is not cut up:
`core.wait_woken`. A longer backstop in Blood would make that unnecessary.
