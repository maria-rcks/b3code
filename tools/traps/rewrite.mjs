// Puts `within` in place of what `check.mjs` leaves open: cuts of text, parts of lists, bytes and unsigned differences.
//   node tools/traps/check.mjs --json > /tmp/open.json; node tools/traps/rewrite.mjs /tmp/open.json [pkg/forge ...]
// Then add the `Dep`s it names, build, and read the diff.
import * as fs from "node:fs";

import { parseFile } from "./blood.mjs";
import { visit } from "./prove.mjs";

const [, , from, ...only] = process.argv;
const open = JSON.parse(fs.readFileSync(from, "utf8").split("\n")[0]);
const text = new Set((process.env.TEXT_LINES ? fs.readFileSync(process.env.TEXT_LINES, "utf8") : "").split("\n").filter((l) => l.endsWith("utf8_boundary")).map((l) => l.split(" ")[0]));
const want = new Map();
for (const s of open) {
  const o = s.origin;
  if (!o?.fix || /^(pkg\/within|vendor)\//.test(o.file) || (only.length && !only.some((p) => o.file.startsWith(p)))) continue;
  if (!want.has(o.file)) want.set(o.file, new Map());
  want.get(o.file).set(`${o.at} ${o.end} ${o.fix}`, o);
}
const packages = new Set();
let count = 0;
for (const [file, sites] of want) {
  const src = fs.readFileSync(file, "utf8");
  const edits = new Map();
  const line = (at) => src.slice(0, at).split("\n").length;
  const split = (a, b, sep) => {
    let depth = 0;
    for (let i = a; i < b; i++) {
      const c = src[i];
      if (c === '"') {
        for (i++; i < b && src[i] !== '"'; i++) if (src[i] === "\\") i++;
        continue;
      }
      if (c === "'") {
        i += src[i + 1] === "\\" ? src.indexOf("'", i + 3) - i : 2;
        continue;
      }
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) depth--;
      if (depth === 0 && src.startsWith(sep, i)) return i;
    }
    return -1;
  };
  const add = (start, end, build) => {
    edits.set(`${start} ${end}`, { start, end, build });
    count++;
  };
  const has = (n, ...kinds) => kinds.find((k) => sites.has(`${n.at} ${n.end} ${k}`));
  const parsed = parseFile(src);
  for (const fn of parsed.fns) visit(fn.body, (n) => {
    if (n.e === "index" && n.i.e === "range") {
      let kind = has(n, "cut", "part", "cut ?");
      if (!kind) return true;
      if (kind === "cut ?") kind = text.has(`${file}:${line(n.open)}`) || text.size === 0 ? "cut" : "part";
      const close = n.end - 1;
      const dots = split(n.open + 1, close, "..");
      const incl = src[dots + 2] === "=";
      const owned = src.startsWith(".clone()", n.end);
      add(n.at, owned ? n.end + 8 : n.end, (get) => {
        const base = get(n.at, n.open).trim();
        const a = get(n.open + 1, dots).trim() || "0";
        const b = get(dots + (incl ? 3 : 2), close).trim();
        const to = b ? (incl ? `${b} + 1` : b) : undefined;
        const tail = owned ? (kind === "cut" ? ".to_owned()" : ".clone()") : "";
        if (kind === "cut" && (to === undefined || to === `${base}.len()`)) return `within.rest(${base}, ${a})${tail}`;
        return `within.${kind}(${base}, ${a}, ${to ?? `${base}.len()`})${tail}`;
      });
    } else if (n.e === "index" && has(n, "octet", "byte", "word", "nth")) {
      const kind = has(n, "octet", "byte", "word", "nth");
      if (kind === "word" && src.startsWith(".clone()", n.end)) {
        add(n.at, n.end + 8, (get) => `within.word(${get(n.at, n.open).trim()}, ${get(n.open + 1, n.end - 1).trim()}).to_owned()`);
        return true;
      }
      add(n.at, n.end, (get) => `within.${kind}(${get(n.at, n.open).trim()}, ${get(n.open + 1, n.end - 1).trim()})`);
    } else if (n.e === "call" && n.f.e === "field" && n.f.v === "byte" && has(n, "octet", "byte")) {
      const kind = has(n, "octet", "byte");
      const paren = src.indexOf("(", n.f.end);
      add(n.at, n.end, (get) => `within.${kind}(${get(n.at, n.f.dot).trim()}, ${get(paren + 1, n.end - 1).trim()})`);
    } else if (n.e === "bin" && n.op === "-" && has(n, "less u64", "less u32", "less ?")) {
      const kind = has(n, "less u64", "less u32", "less ?");
      if (kind === "less ?") return true;
      // `a + b - c` shares its start with `a + b`; only the difference is meant.
      const name = kind === "less u32" ? "less32" : "less";
      const [start, end] = n.paren ? n.inner : [n.at, n.end];
      add(start, end, (get) => `within.${name}(${get(start, n.opAt).trim()}, ${get(n.opAt + 1, end).trim()})`);
    } else if (n.e === "assign" && n.op === "-=" && has(n, "less u64", "less u32")) {
      const name = has(n, "less u32") ? "less32" : "less";
      const op = split(n.at, n.end, "-=");
      add(n.at, n.end, (get) => {
        const to = get(n.at, op).trim();
        return `${to} = within.${name}(${to}, ${get(op + 2, n.end).trim()})`;
      });
    }
    return true;
  });
  const list = [...edits.values()].sort((a, b) => a.start - b.start || b.end - a.end);
  const get = (start, end, not) => {
    let out = "";
    let at = start;
    for (const e of list) {
      if (e === not || e.start < at || e.end > end || (not && e.start === not.start && e.end >= not.end)) continue;
      out += src.slice(at, e.start) + e.build((a, b) => get(a, b, e));
      at = e.end;
    }
    return out + src.slice(at, end);
  };
  const next = get(0, src.length);
  if (next !== src) {
    fs.writeFileSync(file, next);
    packages.add(file.split("/").slice(0, 2).join("/"));
  }
}
console.log(`${count} places in ${want.size} files\n${[...packages].join("\n")}`);
