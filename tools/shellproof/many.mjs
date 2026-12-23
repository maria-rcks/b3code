// node many.mjs <template> <out> <threads>: clones the template thread with new ids.
import {DatabaseSync} from "node:sqlite"; import fs from "node:fs";
const [src,out,count]=process.argv.slice(2); fs.rmSync(out,{force:true}); fs.copyFileSync(src,out);
const d=new DatabaseSync(out); d.exec("PRAGMA foreign_keys=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF");
const tables=d.prepare("select name from sqlite_schema where type=\u0027table\u0027 and (name like \u0027orchestration_v2_projection_%\u0027 or name=\u0027orchestration_events\u0027) and name not like \u0027%fts%\u0027 and name not like \u0027%metadata%\u0027 and name not like \u0027%search%\u0027 and sql like \u0027CREATE TABLE%\u0027").all().map(r=>r.name);
const T=d.prepare("select thread_id t from orchestration_v2_projection_threads").get().t; console.log("template",T);
const ids=new Set(); const plan=[];
for (const t of tables) { const cols=d.prepare(`pragma table_info(${t})`).all(); const rows=d.prepare(`select * from ${t}`).all(); if(!rows.length) continue; const auto=t==="orchestration_events"?"sequence":null;
 for (const r of rows) for (const c of cols) if (/_id$|^stream_id$|run_key/.test(c.name) && !/instance|project|command/.test(c.name) && typeof r[c.name]==="string" && r[c.name].length>6) ids.add(r[c.name]);
 plan.push({t,cols:cols.map(c=>c.name).filter(c=>c!==auto&&!(t.includes("counts"))),rows}); }
const sorted=[...ids].sort((a,b)=>b.length-a.length); const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"); const re=new RegExp("(?<![A-Za-z0-9:_-])("+sorted.map(esc).join("|")+")(?![A-Za-z0-9])","g");
console.log("ids",sorted.length,"tables",plan.map(p=>p.t+":"+p.rows.length).join(" "));
const base=Date.parse("2026-12-01T00:00:00Z");
d.exec("BEGIN");
for (const p of plan) { if (p.t.includes("counts")) continue; const ins=d.prepare(`insert into ${p.t} (${p.cols.join(",")}) values (${p.cols.map(()=>"?").join(",")})`);
 for (let i=1;i<=Number(count);i++) for (const r of p.rows) { if (p.t==="orchestration_events" && i%50) continue;
  const o={}; for (const c of p.cols) o[c]=typeof r[c]==="string"?r[c].replace(re,m=>m+"-"+i):r[c];
  if (p.t.endsWith("_threads")&&p.t.endsWith("projection_threads")) { const j=JSON.parse(o.payload_json); const at=new Date(base-i*600000).toISOString(); j.title="Thread number "+i+" about a change"; j.updatedAt=at; o.updated_at=at; o.title=j.title;
    if (i%10<7) { j.settledOverride="settled"; j.settledAt=at; } 
    if (i%10===8) { j.lineage={parentThreadId:T+"-"+(i-1),relationshipToParent:"subagent",rootThreadId:T+"-"+(i-1)}; }
    if (i%40===9) { j.archivedAt=at; o.archived_at=at; } o.payload_json=JSON.stringify(j); }
  ins.run(...p.cols.map(c=>o[c])); } }
d.exec("COMMIT; ANALYZE"); d.exec("PRAGMA wal_checkpoint(TRUNCATE)");
for (const t of ["threads","runs","turn_items","thread_item_counts","turn_item_counts"]) console.log(t,d.prepare("select count(*) n from orchestration_v2_projection_"+t).get().n);
console.log("events",d.prepare("select count(*) n from orchestration_events").get().n); d.close();
