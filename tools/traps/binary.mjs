// Which run-time checks the compiler left in a server binary, by file, line and kind: what could still end the process.
//   blood build server.main --symbols -o /tmp/s && node tools/traps/binary.mjs /tmp/s [--kind utf8] [--by package|line] [--path pkg/forge]
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as readline from "node:readline";
import { parseArgs } from "node:util";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { kind: { type: "string", default: "" }, by: { type: "string", default: "package" }, path: { type: "string", default: "" } },
});
const file = positionals[0];
const bytes = fs.readFileSync(file);
const sections = execFileSync("readelf", ["-SW", file], { encoding: "utf8" })
  .split("\n")
  .map((l) => /\]\s+(\S+)\s+\S+\s+([0-9a-f]{16})\s+([0-9a-f]+)\s+([0-9a-f]+)/.exec(l))
  .filter(Boolean)
  .map((m) => ({ at: parseInt(m[2], 16), off: parseInt(m[3], 16), size: parseInt(m[4], 16) }))
  .filter((s) => s.at > 0);
const offset = (at) => {
  const s = sections.find((x) => at >= x.at && at < x.at + x.size);
  return s ? at - s.at + s.off : -1;
};
const text = (at) => {
  const from = offset(at);
  return from < 0 ? "" : bytes.toString("utf8", from, bytes.indexOf(0, from));
};
/** A record is offsets relative to itself: the function's name, then its place in the source. */
const place = (at) => {
  const from = offset(at);
  if (from < 0) return undefined;
  const words = [0, 4, 8].map((n) => bytes.readInt32LE(from + n));
  for (const w of words) {
    const got = text(at + w);
    const m = /([\w./-]+\.blood):(\d+)/.exec(got.slice(0, 400));
    if (m) return `${m[1]}:${m[2]}`;
  }
  return undefined;
};
const seen = new Map();
const calls = {};
let site;
let unknown = 0;
const add = (kind) => {
  calls[kind] = (calls[kind] ?? 0) + 1;
  const where = site === undefined ? undefined : place(site);
  if (where === undefined) return void unknown++;
  seen.set(`${where} ${kind}`, (seen.get(`${where} ${kind}`) ?? 0) + 1);
};
const dump = spawn("objdump", ["-d", "--no-show-raw-insn", file], { stdio: ["ignore", "pipe", "inherit"] });
for await (const line of readline.createInterface({ input: dump.stdout })) {
  const record = /# ([0-9a-f]+) <\.lsite_/.exec(line);
  if (record) site = parseInt(record[1], 16);
  const trap = /(?:call|jmp) .*<__blood_trap_(\w+)>/.exec(line);
  if (trap) add(trap[1] === "bounds" ? "bounds_check" : trap[1]);
  else if (/(?:call|jmp) .*<blood\$std\.rt\.str_(slice|cut|sub)\w*\$/.test(line)) add("utf8_boundary");
}
const rows = [...seen.keys()].map((k) => {
  const [where, kind] = k.split(" ");
  return { where, kind };
}).filter((r) => r.where.startsWith(args.path) && r.kind.startsWith(args.kind));
if (args.by === "line") for (const r of rows.sort((a, b) => a.where.localeCompare(b.where, "en", { numeric: true }))) console.log(`${r.where} ${r.kind}`);
else {
  const table = {};
  for (const r of rows) ((table[r.where.split("/").slice(0, 2).join("/")] ??= {})[r.kind] = (table[r.where.split("/").slice(0, 2).join("/")][r.kind] ?? 0) + 1);
  console.log(Object.entries(table).map(([k, v]) => `${k} ${JSON.stringify(v)}`).sort().join("\n"));
}
const totals = {};
for (const r of rows) totals[r.kind] = (totals[r.kind] ?? 0) + 1;
console.log(`lines ${JSON.stringify(totals)}\ncalls ${JSON.stringify(calls)}, without a place ${unknown}`);
