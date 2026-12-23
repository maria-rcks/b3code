#!/usr/bin/env node
// Stands where `codex` does: records its arguments, input and schema, and writes the case's reply.
const fs = require("node:fs");
const dir = process.env.TEXTGEN_DIR;
const args = process.argv.slice(2);
const name = fs.readFileSync(`${dir}/case`, "utf8");
const c = JSON.parse(fs.readFileSync(`${dir}/cases.json`, "utf8")).find((x) => x.name === name);
const list = args.includes("mcp") && args.includes("list");
const stdin = list ? "" : fs.readFileSync(0).toString();
const at = (flag) => args[args.indexOf(flag) + 1];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("CODEX_")));
fs.appendFileSync(
  `${dir}/argv.jsonl`,
  JSON.stringify({ case: name, args, stdin, env, cwd: process.cwd(), schema: list ? null : fs.readFileSync(at("--output-schema"), "utf8") }) + "\n",
);
if (list && c.listFails) process.exit(2);
else if (list) process.stdout.write(JSON.stringify(c.servers ?? []));
else if (typeof c.reply === "string") {
  process.stderr.write(c.reply);
  process.exit(1);
} else fs.writeFileSync(at("--output-last-message"), JSON.stringify(c.reply));
