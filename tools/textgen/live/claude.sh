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
const done = spawnSync(process.env.TEXTGEN_CLAUDE, args, { input: stdin, stdio: ["pipe", "inherit", "inherit"] });
process.exit(done.status ?? 1);
