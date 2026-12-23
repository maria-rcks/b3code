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
  // Documents around one plugin's business each, with random text where it does not matter.
  const some = (...l) => pick(l);
  const bit = () => some("", "a", "b c", "*x*", "**y** z", "`k`", "é中", "[l](m)", "![i](j.png)", "http://a.b", token(), cut(pick(pool)).slice(0, 30).toWellFormed());
  const ws = () => some("", "", " ", "  ", "   ", "    ", "     ", "\t", " \t", "\t\t", "      ");
  const mark = () => some("- ", "* ", "1. ", "3. ", "10) ", "> ", ">", "-\t", "> > ", "- - ", "+   ", "- [ ] ", "[^a]: ");
  const lines = (k, f) => many(1 + int(k), () => f() + some("\n", "\n", "\n", "\n\n", "\r\n", "\r", "  \n", "\\\n"));
  const ruler = (t) => { const q = some("", "`"); return `${some("", "", " ", "   ", "    ")}${q}${t ? `★ Insight${some(" ", "\t", "  ", "")}` : ""}${"─".repeat(some(2, 3, 5, 9))}${some(q, q, q, "`", "")}${some("", "", " ", "\t", "x")}`; };
  const url = () => some("http://", "https://", "HTTP://", "www.", "http://a.b") + some("a.b", "a.b/c_", "中.b", "x.y/(z", "q.w?e=r&amp;", "a_b.c", "") + some("", "。", "，", "）、", "！http://c.d，", "؟", "〜", "_", "~", "**", ".）") + bit();
  const attrs = () => `{${many(int(5), () => some("path=\"/tmp/a b.ts\" ", "path='C:\\a\\.b' ", "path=x/y#1?.md ", "path=\"file:///a%20b.md\" ", "path=\"//s/h/c\" ", "path=\"a:b/c\" ", "line_range_start=\"4\" ", "line_range_start=0x1F ", "line_range_start=-1 ", "line_range_start=\"1e2\" ", "prompt=\"Do &amp; it\" ", "prompt=\" \" ", ".c ", "#d ", ".e", "7=8 ", "k ", "skill_name=\"artifact-template-x\" ", "skill_directory=\"/a/b\" ", "skill_directory=\"\\\\\\\\h\\\\s\" ", "display_name=\" X \" ", "artifact_kind=\"email\" ", "gallery_kind=\"imagegen\" ", token()))}${some("}", "}", "}", "")}`;
  const card = () => `::artifact-template${some("", "", "[l *m*]")}{skill_name="artifact-template-x" skill_directory="${some("/a/b", "C:/x", "//h/s", "rel")}" display_name="${some("X y", "&lt;z&gt;", " ")}" artifact_kind="${some("site", "slack", "nope")}"${some("", ' gallery_kind="product-design"', ' gallery_kind="x"')}}${ws()}`;
  const features = [
    () => lines(3, bit) + lines(6, () => some(ruler(true), ruler(false), ws() + bit(), mark() + bit(), "```", ruler(true), ruler(false))),
    () => lines(5, () => `${some("> ", ">", "> ", "- > ")}${some("[!NOTE]", "[!tip]", "[!Warning] x", "[!CAUTION]\\", "[!NO]", bit())}${some("", "", bit())}`),
    () => lines(3, () => bit() + some(":codex-file-citation", ":codex-followup", ":codex-followup[Do *it*]", ":codex-followup[# a]", "[z:codex-file-citation", ":codex-followup[- [x] - -]") + attrs() + some("", "]", "](u)") + bit()),
    () => lines(4, () => some(bit(), card(), mark() + card(), "::artifact-template" + attrs())),
    () => lines(7, () => ws() + some("", mark(), mark() + ws()) + ws() + bit()),
    () => lines(3, () => some("", mark(), "| ", "# ") + bit() + some("", "**", "*", "~~", "_", "[") + url() + some("", "**", "*", "~~", "_", "]") + bit()),
    () => lines(5, () => some(bit(), "![a](b.png)", "![a](b.png) ![c][a]", "[![a](b)](c)", "**cap**:", "![a](b.png)  ", " ![x](y) t")) + some("", "\n[a]: z\n"),
    () => lines(5, () => `${some("- ", "1. ", "* ", "> - ", "-\t", "  2) ")}${some("     ", "\t\t", "      ", "    \t")}${bit()}${some("", "\n\n       ", "\n      ")}${bit()} ${some("", "[t][a]", "[a]")}`) + some("", "\n[a]: z\n"),
    () => lines(4, () => some("| a | b |", "|:-|-|", "a|b", "|-|:-:|", `| ${bit()} | ${bit()} |`, "| `x\\|y` \\| |", bit(), "|", "> |-|-|")),
    () => lines(4, () => some(bit(), `[^${some("a", "b", "A")}]${bit()}`, `[^a]: ${bit()}`, "[^b]:\n    " + bit(), "    " + bit(), `![^a]${bit()}`)),
    () => lines(4, () => some("<a>", "</a>", "<a href='x'>", "<b>", "<script>", "</script>", "<!-- a", "-->", "<a/>", bit()) + bit() + some("", "<a>", "</a>", "<a>x</a>")),
    () => `${some("", "\ufeff")}${lines(5, () => ws() + some("C:\\a\\.b\\*c*", "[x](C:\\a\\.b)", "D:/q\\_r", "[a]: \\\\h\\.s", "`C:\\x`", "[y](c:%5Cz)", "```js  title=\"x\" ", "# T", bit(), "[a]") + bit())}`,
  ];
  features.push(
    () => some("", "\ufeff", "\n") + lines(5, () => some("<!-- c", "<!-- d -->", "<!-- e --> f", "-->", "#", "##  ", "", "# T #", "## Summary", "summary\n---", "Title\n===", "[a]: b\nT\n===", ws() + "# " + bit(), "> # q", "1 0 2", bit())),
    () => some("C:\\", "\\\\h\\", "a/", "<", "/x", "") + many(3, () => some("&amp;", "\\*", "\\.", "&#32;", " ", "(", ")", ">", "%20", "\\", "\n", "é", token())),
  );
  features.push(
    () => { const l = () => many(1 + int(4), () => some("ß", "SS", "ss", "ẞ", "İ", "i", "i̇", "Σ", "σ", "ς", "ŉ", "ʼn", "ﬁ", "FI", "K", "k", "ǆ", "ǅ", " ", "a", "'", "ⅷ", "ΐ", "𐐨", "𐐀", "Ა", "ა")); const a = l(); return lines(4, () => some(`[${a}]`, `[${l()}]`, `[^${a}] `, `[x][${l()}]`)) + `\n[${some(a, l())}]: /u\n[^${a}]: n\n`; },
    () => lines(4, () => some("", "(", "[", "\"", "x", "`", "<a>") + some("/tmp/", "/Users/me/", "/api/", "/", "/home/a b/", "/tmp/...", "/tmp/a/…/") + some("a.ts", "Makefile", "b", "c d.md", "é.中文", "x.y.z", "a%20b.md", "p.ts#L4", "p.ts#L0", "p?q.ts#L1-L2", "q.ts:3-9", "r:12:4", "[s].tsx", "(t).x)", "....", "a.ts...") + some("", ".", ",", ")", ")]", "。", "?!", "/", "</a>", "\"", "/...")),
    () => lines(2, () => `:codex-file-citation{path="${some("", "/", "./", "~/", "../", "a/", "é/", "a b/", "/etc/", "x\\", "a\\b\\", " ")}${some("a", "a.b", "a b", "Makefile", "a.b:3", "a@b.c", "a/", "...", "x/.../y", "a:b", "é.中", "a.b ", "$x.(y)", "a,b.c", "<a.b>", "1.2")}"}`),
  );
  const make = () => {
    const r = rnd() * 1.6;
    if (r > 1) return pick(features)();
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
