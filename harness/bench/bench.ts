// Measures servers from outside, alternating them, and reports the spread across rounds.
//   node bench.ts --servers ts-src,ts-bundle[,blood] [--rounds 3] [--quick] [--only startup,rpc] [--out f.json]
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { parseArgs } from "node:util";

import { startFakeApi } from "../lib/fakeApi.ts";
import { CHECKOUT, target } from "../lib/server.ts";
import { median, round } from "../lib/stats.ts";
import { FULL, QUICK, SCENARIOS } from "./scenarios.ts";

const { values: args } = parseArgs({
  options: {
    servers: { type: "string", default: "ts-src,ts-bundle" },
    rounds: { type: "string", default: "3" },
    quick: { type: "boolean", default: false },
    only: { type: "string" },
    out: { type: "string" },
    // Thread counts of the working scenario, such as 20.
    working: { type: "string" },
  },
});
const settings = { ...(args.quick ? QUICK : FULL), ...(args.working && { working: args.working.split(",").map(Number) }) };
const names = args.servers.split(",");
const rounds = Number(args.rounds);
const only = args.only?.split(",") ?? Object.keys(SCENARIOS);
for (const name of only) if (!(name in SCENARIOS)) throw new Error(`no scenario ${name}`);

const command = (file: string, argv: string[]) => {
  try {
    return execFileSync(file, argv, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
const machine = {
  cpus: os.cpus().length,
  cpu: os.cpus()[0]?.model,
  memGB: round(os.totalmem() / 2 ** 30, 1),
  kernel: os.release(),
  node: process.version,
  claude: command("claude", ["--version"]),
  checkout: command("git", ["-C", CHECKOUT, "rev-parse", "--short", "HEAD"]),
  loadAtStart: os.loadavg()[0],
};

const results: Record<string, Record<string, number[]>> = Object.fromEntries(names.map((n) => [n, {}]));
const errors: string[] = [];
const summary = () =>
  Object.fromEntries(
    names.map((name) => [
      name,
      Object.fromEntries(
        Object.entries(results[name]!).map(([key, v]) => [
          key,
          { median: median(v), min: round(Math.min(...v)), max: round(Math.max(...v)), values: v },
        ]),
      ),
    ]),
  );
const save = () => {
  if (args.out)
    fs.writeFileSync(
      args.out,
      JSON.stringify(
        { date: new Date().toISOString(), machine, rounds, quick: args.quick, settings, errors, servers: summary() },
        null,
        1,
      ),
    );
};

const api = await startFakeApi();
const began = Date.now();
try {
  for (let round_ = 0; round_ < rounds; round_++) {
    for (const scenario of only) {
      // Back to back per scenario, the order flipping each round, so drift hits both alike.
      for (const name of round_ % 2 ? [...names].reverse() : names) {
        const started = Date.now();
        try {
          await SCENARIOS[scenario as keyof typeof SCENARIOS]({
            target: target(name),
            api,
            settings,
            put: (key, value) => (results[name]![key] ??= []).push(value),
          });
          console.error(`round ${round_ + 1} ${scenario} ${name} ${((Date.now() - started) / 1000).toFixed(0)}s`);
        } catch (error) {
          const message = `round ${round_ + 1} ${scenario} ${name}: ${(error as Error).message.slice(0, 1500)}`;
          errors.push(message);
          console.error(message);
        }
        save();
      }
    }
  }
  const fake = await api.stats();
  console.error(`fake API: own loop delay p99 ${fake.loopDelayP99Ms.toFixed(2)}ms, ${fake.cpuMs.toFixed(0)}ms CPU`);
} finally {
  api.stop();
}

const cell = (name: string, key: string) => {
  const v = results[name]![key];
  if (!v) return "-";
  const m = median(v);
  return v.length > 1 ? `${m} [${round(Math.min(...v))}..${round(Math.max(...v))}]` : `${m}`;
};
const keys = [...new Set(names.flatMap((n) => Object.keys(results[n]!)))];
const rows = [["metric", ...names, ...(names.length > 1 ? ["last/first"] : [])]];
for (const key of keys) {
  const a = results[names[0]!]![key];
  const b = results[names.at(-1)!]![key];
  const ratio = a && b && median(a) !== 0 ? `${round(median(b) / median(a))}x` : "-";
  rows.push([key, ...names.map((n) => cell(n, key)), ...(names.length > 1 ? [ratio] : [])]);
}
const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
for (const row of rows) console.log(row.map((c, i) => c.padEnd(widths[i]!)).join("  "));
console.log(`\n${JSON.stringify(machine)}`);
console.log(`total ${((Date.now() - began) / 1000).toFixed(0)}s, ${errors.length} failed scenario runs`);
save();
process.exit(errors.length ? 1 : 0);
