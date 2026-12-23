// node diffmsgs.mjs a.json b.json: message counts and bytes per kind of two captures of messages.ts.
import * as fs from "node:fs";
for (const f of process.argv.slice(2)) {
  const all = JSON.parse(fs.readFileSync(f, "utf8"));
  const kinds = {};
  for (const text of all["live turns"]) {
    const m = JSON.parse(text);
    const add = (k, n) => ((kinds[k] ??= [0, 0])[0]++, (kinds[k][1] += n));
    if (m._tag !== "Chunk") add(m._tag, text.length);
    else {
      add("Chunk", 0);
      for (const v of m.values) add(`  ${v.kind ?? v.type ?? v._tag}${v.event ? ` ${v.event.type}` : ""}`, JSON.stringify(v).length);
    }
  }
  console.log(f, JSON.stringify(kinds, null, 1).replaceAll(/\[\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2]"));
}
