# The numbers

Ahead of T3 Code in 38 of 42 tests, behind in 4.

Only the server is measured. The agent is the real `claude` command (2.1.356), and the model behind it is a stand-in that answers at once, so with a real model a turn takes as long as the model does, plus this.

- **T3 Code** is the TypeScript server at commit `e381aa7c07`, built for release, on Node 24.22.1. **b3 code** is this repository at `4666338`, built with Blood 0.0.19.
- **The machines:** 4 virtual ones with 16 cores of an AMD EPYC and 31 GB, Linux 7.0.0, 2026-12-24. A test that ran on more than one is shown from the machine where T3 Code did best against b3 code.
- **How:** both servers in turn on the same machine, 3 rounds, medians. Tied means that the ranges of the rounds overlap. No run failed.
- **Memory** is the server's own. The agents' processes come on top and are the same for both, about 35 MB for each quiet one.

| Start | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| first start on an empty folder, until the first answer | **250 ms** | 1,650 ms | 6.6x better | 2 |
| later starts | **52.2 ms** | 1,110 ms | 21x better | 2 |

| A thread | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| a new thread, until the reply's first word | **166 ms** | 453 ms | 2.7x better | 1 |
| the model's words on their way to the client | **7.44 ms** | 112 ms | 15.0x better | 1 |
| one turn, middle | **242 ms** | 321 ms | 1.3x better | 1 |
| one turn, slowest tenth | **260 ms** | 346 ms | 1.3x better | 1 |
| a message, until the agent's request to the model | **25.9 ms** | 87.8 ms | 3.4x better | 1 |
| the same in a long thread | **27.2 ms** | 98.5 ms | 3.6x better | 1 |
| the last word, until the turn is over | **6.37 ms** | 31.1 ms | 4.9x better | 1 |
| processor time of one turn | **48.7 ms** | 212 ms | 4.4x better | 1 |

| Calls | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| smallest call, middle | **0.08 ms** | 0.13 ms | 1.6x better | 1 |
| smallest call, slowest hundredth | **0.22 ms** | 0.39 ms | 1.8x better | 1 |
| smallest calls a second | **44,720** | 16,004 | 2.8x better | 1 |
| open a thread, middle | **2.82 ms** | 12.7 ms | 4.5x better | 1 |
| open a thread, slowest hundredth | **5.38 ms** | 19.3 ms | 3.6x better | 1 |
| threads opened a second | **5,478** | 192 | 29x better | 1 |

| Clients that watch | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| delay of the words, 1 client | **8.01 ms** | 111 ms | 13.9x better | 1 |
| delay of the words, 10 clients | **8.61 ms** | 114 ms | 13.2x better | 1 |
| delay of the words, 50 clients | **9.74 ms** | 125 ms | 12.9x better | 1 |
| processor time, 1 client | **190 ms** | 810 ms | 4.3x better | 1 |
| processor time, 10 clients | **150 ms** | 990 ms | 6.6x better | 1 |
| processor time, 50 clients | **210 ms** | 1,100 ms | 5.2x better | 1 |
| 3 clients come back at once | **63.2 ms** | 358 ms | 5.7x better | 1 |
| processor time for that | **60.0 ms** | 590 ms | 9.8x better | 1 |
| sent to each client for that | 14.0 KB | **12.8 KB** | 1.1x worse | 1 |

| Many agents | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| turns a minute, 5 agents | **168** | 158 | 1.1x better | 3 |
| turns a minute, 10 agents | **328** | 289 | 1.1x better | 3 |
| turns a minute, 20 agents | **645** | 436 | 1.5x better | 3 |
| one turn, 5 agents | **1,829 ms** | 1,926 ms | 1.1x better | 3 |
| one turn, 10 agents | **1,819 ms** | 2,015 ms | 1.1x better | 3 |
| one turn, 20 agents | **1,816 ms** | 2,845 ms | 1.6x better | 3 |
| processor time of a turn, 5 agents | **64.3 ms** | 232 ms | 3.6x better | 3 |
| processor time of a turn, 10 agents | **52.4 ms** | 183 ms | 3.5x better | 3 |
| processor time of a turn, 20 agents | **57.3 ms** | 185 ms | 3.2x better | 3 |

| What it holds | b3 code | T3 Code | | machines |
|---|--:|--:|---|--:|
| memory, nothing open | **90.6 MB** | 505 MB | 5.6x better | 1 |
| memory, 20 quiet threads | **139 MB** | 656 MB | 4.7x better | 1 |
| memory, 5 agents | **192 MB** | 758 MB | 3.9x better | 3 |
| memory, 10 agents | **216 MB** | 931 MB | 4.3x better | 3 |
| memory, 20 agents | **250 MB** | 1,030 MB | 4.1x better | 3 |
| OS threads, nothing open | 64.0 | **17.0** | 3.8x worse | 1 |
| OS threads, 20 quiet threads | 101 | **17.0** | 5.9x worse | 1 |
| OS threads, 20 agents | 107 | **17.0** | 6.3x worse | 3 |

## For hours

20 agents ran 5,000 turns in 204 threads. None failed. The server held 298 MB after 500 turns, 348 MB after 2,500 and 357 MB after 5,000. T3 Code was not put through this.

## Repeat it

`harness/README.md` says what a machine needs. On each:

```sh
node bench/bench.ts --servers ts-bundle,blood --rounds 3 --out result.json     # in harness/, T3_BLOOD=/path/to/t3
```

Then put the results in one list and run `python3 harness/bench/readme.py docs/results/2026-12-24.json`.
