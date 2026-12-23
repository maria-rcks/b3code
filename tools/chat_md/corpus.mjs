// Writes the corpora [[oracle.mjs]] reads.
// node corpus.mjs <t3code> <spec dir> <out> known          every example, test input and Markdown file
// node corpus.mjs <t3code> <spec dir> <out> random <n> <seed>
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [root, specs, out, kind, n = "1000", seed = "1"] = process.argv.slice(2);
const files = [];
const tests = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "dist") continue;
    const at = join(dir, e.name);
    if (e.isDirectory()) walk(at);
    else if (/\.mdx?$/.test(e.name)) files.push(at);
    else if (/(?:markdown|codex|find|insight|plan|citation|link).*\.test\.tsx?$/i.test(e.name)) tests.push(at);
  }
};
walk(root);
files.sort();
tests.sort();
const examples = [];
for (const f of ["commonmark.json"]) if (existsSync(join(specs, f))) for (const e of JSON.parse(readFileSync(join(specs, f), "utf8"))) examples.push(e.markdown);
for (const f of ["gfm.txt", "gfm-extensions.txt"]) {
  if (!existsSync(join(specs, f))) continue;
  for (const m of readFileSync(join(specs, f), "utf8").matchAll(/^`{32} example.*\n([\s\S]*?)^\.\n/gm)) examples.push(m[1].replaceAll("→", "\t"));
}
const literals = [];
for (const f of tests) {
  for (const m of readFileSync(f, "utf8").matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`/g)) {
    try { const s = (0, eval)(m[0]); if (typeof s === "string" && s.length > 2) literals.push(s); } catch {}
  }
}
const own = [
  "★ Insight ─────\nbody **x**\n─────\nafter", "`★ Insight ─────────`\n- a\n- b\n`─────────`", "> ★ Insight ───\n> a\n",
  ":codex-file-citation{path=\"/tmp/a.ts\" line_range_start=\"4\"}", ":codex-followup[Do *it*]{prompt=\"x\"} more",
  "::artifact-template{skill_name=\"artifact-template-x\" skill_directory=\"/a/b\" display_name=\"X\" artifact_kind=\"document\"}",
  "C:\\Users\\me\\.t3\\a.png and [x](C:\\a\\.b)", "[^1]\n\n[^1]: note\n\n    more\n", "- [ ] a\n- [x] b\n\n1. c\n3. d",
  "-      code\n\n       more\n", "看 http://a.b/c，然后 **http://x.y。** ok", "  a\n    b\n> c\n>   d", "**text**\n![a](b.png)\nmore",
  "| a | b |\n|:--|--:|\n| `x\\|y` | c |\n", "/tmp/a/b.ts:12 and /Users/x/y.md, see (/home/a/b.rs)", "![^1] x\n\n[^1]: y",
];
const whole = [...new Set([...examples, ...literals, ...own])];
const docs = files.map((f) => readFileSync(f, "utf8").toWellFormed());

const write = (list) => {
  const parts = [];
  for (const d of list) { const b = Buffer.from(d.toWellFormed()); parts.push(Buffer.from(`${b.length}\n`), b); }
  writeFileSync(out, Buffer.concat(parts));
  console.log(`${list.length} documents, ${parts.reduce((a, b) => a + b.length, 0)} bytes`);
};
if (kind === "known") write([...whole, ...docs]);
else {
  let state = Number(seed) >>> 0;
  const rnd = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (k) => Math.floor(rnd() * k);
  const pick = (l) => l[int(l.length)];
  const chars = "**__~~``[[]]((<<>>!!\\\\&;:#--++==||..,/\"'{}$%^@?0129 aaabxXhw    \n\n\n\t\r\0é中文，。（）「ア가\u3099\u0301\u200d\ufe01\ufe00\u{e0100}😀👨“”‘’\u00a0\u2003\u2028ßİ𝐀〜～️·".match(/./gsu);
  const words = [
    "http://", "https://", "www.", "a.b", "x@y.zz", "mailto:", "![", "](", "][", "]:", "[^", "[^a]", "[^a]: ", "[a]: ", "[a]", "[a][]", "<http://a.b>", "<a@b.c>",
    "<!--", "-->", "<![CDATA[", "]]>", "<?", "?>", "<!A", "<div>", "</div>", "<pre>", "</pre>", "<a>", "</a>", "<a href=\"x\">", "<b c='d'>", "<br/>", "<script>", "```", "~~~", "````", "``", "**", "***", "__", "~~", "~",
    "---", "===", "***\n", "- ", "* ", "+ ", "1. ", "2) ", "10. ", "> ", ">", "#", "## ", " ##", "    ", "  ", "\t", "\n", "\n\n", "\r\n", "\r", "- [ ] ", "- [x] ", "|", " | ", "|-|", "|:-|-:|", "\n|-|-|\n", "| a | b |\n", "\\|",
    "&amp;", "&#10;", "&#x41;", "&copy", "&notin;", "\\\\", "\\*", "\\\n", "  \n", ":codex-file-citation", "{path=\"/tmp/a.ts\"}", "{path=\"b c.md\" line_range_start=\"3\"}", ":codex-followup", "[x *y*]", "{prompt=\"p\"}",
    "::artifact-template", "{skill_name=\"artifact-template-x\" skill_directory=\"/a/b\" display_name=\"X\" artifact_kind=\"site\"}", "{#a .b c=d}", "★ Insight ─────", "`★ Insight ─────`", "─────", "`─────`", "[!NOTE]", "> [!TIP]\n",
    "C:\\a\\.b", "C:/x", "\\\\srv\\d", "/tmp/a.ts", "/Users/me/x.md:12", "file:///a", "(b.png)", "![a](b.png)", "[a](b)", "[a](<b c> \"t\")", "(c 't')", "\ufeff", "中文", "。", "，", "http://a.b，c", "foo", "bar", "é", "😀", "_a_", "*b*", "`c`",
  ];
  const pool = [...whole.filter((s) => s.length < 600), ...docs.flatMap((d) => d.split(/\n(?=\n)/)).filter((s) => s.length > 3 && s.length < 600)];
  const cut = (s) => {
    const c = Array.from(s);
    const a = int(c.length + 1);
    return c.slice(a, a + 1 + int(rnd() < 0.5 ? 12 : 120)).join("");
  };
  const token = () => (rnd() < 0.5 ? pick(words) : pick(chars));
  const many = (k, f) => Array.from({ length: k }, f).join("");
  const make = () => {
    const r = rnd();
    if (r < 0.25) return many(1 + int(24), token);
    if (r < 0.4) return many(1 + int(8), () => many(int(4), () => pick(["> ", ">", "- ", "* ", "1. ", "2. ", " ", "  ", "    ", "\t", "[^a]: ", "#", "```", "|"])) + many(int(6), token) + pick(["\n", "\n", "\n", "\n\n", "\r\n", "  \n", ""]));
    if (r < 0.6) return many(1 + int(4), () => cut(pick(pool)) + pick(["", "", " ", "\n", "\n\n"]));
    const c = Array.from(pick(pool));
    for (let k = 1 + int(8); k > 0; k--) {
      const at = int(c.length + 1);
      const q = rnd();
      if (q < 0.3) c.splice(at, 1 + int(4));
      else if (q < 0.8) c.splice(at, 0, ...token());
      else c.splice(at, 0, ...c.slice(int(c.length + 1)).slice(0, int(20)));
    }
    return c.join("");
  };
  write(Array.from({ length: Number(n) }, make));
}
