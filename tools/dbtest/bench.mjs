// node:sqlite side. usage: node bench.mjs DB SPEC.json  -> {"name": [median µs, p95 µs, rows]}
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
const db = new DatabaseSync(process.argv[2]);
db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY");
const cache = new Map(), out = {};
const prep = (s) => cache.get(s) ?? (cache.set(s, db.prepare(s)), cache.get(s));
for (const { name, stmts, n } of JSON.parse(readFileSync(process.argv[3]))) {
  const t = []; let rows = 0;
  for (let i = 0; i < n + 5; i++) {
    const ps = stmts.map(([, p]) => p.map((v) => (typeof v === "string" ? v.replaceAll("$N", i).replaceAll("$ISO", "2026-12-01T00:00:00." + String(i % 1000).padStart(3, "0") + "Z") : v)));
    const a = process.hrtime.bigint();
    for (let k = 0; k < stmts.length; k++) { const s = prep(stmts[k][0]); const r = s.columns().length ? s.all(...ps[k]) : (s.run(...ps[k]), []); rows = r.length || rows; }
    if (i >= 5) t.push(Number(process.hrtime.bigint() - a) / 1000);
  }
  t.sort((x, y) => x - y); out[name] = [t[n >> 1], t[Math.floor(n * 0.95)], rows];
}
db.close(); console.log(JSON.stringify(out));
