// Answers the open question `go` of the given workflow with "yes", through the server's RPC.
//   node answer.mjs <server log> <port> <database>
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [log, port, database] = process.argv.slice(2);
const { exchange, Rpc } = await import(`${process.env.WJ_HARNESS}/lib/rpc.ts`);
const origin = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token;
for (let i = 0; i < 600 && !token; i++) {
  token = /^Token: (\S+)$/m.exec(readFileSync(log, "utf8"))?.[1];
  await sleep(100);
}
const rpc = await Rpc.connect(origin, await exchange(origin, token));
const runId = new DatabaseSync(database, { readOnly: true }).prepare("SELECT run_id FROM workflow_runs WHERE workflow = 'journal'").get().run_id;
await rpc.call("workflows.answer", { runId, name: "go", choice: "yes" });
process.exit(0);
