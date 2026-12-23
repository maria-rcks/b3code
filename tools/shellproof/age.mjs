// node age.mjs <in dir> <out dir>: rewrites stored rows the way older builds left them.
import {DatabaseSync} from "node:sqlite"; import fs from "node:fs";
const [src,out]=process.argv.slice(2); fs.mkdirSync(out,{recursive:true});
for (const f of fs.readdirSync(src).filter(f=>f.endsWith(".sqlite"))) {
  fs.copyFileSync(`${src}/${f}`,`${out}/${f}`); const d=new DatabaseSync(`${out}/${f}`); d.exec("PRAGMA foreign_keys=OFF"); d.exec("BEGIN");
  const P="orchestration_v2_projection_"; let i=0;
  for (const r of d.prepare(`select thread_id id, payload_json p from ${P}threads`).all()) { const j=JSON.parse(r.p); const n=i++;
    if (n%2===0) for (const k of ["settledOverride","settledAt","lastVisitedAt","unsettledAt","snoozedUntil","snoozedAt","pinnedAt","autoSettleDisabledAt","pinOrderKey","titleRegeneration","lastTitleRegeneration","limitRecovery","opens"]) delete j[k];
    if (n%3===0) { delete j.pullRequests; j.linkedPullRequest={projectId:j.projectId,repository:" Acme/App ",number:7+n,url:n%2?"https://github.com/acme/app/pull/"+(7+n):"https://git.example.com:8443/acme/app/pulls/"+(7+n)}; }
    if (n%5===0) { j.tags=[1,2]; j.opens={count:"many"}; } if (n%5===1) j.tags=[" one ","two"]; if (n%5===2) j.tags=[];
    if (n%4===0) j.modelSelection={instanceId:j.modelSelection.instanceId??"codex",model:j.modelSelection.model,options:{reasoningEffort:"high",fastMode:true}};
    if (n%4===1) j.modelSelection={provider:"codex",model:j.modelSelection.model};
    if (n%7===0) j.unknownKey={a:[1,{b:2}]}; if (n%6===0) j.title="  \u00e9\u2028 \"quoted\" \\ \u0001 "+j.title;
    if (n%6===1) { j.createdAt="2026-01-02T03:04:05Z"; j.updatedAt="2026-01-02T03:04:05.123456Z"; }
    d.prepare(`update ${P}threads set payload_json=? where thread_id=?`).run(n%8===3?JSON.stringify(j,null,1):JSON.stringify(j),r.id); }
  for (const r of d.prepare(`select provider_thread_id id, payload_json p from ${P}provider_threads`).all()) { const j=JSON.parse(r.p); if (i++%2) delete j.pendingBackgroundTasks; else j.pendingBackgroundTasks=[{taskId:"legacy",description:" old "},{taskId:"mon",kind:"monitor"},{taskId:"x",kind:"from-the-future"}]; delete j.goal; d.prepare(`update ${P}provider_threads set payload_json=? where provider_thread_id=?`).run(JSON.stringify(j),r.id); }
  d.exec("COMMIT"); d.close(); }
