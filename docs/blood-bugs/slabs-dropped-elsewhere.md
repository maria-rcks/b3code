# Strings one thread makes and another drops cost memory for good (Blood 0.0.19)

A thread that needs a new block looks at only eight of its full 16 KiB slabs for blocks other threads have given
back, then takes a fresh slab. When one thread makes a burst of small strings and another drops them, most of the
slabs it filled are never looked at again: each burst of more than about 2,000 strings keeps an eighth of its size.
Only a pool thread that goes idle gives slabs back, and the server's loops and workers do not go idle.

Repro (it fails, and `resident_mb` grows by some 50 MB per hundred rounds; one thread making and dropping stays flat):

```blood
priv fn batch(n: u64) -> Vec<str> { let out: Vec<str> = []; for i in 0..n { out.push("a string of forty bytes or so, number $i") }; out }
priv fn drain(ch: std.sync.Channel<Vec<str>>, back: std.sync.Channel<u64>) {
    loop {
        let .Ok(v) = (try ch.recv()) else { return }
        let n = gone(move v)
        let _ = back.send(n)
    }
}
// fork drain, then 400 times: ch.send(batch(10_000)), back.recv(), and compare /proc/self/statm at 100 and 400.
```

What it costs the server: 454 MB at 2,500 turns and 491 MB at 5,000 with 20 threads at work. At 4,900 turns
`slabs.py` counted 2,735 slabs (43 MB) in the live server, a third of them full or given up with ten live blocks or
fewer, so these slabs are part of the growth and not shown to be all of it. `malloc_trim`
(`agentproc.release_heaps`) does not reach them; they are Blood's own.

No cheap way around it in our code. The strings that cross threads here are the events an adapter's thread makes
and the store's thread drops, and the JSON the bus hands to the sockets' reactor; making both on one thread would
put parsing, storing and sending in one lane. What helps is not to make the burst: publish encoded text once and
share it (`core.Bus` does), and keep a list of thousands of small strings on the thread that built it.

Smallest fix in Blood: keep full slabs that got a block back on a list of their own when the remote free happens, so
the owner finds them without a search; or search on until one is found when the last search found none.
