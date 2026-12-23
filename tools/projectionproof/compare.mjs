// compare.mjs <database>...: every projection row of <database>.expected against <database>.replayed.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const skip = new Set(["orchestration_v2_projection_metadata"]);
const canon = (v) => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const kinds = new Map(); let rows = 0, same = 0, dbs = 0;
const types = new Set();
const note = (kind, sample) => { const k = kinds.get(kind) ?? { n: 0, dbs: new Set(), sample }; k.n++; k.dbs.add(sample.db); kinds.set(kind, k); };
for (const path of process.argv.slice(2)) {
  if (!existsSync(`${path}.expected`)) { console.log(`NOT COMPARED, TypeScript did not replay it: ${path}`); continue; }
  const log = new DatabaseSync(path, { readOnly: true }), a = new DatabaseSync(`${path}.expected`, { readOnly: true }), b = new DatabaseSync(`${path}.replayed`, { readOnly: true }); dbs++;
  for (const { t } of log.prepare("SELECT DISTINCT event_type AS t FROM orchestration_events WHERE aggregate_kind='thread' AND application_event_version=2").all()) types.add(t);
  const tables = a.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'orchestration_v2_projection_%' OR name='pending_settle_scripts')").all().map((r) => r.name).filter((n) => !skip.has(n));
  for (const table of tables) {
    const pk = a.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.pk).map((c) => c.name);
    const read = (d) => new Map(d.prepare(`SELECT * FROM ${table}`).all().map((r) => [pk.map((k) => r[k]).join("|"), r]));
    const want = read(a), got = read(b);
    for (const [id, w] of want) {
      rows++; const g = got.get(id);
      if (!g) { note(`${table}: row only in TypeScript`, { db: path, id }); continue; }
      let ok = true;
      for (const c of Object.keys(w)) {
        if (Object.is(w[c], g[c])) continue;
        if (c.endsWith("_json") && w[c] && g[c]) {
          const x = canon(JSON.parse(w[c])), y = canon(JSON.parse(g[c]));
          if (JSON.stringify(x) === JSON.stringify(y)) continue;
          for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) { ok = false; note(`${table}.${c}.${k}`, { db: path, id, want: x[k], got: y[k] }); }
        } else { ok = false; note(`${table}.${c}`, { db: path, id, want: w[c], got: g[c] }); }
      }
      if (ok) same++;
    }
    for (const id of got.keys()) if (!want.has(id)) note(`${table}: row only in Blood`, { db: path, id });
  }
}
console.log([...types].sort().join(" "));
console.log(`${dbs} databases, ${types.size} event types, ${rows} rows, ${same} equal`);
for (const [k, v] of [...kinds].sort((x, y) => y[1].n - x[1].n)) console.log(`${v.n} in ${v.dbs.size} dbs  ${k}  ${JSON.stringify(v.sample).slice(0, 330)}`);
