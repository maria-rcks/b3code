// Adds the runtime-instruction blocks the TypeScript tests add before replaying. Run in apps/server of a
// t3code checkout: node scripts/<this> <dir with *.golden.ndjson and *.transcript.ndjson>...
import * as NodeFS from "node:fs";
import { materializeReplayTranscriptRuntimeInstructions } from "../src/orchestration-v2/testkit/ReplayRuntimeInstructions.ts";

for (const dir of process.argv.slice(2)) {
  for (const file of NodeFS.readdirSync(dir).filter((f) => f.endsWith(".transcript.ndjson"))) {
    const scenario = file.slice(0, -".transcript.ndjson".length);
    const lines = (path: string) => NodeFS.readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
    const [header, ...entries] = lines(`${dir}/${file}`);
    const open = lines(`${dir}/${scenario}.golden.ndjson`)[0].input;
    const made = materializeReplayTranscriptRuntimeInstructions({ ...header, entries }, { driver: header.provider, model: open.modelSelection.model });
    NodeFS.writeFileSync(`${dir}/${file}`, [header, ...made.entries].map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
}
