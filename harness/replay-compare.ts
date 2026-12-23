// Every Replay (dev) scenario on both servers, followed through `subscribeThread`, then the turn items
// and entities they projected compared value by value.
//   harness/run.sh <vm> 'T3_BLOOD=<binary> node replay-compare.ts'
// REUSE_TS=1 keeps an earlier TypeScript recording of the same scenarios.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";

const record = (name: string) => {
  const out = `/tmp/replay-${name}.json`;
  if (name === "ts-src" && process.env.REUSE_TS && fs.existsSync(out)) return JSON.parse(fs.readFileSync(out, "utf8"));
  execFileSync(process.execPath, ["replay-golden.ts", name, out], { stdio: ["ignore", "inherit", "inherit"] });
  return JSON.parse(fs.readFileSync(out, "utf8"));
};

/** Ids, times and the run's own folder differ between any two runs; each is named by first appearance. */
const normalize = (value: unknown) => {
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(value)
      .replace(/\/tmp\/t3h-[A-Za-z0-9]+/g, "<root>")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
        if (!ids.has(id)) ids.set(id, `<id${ids.size}>`);
        return ids.get(id)!;
      })
      .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
      // A checkpoint ref spells the thread id in base64.
      .replace(/refs\/t3\/orchestration-v2\/checkpoints\/[A-Za-z0-9_-]+/g, "<checkpoint-ref>")
      .replace(/"(durationMs|startedAtMs|elapsedMs)":\d+/g, '"$1":0'),
  );
};

const differences: string[] = [];
const compare = (a: any, b: any, at: string) => {
  if (differences.length > 400) return;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    if (JSON.stringify(a) !== JSON.stringify(b))
      differences.push(`${at}: ts=${JSON.stringify(a)?.slice(0, 80)} blood=${JSON.stringify(b)?.slice(0, 80)}`);
    return;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(a[key], b[key], `${at}.${key}`);
};

const ts = record("ts-src");
const blood = record("blood");
for (const scenario of Object.keys(ts).filter((key) => !key.includes(":"))) {
  const before = differences.length;
  compare(normalize(ts[scenario]), normalize(blood[scenario]), `${scenario}.items`);
  const rows = differences.length - before;
  // Each type numbers its own ids, so one server's extra event does not shift the others.
  const a = ts[`${scenario}:entities`];
  const b = blood[`${scenario}:entities`];
  for (const type of new Set([...Object.keys(a), ...Object.keys(b)]))
    compare(a[type] && normalize(a[type]), b[type] && normalize(b[type]), `${scenario}.entities.${type}`);
  console.log("RES", scenario.padEnd(16), `${ts[scenario].length} items`, rows === 0 ? "items same" : `${rows} item values differ`, `${differences.length - before - rows} entity values differ`);
}
// One line for each kind of difference, with its first example.
const kinds = new Map<string, [number, string]>();
for (const line of differences) {
  const kind = line.split(":")[0]!.replace(/^[^.]+\./, "").replace(/\.\d+(?=\.|$)/g, ".N");
  kinds.set(kind, [(kinds.get(kind)?.[0] ?? 0) + 1, kinds.get(kind)?.[1] ?? line]);
}
for (const [kind, [count, example]] of kinds) console.log("KIND", count, kind, "|", example.slice(0, 260));
process.exit(differences.length === 0 ? 0 : 1);
