// Merges the per-process recordings into one sorted, deduplicated, gzipped file per group.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const [, , from, to] = process.argv;
const groups = new Map();
for (const file of fs.readdirSync(from).toSorted()) {
  const group = file.split(".")[0];
  const lines = groups.get(group) ?? groups.set(group, []).get(group);
  for (const line of fs.readFileSync(path.join(from, file), "utf8").split("\n")) if (line) lines.push(line);
}
const ordered = new Set(["stateful", "outcomefs"]);
for (const [group, all] of groups) {
  let lines = ordered.has(group) ? all : [...new Set(all)];
  // A case that read the recording machine's own environment proves nothing elsewhere.
  lines = lines.filter((line) => !(line.includes('"fn":"buildAntigravityAcpSpawnInput"') && JSON.parse(line).args[0].baseEnv === undefined));
  const text = lines.join("\n") + "\n";
  if (/ASCII_TOKEN|GIT_CONFIG_KEY_/.test(text)) throw new Error(`${group} recorded this machine's environment`);
  fs.writeFileSync(path.join(to, `${group}.ndjson.gz`), zlib.gzipSync(text, { level: 9 }));
  console.log(group, lines.length, text.length);
}
