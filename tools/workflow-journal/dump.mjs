// Prints the engine journal and the workflow tables of a database.
import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync(process.argv[2], { readOnly: true });
d.exec("PRAGMA busy_timeout = 5000");
const tables = process.argv.slice(3);
for (const table of tables.length ? tables : ["cluster_messages", "cluster_replies", "workflow_runs", "workflow_steps", "workflow_waits", "workflow_pool_places", "workflow_marks"]) {
  const statement = d.prepare(`SELECT * FROM ${table}`);
  statement.setReadBigInts(true);
  const rows = statement.all();
  console.log(`=== ${table} (${rows.length})`);
  for (const row of rows) console.log(JSON.stringify(row, (_, v) => (typeof v === "bigint" ? `${v}n` : v)));
}
