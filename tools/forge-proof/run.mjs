// node run.mjs <host> <cases.json> <t3code checkout> [blood binary] [--only substring]
// Runs every case through the TypeScript package and the Blood package against the same fake and
// compares the requests each sent and the value each returned.
// "setup" and "after" are shell scripts run in the case's folder with real git, before and after the
// operation; what "after" prints is compared too. TypeScript checkouts need `serverGit` of ts/git.ts.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import * as util from "node:util";
import { startFake } from "./fake.mjs";

export const PACKAGES = {
  github: "source-control-github",
  gitlab: "source-control-gitlab", azure: "source-control-azure-devops", bitbucket: "source-control-bitbucket",
  forgejo: "source-control-forgejo", gitcafe: "source-control-gitcafe", cursor: "source-control-cursor-origin",
  tanstack: "source-control-tanstack-source", linear: "issue-tracker-linear", jira: "issue-tracker-jira",
};
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : "";
const [host, casesFile, checkout, binary] = process.argv.slice(2).filter((a, i, all) => a !== "--only" && all[i - 1] !== "--only");
const here = path.dirname(new URL(import.meta.url).pathname);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-proof-"));
const fake = await startFake(dir);
const cases = JSON.parse(fs.readFileSync(casesFile, "utf8")).filter((c) => c.name.includes(only));

// "bins": the only fake CLIs on PATH, for a case about one that is not installed.
const onlyBins = (names) => {
  const bin = path.join(dir, `bins-${names.join("-")}`);
  fs.mkdirSync(bin, { recursive: true });
  for (const name of names) if (!fs.existsSync(path.join(bin, name))) fs.symlinkSync(path.join(here, "shim.mjs"), path.join(bin, name));
  return bin;
};

