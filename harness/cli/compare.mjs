// Runs the same command lines through the TypeScript CLI and t3-blood and compares exit status,
// standard output and standard error.
//
//   node harness/cli/compare.mjs [--only <text>] [--verbose] [--jobs 12] [group...]
//
// Environment: T3_TS (a T3 Code checkout, default ~/t3code), T3_BLOOD (default t3-blood; `clionly`'s
// binary is enough), T3_BLOOD_SERVER (the binary that serves, default T3_BLOOD), CLI_TMP (default a new folder under the system's). Groups: help, completions, usage, config,
// offline, pair, live. Each side runs with its own copy of the same folders at the same paths, so
// nothing about paths needs hiding; times, ids, fiber numbers and JavaScript stacks do.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const take = (name, fallback) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const only = take("--only");
const jobs = Number(take("--jobs", "12"));
const verbose = args.includes("--verbose") && args.splice(args.indexOf("--verbose"), 1).length > 0;
const checkout = process.env.T3_TS ?? path.join(os.homedir(), "t3code");
const blood = process.env.T3_BLOOD ?? "t3-blood";
const bloodServer = process.env.T3_BLOOD_SERVER ?? blood;
const root = process.env.CLI_TMP ?? fs.mkdtempSync(path.join(os.tmpdir(), "t3cli-"));

/** `t3` on PATH is the program itself, as an install leaves it. */
const launchers = { ts: path.join(root, "bin-ts"), blood: path.join(root, "bin-blood") };
for (const dir of Object.values(launchers)) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(launchers.ts, "t3"), `#!/bin/sh\nexec ${process.execPath} ${checkout}/apps/server/src/bin.ts "$@"\n`, { mode: 0o755 });
fs.rmSync(path.join(launchers.blood, "t3"), { force: true });
fs.symlinkSync(fs.realpathSync(blood), path.join(launchers.blood, "t3"));

export function run(side, argv, options = {}) {
  const home = options.home ?? path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = {
    PATH: `${launchers[side]}:${process.env.PATH}`,
    HOME: home,
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TZ: "UTC",
    T3CODE_TELEMETRY_ENABLED: "false",
    OTEL_SDK_DISABLED: "true",
    ...options.env,
  };
  const child = spawn(path.join(launchers[side], "t3"), argv, { cwd: options.cwd ?? home, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {});
  child.stdin.end(options.stdin ?? "");
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeout ?? 60_000);
  return new Promise((resolve) =>
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? signal, stdout, stderr });
    }),
  );
}

/** Starts a server and waits for the pairing code it prints. */
export async function serve(side, argv, options = {}) {
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = { PATH: `${launchers[side]}:${process.env.PATH}`, HOME: home, SHELL: "/bin/bash", LANG: "C.UTF-8", TZ: "UTC", T3CODE_TELEMETRY_ENABLED: "false", OTEL_SDK_DISABLED: "true", T3CODE_DEV_SEED: "0", ...options.env };
  const child = side === "ts" ? spawn("node", [`${checkout}/apps/server/src/bin.ts`, ...argv], { cwd: home, env }) : spawn(bloodServer, argv, { cwd: home, env });
  let output = "";
  child.stdout.on("data", (c) => (output += c));
  child.stderr.on("data", (c) => (output += c));
  const closed = new Promise((resolve) => child.on("close", resolve));
  const deadline = Date.now() + 30_000;
  while (!/^Token: /m.test(output)) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`${side} server did not start:\n${output}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    pid: child.pid,
    output: () => output,
    stop: async () => {
      child.kill("SIGTERM");
      const late = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await closed;
      clearTimeout(late);
    },
  };
}

/** Removes what no two runs share. */
export function normalize(text) {
  return text
    .replace(/\/side-[ab]\//g, "/side/")
    .replace(/\bpid \d+\b/g, "pid <pid>")
    .replace(/(:|%3A)49\d\d\b/g, "$1<port>")
    .replace(/^\[\d\d:\d\d:\d\d\.\d{3}\] ([A-Z]+) \(#\d+\)/gm, "[time] $1")
    .replace(/^ +at .*\n/gm, (line) => (/^ {2}at \["/.test(line) ? line : ""))
    .replace(/ \{\n {2}\[cause\]:[\s\S]*?\n\}(?=\n|$)/g, "")
    .replace(/\n {2}\[cause\]:[\s\S]*?\n\}(?=\n|$)/g, "")
    .replace(/\n {2}cause: [\s\S]*?\n\}(?=\n|$)/g, "\n  cause: <cause>\n}")
    .replace(/(\b|%3A)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "$1<uuid>")
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<date>")
    .replace(/\b\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z/g, "<session>")
    .replace(/(\b|%3D)[23456789A-HJ-NP-Z]{12}\b/g, "$1<token>")
    .replace(/\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?/g, "<bearer>")
    .replace(/^ +[█▀▄ ]+$/gm, (line) => (/[█▀▄]/.test(line) ? "<qr>" : line));
}

const { groups } = await import(path.join(here, "cases.mjs"));
const wanted = args.length > 0 ? args : Object.keys(groups);
const context = { root, run, serve, checkout };
let passed = 0;
const failures = [];
const report = (name, ts, bl) => {
  const a = { code: ts.code, stdout: normalize(ts.stdout), stderr: normalize(ts.stderr) };
  const b = { code: bl.code, stdout: normalize(bl.stdout), stderr: normalize(bl.stderr) };
  const differs = ["code", "stdout", "stderr"].filter((k) => a[k] !== b[k]);
  if (differs.length === 0) {
    passed += 1;
    if (verbose) console.log(`same    ${name}\n          exit ${a.code}  ${JSON.stringify((a.stdout + a.stderr).slice(0, 160))}`);
    return;
  }
  failures.push(name);
  console.log(`DIFFER  ${name}  (${differs.join(", ")})`);
  for (const k of differs) {
    if (k === "code") {
      console.log(`  code: typescript ${a.code}, blood ${b.code}`);
      continue;
    }
    const x = a[k].split("\n");
    const y = b[k].split("\n");
    const at = x.findIndex((line, i) => line !== y[i]);
    const i = at < 0 ? x.length : at;
    console.log(`  ${k} line ${i + 1}:\n    typescript ${JSON.stringify(x[i])}\n    blood      ${JSON.stringify(y[i])}`);
  }
};
for (const group of wanted) {
  if (!groups[group]) throw new Error(`no group ${group}`);
  const started = Date.now();
  const cases = (await groups[group](context)).filter((c) => !only || c.name.includes(only));
  const queue = [...cases];
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const [ts, bl] = c.both ? await c.both() : await Promise.all(["ts", "blood"].map((side) => run(side, c.argv, c)));
      report(`${group}: ${c.name}`, ts, bl);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  if (verbose) console.log(`${group}: ${Math.round((Date.now() - started) / 1000)} s`);
}
console.log(`${passed} same, ${failures.length} differ`);
process.exitCode = failures.length > 0 ? 1 : 0;
