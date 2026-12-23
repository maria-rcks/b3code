// Prints what one server answered: node parity/dump.ts <server> <group>...
import { target } from "../lib/server.ts";
import { Side } from "./core.ts";
import { groups } from "./steps/index.ts";

const [name, ...wanted] = process.argv.slice(2);
const side = new Side(target(name!));
await side.boot();
for (const group of groups.filter((g) => wanted.includes(g.name))) {
  await side.rpc();
  await group.run(side).catch((error) => console.log(`${group.name} stopped: ${error.message}`));
}
for (const step of side.steps) console.log(step.method, `[${step.label}]`, step.outcome, JSON.stringify(step.result));
await side.close();
process.exit(0);
