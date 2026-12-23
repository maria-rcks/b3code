// Compares what the two sides started, sent and returned.
import fs from "node:fs";

const [ts, blood, dir] = process.argv.slice(2);
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
const lines = (p) => read(p).split("\n").filter(Boolean).map((l) => JSON.parse(l));
// Per-run values: ids, temp folder names, the CLI's own hashes.
const normal = (value) =>
  JSON.stringify(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/t3code-claude-settings-[A-Za-z0-9._-]+/g, "<settings>")
    .replace(/\/tmp\/t3code-(codex-)?[A-Za-z0-9._\/-]*(schema|output)[A-Za-z0-9._\/-]*/g, "<$2>")
    .replace(/\b[0-9a-f]{32,64}\b/g, "<hash>")
    .replace(/\bcch=[0-9a-f]+/g, "cch=<hash>")
    .replace(/cc_version=[^;]+/g, "cc_version=<v>");
const byCase = (rows) => {
  const out = new Map();
  for (const row of rows) out.set(row.case, [...(out.get(row.case) ?? []), row]);
  return out;
};
let differ = 0;
const totals = {};
const check = (what, name, a, b) => {
  totals[what] = (totals[what] ?? 0) + 1;
  const x = normal(a);
  const y = normal(b);
  if (x === y) return;
  differ++;
  let i = 0;
  while (x[i] === y[i]) i++;
  console.log(`DIFFER ${what} ${name} at ${i}\n  ts    ${x.slice(Math.max(0, i - 80), i + 160)}\n  blood ${y.slice(Math.max(0, i - 80), i + 160)}`);
};
const results = (p) => new Map(JSON.parse(read(`${p}/results.json`) || "[]").map((r) => [r.case, r]));
const [ra, rb] = [results(ts), results(blood)];
const [aa, ab] = [byCase(lines(`${ts}/argv.jsonl`)), byCase(lines(`${blood}/argv.jsonl`))];
const [pa, pb] = [byCase(lines(`${ts}/api.jsonl`)), byCase(lines(`${blood}/api.jsonl`))];
for (const c of JSON.parse(read(`${dir}/cases.json`))) {
  check("result", c.name, ra.get(c.name), rb.get(c.name));
  check("cli", c.name, aa.get(c.name) ?? [], ab.get(c.name) ?? []);
  const body = (rows) => (rows ?? []).map((r) => ({ url: r.url, body: { ...r.body, metadata: undefined } }));
  check("requests", c.name, body(pa.get(c.name)), body(pb.get(c.name)));
}
const requests = [...pb.values()].flat().length;
console.log(JSON.stringify({ compared: totals, differ, apiRequests: requests, cliRuns: [...ab.values()].flat().length }));
process.exit(differ ? 1 : 0);
