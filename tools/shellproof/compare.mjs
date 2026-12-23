// node compare.mjs <file>...: compares `<file>.ts.jsonl` with `<file>.blood.jsonl` value by value.
import * as fs from "node:fs";
const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const first = (a, b, at = "") => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = first(a[k], b[k], `${at}.${k}`);
      if (d) return d;
    }
  }
  return `${at}: ts ${JSON.stringify(a)?.slice(0, 160)} blood ${JSON.stringify(b)?.slice(0, 160)}`;
};
const read = (file) => new Map(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const recent = Date.now() - 3_600_000 * 12;
let same = 0, errors = 0, tsBytes = 0, bloodBytes = 0;
const bad = [];
for (const file of process.argv.slice(2)) {
  if (!fs.existsSync(`${file}.ts.jsonl`)) continue;
  if (!fs.existsSync(`${file}.blood.jsonl`)) { bad.push(`${file}: no Blood answer`); continue; }
  const ts = read(`${file}.ts.jsonl`), blood = read(`${file}.blood.jsonl`);
  for (const [name, a] of ts) {
    const b = blood.get(name);
    // Without a settled thread the cut is the moment of the read.
    for (const v of [a, b]) if (Date.parse(v?.olderSettled?.before) > recent) v.olderSettled.before = "now";
    const d = first(canon(a), canon(b));
    if (d) bad.push(`${file.split("/").at(-1)} ${name} ${d}`);
    else { same++; if (a === "error") errors++; tsBytes += JSON.stringify(a).length; bloodBytes += JSON.stringify(b).length; }
  }
}
console.log(`same ${same} (${errors} failed on both), different ${bad.length}, bytes ts ${tsBytes} blood ${bloodBytes}`);
for (const line of bad.slice(0, Number(process.env.SHOW ?? 25))) console.log(line);
process.exit(bad.length ? 1 : 0);
