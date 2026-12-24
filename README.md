<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logo/wordmark-dark.svg">
  <img src="logo/wordmark-light.svg" alt="b3 code" height="56">
</picture>

The server of [T3 Code](https://github.com/pingdotgg/t3code), rewritten in [Blood](https://blood-lang.org), for Linux. T3 Code's web app runs on it unchanged, and it reads the same database and settings and starts the same agents.

Early work: do not rely on it. It has not been used with a real AI account yet, and one unexpected fault stops the whole server. A known fault, whose fix is not published yet, can in rare cases overwrite 8 bytes in a file the server has open, its database included, so keep a backup of anything you give it. Unofficial: not made or endorsed by T3 Tools.

## How much faster

<!-- numbers -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/numbers-dark.svg">
  <img src="docs/numbers-light.svg" alt="Start the server: b3 code 250 ms, T3 Code 1.7 s. First word in a new thread: b3 code 166 ms, T3 Code 453 ms. Pass on the model&#x27;s words: b3 code 7.4 ms, T3 Code 112 ms. Open a thread: b3 code 2.8 ms, T3 Code 13 ms. One turn, with 20 agents: b3 code 1.8 s, T3 Code 2.8 s. Processor time of that turn: b3 code 57 ms, T3 Code 185 ms. Memory with 20 agents: b3 code 250 MB, T3 Code 1030 MB. OS threads with 20 agents: T3 Code 17 , b3 code 107 ." width="760">
</picture>

Ahead of T3 Code in 38 of 42 tests, behind in 4. <!-- /numbers -->Only the server is measured: the model behind the agents is a stand-in that answers at once. b3 code is behind in threads of the operating system and in what it sends to a client that comes back. [All numbers](docs/numbers.md)

## The app

A native window for Linux, in Blood too, instead of a browser or Electron. It looks like T3 Code and does what its chat does; settings, whole diffs and the terminal still open in the web app.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/window-dark.png">
  <img src="docs/window-light.png" alt="The window: projects and threads on the left, a thread with tool calls and Markdown, and the message field" width="760">
</picture>

<!-- app -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/app-dark.svg">
  <img src="docs/app-light.svg" alt="Open the app: b3 code 370 ms, T3 Code 4.6 s. Open it on a very long thread: b3 code 785 ms, T3 Code 5.5 s. Memory: b3 code 144 MB, T3 Code 772 MB. Memory, all of a long thread: b3 code 195 MB, T3 Code 1124 MB. One frame of scrolling: b3 code 15 ms, T3 Code 21 ms. The slowest frames: b3 code 18 ms, T3 Code 52 ms." width="760">
</picture>

Ahead in 7 of 7 tests. <!-- /app -->Measured against T3 Code's web app in Chrome, which still has more pages than this window. [All numbers, and how to build it](docs/app.md)

## How close to T3 Code

Asked the same things, both servers gave the same answer to all 362 calls. In 89 of them that answer was an error, so there a success is still unproven. [What is missing](docs/GAPS.md)

## Build

```sh
blood pkg fetch && blood build server.main -o t3     # Blood 0.0.22, clang and lld; takes 12 GB of memory
./t3 serve --base-dir ~/b3-data --static-dir path/to/web/app path/to/project
```

Always give it a `--base-dir` of its own: without one it opens the data of your T3 Code. The guide says [where the web app comes from](docs/guide.md#the-web-app).

[In detail](docs/guide.md) · [The app](docs/app.md) · [How it works](docs/ARCHITECTURE.md) · [What is missing](docs/GAPS.md)

## License

[MIT](LICENSE). It is a port of T3 Code, which is MIT too: [THIRD-PARTY.md](THIRD-PARTY.md) names everybody else's work.
