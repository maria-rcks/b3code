<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logo/wordmark-dark.svg">
  <img src="logo/wordmark-light.svg" alt="b3-code" height="56">
</picture>

The server of [T3 Code](https://github.com/pingdotgg/t3code), rewritten in [Blood](https://blood-lang.org), for Linux. T3 Code's web app runs on it unchanged, and it reads the same database and settings and starts the same agents.

Early work: do not rely on it. It has not been used with a real AI account yet, and one unexpected fault stops the whole server. Unofficial: not made or endorsed by T3 Tools.

## How much faster

<!-- numbers -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/numbers-dark.svg">
  <img src="docs/numbers-light.svg" alt="Start the server: b3-code 250 ms, T3 Code 1.7 s. First word in a new thread: b3-code 166 ms, T3 Code 453 ms. Pass on the model&#x27;s words: b3-code 7.4 ms, T3 Code 112 ms. Open a thread: b3-code 2.8 ms, T3 Code 13 ms. One turn, with 20 agents: b3-code 1.8 s, T3 Code 2.8 s. Processor time of that turn: b3-code 57 ms, T3 Code 185 ms. Memory with 20 agents: b3-code 250 MB, T3 Code 1030 MB. OS threads with 20 agents: T3 Code 17 , b3-code 107 ." width="760">
</picture>

Ahead of T3 Code in 38 of 42 tests, tied in 0, behind in 4. <!-- /numbers -->Only the server is measured: the model behind the agents is a stand-in that answers at once. b3-code is behind in threads of the operating system and in what it sends to a client that comes back. [All numbers](docs/numbers.md)

## How close to T3 Code

Asked the same things, both servers gave the same answer to all 362 calls. In 89 of them that answer was an error, so there a success is still unproven. [What is missing](docs/GAPS.md)

## Build

```sh
blood pkg fetch && blood build server.main -o t3     # Blood 0.0.19, clang and lld; takes 12 GB of memory
./t3 serve --base-dir ~/b3-code-data --static-dir path/to/web/app path/to/project
```

Always give it a `--base-dir` of its own: without one it opens the data of your T3 Code. The guide says [where the web app comes from](docs/guide.md#the-web-app).

[In detail](docs/guide.md) · [How it works](docs/ARCHITECTURE.md) · [What is missing](docs/GAPS.md)

## License

[MIT](LICENSE). It is a port of T3 Code, which is MIT too: [THIRD-PARTY.md](THIRD-PARTY.md) names everybody else's work.
