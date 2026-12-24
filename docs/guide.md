# b3 code in detail

The server and the `t3` command of [T3 Code](https://github.com/pingdotgg/t3code), rewritten in [Blood](https://blood-lang.org). It follows T3 Code at commit `e381aa7c078`: the same protocol to the clients, the same `statev2.sqlite`, settings and secrets, and the same agents: Claude Code, Codex, Cursor, OpenCode, Pi, Antigravity, Kiro and others.

## Build it

On x86-64 Linux, with Blood 0.0.22, clang and lld:

```sh
blood pkg fetch
blood build server.main -o t3
```

A clean build takes three to six minutes on 16 cores, and up to 12 GB of memory. The result is one program of 70 MB.

## The web app

It is T3 Code's own and not part of this repository. Build it from the commit that b3 code follows:

```sh
git clone https://github.com/pingdotgg/t3code && cd t3code
git checkout e381aa7c078
vp i && vp run --filter t3 build     # the app is in apps/server/dist/client
```

Give that folder to `--static-dir`, or put a copy next to the program and call it `client`.

## Run it

```sh
./t3 serve --base-dir ~/b3-data --port 4900 path/to/project
```

It prints a link that pairs a browser. `./t3 --help` lists the other commands.

- **Always pass `--base-dir`.** Without it the server uses `~/.t3`, the data of an installed T3 Code.
- **Agents** run through the command line tools on your machine, with your accounts. Only stand-ins for the AI services were used so far, so begin with something small.
- **Cursor and workflows** need Node.
- **Do not run `t3 update`.** It would install T3 Code's own server.

## What it doesn't do

[GAPS.md](GAPS.md) begins with what you would notice first. In short: Linux only, nothing to install, never used with a real account of any AI service, GitHub or T3 Connect.

A mistake that Blood catches, such as an index out of range, ends the whole program and not only the request. `tools/traps/check.mjs` lists every place where that could happen and fails when a new one has no reason written down. What was acknowledged before is on disk.

## Tests

`blood test pkg/<name>` runs the tests of one package; there are 2,408 in 96 packages. `node tools/weave/gen.mjs --check` and `node tools/traps/check.mjs` check the generated wiring and the places that can stop the server.

`harness/` runs both servers side by side and compares their answers; its [README](../harness/README.md) says how. `tools/check-all.sh` does everything, on a [Boat](https://boat.dev) machine.

The last full comparison: 362 calls, 273 with the same answer, 89 with the same error, none that differ. In a run before it, two differed: one passed when repeated, and in the other T3 Code itself sometimes fails to stop a local server.

One test, `provider_opencode`'s "Go limits use the instance's own data folder", fails when many packages are tested in one call and passes alone. Why is not known.

## How fast it is

[All numbers](numbers.md), and how they were measured.
