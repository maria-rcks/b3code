// usage: node apply.mjs FILE CHUNK...  - run recorded statements with node:sqlite and check every result
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
const [file, ...chunks] = process.argv.slice(2);
const db = new DatabaseSync(file);
db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL");
if (db.prepare("SELECT count(*) n FROM sqlite_schema").get().n === 0) db.exec("PRAGMA auto_vacuum=INCREMENTAL");
db.exec("PRAGMA journal_mode=WAL");
const dec = (v) => (v && typeof v === "object" ? ("i" in v ? BigInt(v.i) : "r" in v ? Number(v.r) : "b" in v ? Buffer.from(v.b, "hex") : null) : v === true ? 1 : v === false ? 0 : v);
const enc = (v) => (typeof v === "bigint" ? String(v) : ArrayBuffer.isView(v) ? Buffer.from(v).toString("hex") : String(v));
let bad = 0, n = 0;
for (const c of chunks)
  for (const l of readFileSync(c, "utf8").split("\n")) {
    if (!l) continue;
    const r = JSON.parse(l);
    if (!r.sql || /^\s*(PRAGMA|EXPLAIN|ANALYZE|VACUUM)/.test(r.sql)) continue;
    n++;
    let got, err;
    try { const s = db.prepare(r.sql); got = r.op === "run" ? s.run(...(r.p ?? []).map(dec)).changes : s.all(...(r.p ?? []).map(dec)); } catch (e) { err = e.message; }
    const fail = (m) => { if (bad++ < 5) console.log(m, r.sql.replace(/\s+/g, " ").slice(0, 200)); };
    if (!!err !== !!r.err) { fail(`error ${err} expected ${r.err?.m}`); continue; }
    if (r.rows && !r.part && !err) {
      const a = got.map((x) => Object.values(x).map(enc).join("|")).sort(), b = r.rows.map((x) => x.map(dec).map(enc).join("|")).sort();
      if (a.length !== b.length || a.some((x, i) => x !== b[i] && !/\d\d:\d\d:\d\d/.test(x))) fail(`rows ${a.length} expected ${b.length}`);
    }
  }
db.close();
console.log(`node ${n} statements, ${bad} mismatches`);
