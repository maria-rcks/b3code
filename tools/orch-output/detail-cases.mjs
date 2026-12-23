// Records what projectTurnItemForDetail and commandItemOutput make of stored turn items, one JSON object per line.
// Run in apps/server of a T3 Code checkout: node detail-cases.mjs <count> <seed> > detail.jsonl
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { canonical, expand, turnItems } from "../../harness/reads/turnItems.mjs";
const at = (p) => import(pathToFileURL(path.resolve(p)).href);
const require = createRequire(path.resolve("package.json"));
const Schema = await import(pathToFileURL(require.resolve("effect/Schema")).href);
const contracts = await at("../../packages/contracts/src/index.ts");
const { projectTurnItemForDetail } = await at("src/orchestration-v2/WireProjection.ts");
const { commandItemOutput } = await at("../../packages/shared/src/commandOutput.ts");
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(contracts.OrchestrationV2TurnItemJsonSchema ?? contracts.OrchestrationV2TurnItemJson));
const encode = Schema.encodeUnknownSync(Schema.toCodecJson(contracts.OrchestrationV2TurnItem));
const digest = (s) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const next = turnItems(Number(process.argv[3] ?? 1));
for (let i = 0; i < Number(process.argv[2] ?? 200); i++) {
  const row = next();
  const item = decode(expand(row));
  const text = canonical(encode(projectTurnItemForDetail(item)));
  const shown = item.type === "command_execution" ? (commandItemOutput(item) ?? null) : null;
  console.log(JSON.stringify({ item: row, size: Buffer.byteLength(text), digest: digest(text), shown: shown === null ? null : digest(shown), ...(process.argv[4] ? { full: text } : {}) }));
}
