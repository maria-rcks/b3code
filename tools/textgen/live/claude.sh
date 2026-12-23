#!/usr/bin/env node
// Stands where `claude` does: records what it was started with, then runs the real one.
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const dir = process.env.TEXTGEN_DIR;
const stdin = fs.readFileSync(0);
const args = process.argv.slice(2);
const at = args.indexOf("--settings");
const file = at >= 0 && !args[at + 1].startsWith("{") ? fs.readFileSync(args[at + 1], "utf8") : null;
fs.appendFileSync(
  `${dir}/argv.jsonl`,
  JSON.stringify({ case: fs.readFileSync(`${dir}/case`, "utf8"), args, settingsFile: file, stdin: stdin.toString(), cwd: process.cwd() }) + "\n",
);
const c = JSON.parse(fs.readFileSync(`${dir}/cases.json`, "utf8")).find((x) => x.name === fs.readFileSync(`${dir}/case`, "utf8"));
// Older CLIs and text-only endpoints, which the runner retries around.
if (c.oldCli && args.includes("--no-session-persistence")) {
  process.stderr.write("error: unknown option '--no-session-persistence'\n");
  process.exit(1);
}
if (c.textOnly && args.includes("stream-json")) {
  process.stdout.write(JSON.stringify({ type: "result", is_error: true, result: "API Error: 400 image input is not supported by this model" }) + "\n");
  process.exit(1);
}
const done = spawnSync(process.env.TEXTGEN_CLAUDE, args, { input: stdin, stdio: ["pipe", "inherit", "inherit"] });
process.exit(done.status ?? 1);
