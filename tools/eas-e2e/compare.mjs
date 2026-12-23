// Compares `<dir>/{ts,blood}.raw` and `.calls`; JSON by value, calls in order.
import { readFileSync } from "node:fs";
const dir = process.argv[2];
const sorted = (value) =>
  Array.isArray(value) ? value.map(sorted)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  : value;
const plain = (text) => { try { return JSON.stringify(sorted(JSON.parse(text))); } catch { return text; } };
const lines = (name) => readFileSync(`${dir}/${name}`, "utf8").trim().split("\n");
// The TypeScript host also logs to stdout.
const answers = (name) => lines(name).filter((line) => line.startsWith("= ")).map((line) => line.slice(2)).map((line) => { const at = line.indexOf(": "); return `${line.slice(0, at)}: ${plain(line.slice(at + 2))}`; });
let bad = 0;
const compare = (kind, ts, blood) => {
  for (let i = 0; i < Math.max(ts.length, blood.length); i++) {
    if (ts[i] === blood[i]) { console.log(`same  ${kind} ${ts[i].slice(0, 150)}`); continue; }
    bad++;
    console.log(`DIFF  ${kind}\n  ts    ${ts[i]}\n  blood ${blood[i]}`);
  }
};
compare("answer", answers("ts.raw"), answers("blood.raw"));
// Both hosts check up to four sessions at once, so neighbouring reads arrive in any order.
const calls = (name) => {
  const all = lines(name).map(plain);
  const read = (call) => call.includes('"operation":"T3EasSimulatorSession"');
  for (let from = 0, to; from < all.length; from = to) {
    for (to = from + 1; to < all.length && read(all[from]) && read(all[to]); to++);
    all.splice(from, to - from, ...all.slice(from, to).sort());
  }
  return all;
};
compare("call", calls("ts.calls"), calls("blood.calls"));
console.log(bad === 0 ? "ok: the hosts agree" : `${bad} differences`);
process.exit(bad === 0 ? 0 : 1);
