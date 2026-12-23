#!/usr/bin/env node
// Stands in for a host CLI (and git): reports the call to the fake and plays its answer.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

const program = path.basename(process.argv[1]);
const argv = process.argv.slice(2);
// The TypeScript server leaves an unused stdin open; these two read it only when told to.
const unread = (program === "fj" || program === "gt") && !argv.includes("-");
const stdin = unread || process.stdin.isTTY ? "" : await new Promise((resolve) => {
  const chunks = [];
  const done = () => resolve(Buffer.concat(chunks).toString("utf8"));
  process.stdin.on("data", (c) => chunks.push(c)).on("end", done).on("error", done);
  // The TypeScript server leaves an unused stdin open. glab says in its arguments when it reads it, and
  // origin and src never do.
  const reads = program === "glab" ? argv.some((a) => a === "-" || a.endsWith("@-")) : program !== "origin" && program !== "src";
  setTimeout(done, reads ? 2000 : 100).unref();
});
const env = {};
for (const [name, value] of Object.entries(process.env))
  if (/^(CAFE_|GITLAB|GLAB|AZURE_(?!CONFIG)|AZ_|FORGEJO|FJ_|TEA_|ORIGIN_|CURSOR_|SRC_|GIT_TERMINAL|NO_PROMPT|NO_COLOR|PAGER)/.test(name)) env[name] = value;
// Temporary file names differ run to run; their contents are what was sent.
const files = [];
for (const arg of argv) {
  const file = arg.replace(/^[^/]*?@|^--[\w-]+=/, "");
  if (file.startsWith("/") && fs.existsSync(file) && fs.statSync(file).isFile()) files.push({ file, content: fs.readFileSync(file, "utf8") });
}
const call = JSON.stringify({ program, argv, cwd: process.cwd(), env, stdin, files });
const req = http.request({ host: "127.0.0.1", port: process.env.FAKE_PORT, method: "POST", path: "/__cli", agent: false }, (res) => {
  const chunks = [];
  res.on("data", (c) => chunks.push(c)).on("end", () => {
    const out = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    process.stderr.write(out.stderr);
    process.stdout.write(out.base64 ? Buffer.from(out.base64, "base64") : out.stdout, () => process.exit(out.code));
  });
});
req.end(call);
