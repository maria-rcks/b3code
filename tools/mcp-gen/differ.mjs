// Groups a parity failure file by what each side said: differ.mjs <failures.json>
import * as fs from "node:fs";
const failures = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const said = (text) => {
  const body = text.slice(text.indexOf('{"jsonrpc"'));
  try {
    const m = JSON.parse(body);
    if (m.error) return `E${m.error.code} ${m.error.message}`;
    const c = m.result?.content?.[0]?.text ?? JSON.stringify(m.result);
    return `R ${c}`;
  } catch {
    return text.replaceAll("\n", " ");
  }
};
const by = new Map();
for (const f of failures) {
  const key = `${f.group.startsWith("tools/call") ? f.name : f.group + " " + f.name}\n  ts:    ${said(f.a).slice(0, +process.env.W || 230)}\n  blood: ${said(f.b).slice(0, +process.env.W || 230)}`;
  by.set(key, [...(by.get(key) ?? []), f.group]);
}
console.log(`${by.size} distinct`);
for (const [key, groups] of [...by].slice(0, +process.env.N || 60)) console.log(`${key}\n    (${groups.length}: ${groups[0]})`);