const env = (extra, git, names) => {
  const bins = [names ? onlyBins(names) : path.join(here, "bin")];
  if (git) {
    const gitBin = path.join(dir, "gitbin");
    fs.mkdirSync(gitBin, { recursive: true });
    if (!fs.existsSync(path.join(gitBin, "git"))) fs.symlinkSync(path.join(here, "shim.mjs"), path.join(gitBin, "git"));
    bins.push(gitBin);
  }
  const proxy = `http://127.0.0.1:${fake.port}`;
  return {
    PATH: [...bins, path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: path.join(dir, "home"), FAKE_PORT: String(fake.port),
    HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NODE_EXTRA_CA_CERTS: fake.ca, NODE_USE_ENV_PROXY: "1",
    ...extra,
  };
};

// The TypeScript driver reads one case per line and answers one line; the Blood one runs once per case.
const tsDriver = (extra, git, bins) => {
  const script = path.join(checkout, "packages", PACKAGES[host], "forge-proof.ts");
  const child = cp.spawn(process.execPath, [script], { env: env(extra, git, bins), cwd: path.dirname(script), stdio: ["pipe", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async run(input) {
      // readline also ends a line at these two.
      child.stdin.write(`${JSON.stringify(input).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}\n`);
      for (;;) {
        const line = await lines.next();
        if (line.done) throw new Error("the TypeScript driver exited");
        if (line.value.startsWith("RESULT ")) return JSON.parse(line.value.slice(7));
      }
    },
    close: () => child.kill("SIGKILL"),
  };
};

const bloodRun = (input, extra, git, bins) =>
  new Promise((resolve) => {
    const child = cp.execFile(binary, [], { env: env(extra, git, bins), timeout: 30_000, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      const line = stdout.split("\n").find((l) => l.startsWith("RESULT "));
      resolve(line ? JSON.parse(line.slice(7)) : { crashed: `${error?.message ?? ""}${stderr}`.slice(-2000) });
    });
    child.stdin.end(JSON.stringify(input));
  });

// Absent, null and Option.None are one thing; key order is not part of the value.
const canon = (value) => {
  if (Array.isArray(value)) return value.map(canon);
  if (value === null || typeof value !== "object") return value;
  // A contract `Option` as it goes on the wire.
  if (value._tag === "Some" && "value" in value) return canon(value.value);
  if (value._tag === "None") return null;
  const kept = Object.keys(value).sort().map((k) => [k, canon(value[k])]);
  return Object.fromEntries(kept.filter(([, v]) => v !== null && v !== undefined));
};
const shell = (script, cwd, extra) =>
  cp.execFileSync("/bin/sh", ["-ec", script], { cwd, env: env(extra, false), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
// `retryAt` counts from when the answer arrived, which differs between the sides: compared as seconds
// from the start of the case, to the nearest ten. One more than a day ahead is a time the reply named.
const relative = (value, from) => {
  if (Array.isArray(value)) return value.map((v) => relative(v, from));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "retryAt" && typeof v === "number" && v - from < 86_400_000 ? `+${Math.round((v - from) / 10_000) * 10}s` : relative(v, from)]));
};
const scrub = (value, from) => JSON.parse(JSON.stringify(value).replaceAll(from, "<cwd>").replace(/\/tmp\/[\w./-]+/g, "<tmp>").replace(UUID, "<uuid>"));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
// "unordered": the TypeScript sends some of the case's requests at once, so only their set is compared.
const ordered = (side, c) => (c.unordered ? { ...side, requests: side.requests.map((r) => JSON.stringify(r)).sort() } : side);
// "results": a failure interrupts whatever TypeScript still had in flight, so only the results are compared.
// "ignore": requests containing this text are left out of the comparison; the case says why in "note".
const heard = (log, c) => (c.ignore ? log.filter((r) => !JSON.stringify(r).includes(c.ignore)) : log);
const compared = (side, c) => (c.results ? { result: side.result } : side);

const drivers = new Map();
let failed = 0;
let n = 0;
for (const c of cases) {
  const extra = c.env ?? {};
  const key = JSON.stringify([extra, !!c.git, c.bins ?? null]);
  const sides = {};
  for (const side of binary ? ["ts", "blood"] : ["ts"]) {
    const base = path.join(dir, `case-${n++}`);
    const cwd = path.join(base, "repo");
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(base, "t3"), { recursive: true });
    for (const [file, content] of Object.entries(c.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), content);
    }
    const input = JSON.parse(JSON.stringify({ name: c.name, op: c.op, args: c.args ?? {}, settings: c.settings ?? {} }).replaceAll("$CWD", cwd));
    input.cwd = cwd;
    input.base = path.join(base, "t3");
    if (c.setup) shell(c.setup, cwd, extra);
    fake.load(c.replies ?? []);
    const startedAt = Date.now();
    let result;
    if (side === "ts") {
      if (!drivers.has(key)) drivers.set(key, tsDriver(extra, c.git, c.bins));
      result = await drivers.get(key).run(input);
    } else result = await bloodRun(input, extra, c.git, c.bins);
    sides[side] = compared(ordered(canon(scrub({ result: relative(result, startedAt), requests: heard(fake.log(), c), ...(c.after ? { after: shell(c.after, cwd, extra) } : {}) }, cwd)), c), c);
  }
  if (!binary) {
    console.log(`${c.name}: ${JSON.stringify(sides.ts, null, 1)}`);
  } else if (!util.isDeepStrictEqual(sides.ts, sides.blood)) {
    failed++;
    console.log(`FAIL ${c.name}\n  ts:    ${JSON.stringify(sides.ts)}\n  blood: ${JSON.stringify(sides.blood)}`);
  }
}
for (const d of drivers.values()) d.close();
fake.close();
fs.rmSync(dir, { recursive: true, force: true });
if (binary) console.log(`${host}: ${cases.length - failed}/${cases.length} cases match, ${new Set(cases.map((c) => c.op)).size} operations`);
process.exit(failed ? 1 : 0);
