// Documents to compare: seeds from specs, tests and our own Markdown files, and random ones made
// from them. A document is `{ md, half }`, or `{ tree }` with nodes `["w", raw]`, `["t", text]`,
// `["c", comment]` and `["e", tag, properties, children]`.
//
// $CORPUS holds downloads: spec.json (CommonMark), gfm.txt (the GFM spec) and html5lib-tests/
// at a commit that still has tree-construction/.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { T3CODE } from "./packages.mjs";
import { caseOf, element_, hastOf, raw_, root_, text_ } from "./cases.mjs";

const CORPUS = process.env.CORPUS ?? join(homedir(), "corpus");

export function markdownSeeds() {
  const out = [];
  if (existsSync(join(CORPUS, "spec.json")))
    out.push(...JSON.parse(readFileSync(join(CORPUS, "spec.json"), "utf8")).map((e) => e.markdown));
  if (existsSync(join(CORPUS, "gfm.txt")))
    for (const [, body] of readFileSync(join(CORPUS, "gfm.txt"), "utf8").matchAll(
      /^`{32} example.*\n([\s\S]*?)^\.\n/gm,
    ))
      out.push(body.replaceAll("→", "\t"));
  // String literals of the tests that render Markdown.
  const tests = execFileSync(
    "git",
    ["-C", T3CODE, "grep", "-lE", "markdown|Markdown|<(img|picture|details|a) ", "--", "*.test.ts", "*.test.tsx"],
    { encoding: "utf8" },
  );
  for (const file of tests.trim().split("\n")) {
    const source = readFileSync(join(T3CODE, file), "utf8");
    for (const [literal] of source.matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
      const body = literal.slice(1, -1);
      if (!/[<*_`#[\]|~:\\]/.test(body)) continue;
      out.push(body.replace(/\\(n|t|r|.)/g, (_, c) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c));
    }
  }
  return [...new Set(out)].map((s) => s.toWellFormed());
}
export function markdownFiles() {
  return execFileSync("git", ["-C", T3CODE, "ls-files", "*.md"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((file) => readFileSync(join(T3CODE, file), "utf8").toWellFormed());
}
export function htmlSeeds() {
  const root = join(CORPUS, "html5lib-tests");
  if (!existsSync(join(root, "tree-construction"))) return [];
  const files = (name, end) =>
    readdirSync(join(root, name))
      .filter((file) => file.endsWith(end))
      .map((file) => readFileSync(join(root, name, file), "utf8"));
  const trees = files("tree-construction", ".dat").flatMap((text) =>
    [...text.matchAll(/^#data\n([\s\S]*?)\n#errors/gm)].map(([, data]) => data),
  );
  const tokens = files("tokenizer", ".test").flatMap((text) =>
    (JSON.parse(text).tests ?? []).map((test) =>
      test.doubleEscaped
        ? test.input.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        : test.input,
    ),
  );
  return [...new Set([...trees, ...tokens])].map((s) => s.toWellFormed());
}

const TAGS =
  "a a a b i em strong code font nobr small u s strike tt big p p div div span h1 h2 h3 ul ol li li dl dt dd blockquote pre hr br img img table table tr tr td td th tbody thead tfoot caption col colgroup select option optgroup svg svg math math title desc foreignObject mi mo mtext mglyph malignmark annotation-xml template template form input button textarea script style xmp iframe noembed noframes noscript plaintext object applet marquee ruby rb rt rp rtc picture source details summary section article video track param wbr area embed keygen image listing center address main nav body html head frameset frame meta link base basefont bgsound command x-y a.b a#c clippath lineargradient".split(
    " ",
  );
const ATTRIBUTES =
  "href src title class id name align width height style type value checked disabled colspan rowspan start open cite lang dir alt srcset media data-a data-foo-bar data-Alert data-standalone data-x- data--y data-1 viewbox xlink:href xml:lang xmlns xmlns:xlink definitionurl encoding color face size aria-label aria-describedby coords accept accept-charset hidden download onclick role headers itemprop item/ constructor __proto__ é = \" datacodemeta data-code-meta classname".split(
    " ",
  );
const VALUES = [
  "", "x", "a b", " a  b ", "1", "01", "1e3", " 7 ", "0x1F", "1px", "true", "hidden", "HIDDEN", "checkbox", "a,b, c", ",", "1,2,x",
  "https://e.x/a?b=c&d=e", "HTTP://E.x", "javascript:alert(1)", "C:\\a\\b.png", "C%3A/x.png", "file:///a", "FILE:///A b", "./a.png", "vscode://file/a/b:3", "VSCode://FILE/a", "cursor://file/x y", "vscode://u@file/a", "sandbox:/mnt/data/x.csv", "sandbox:C:/a", "sandbox:C:a", "sandbox:/", "sandbox://x/y", "sandbox:/%2Fx", "sandbox:/a%00", "sandbox:/a%ZZ", "sandbox:/.../a", "sandbox:/a/...:3", "sandbox:/a/…:3:4", "sandbox:/a/..../b?...#x", "sandbox:/a%0Ab", "sandbox:/a?b", "sandbox:%2Fa", " C:/x", "c:%5Cx", "%43:/x", "C:%ZZ", "%ff:/", "vscode://file:80/a", "vscode://file/", "vscode-insiders://file/a%20b?q#h", "vs\ncode://file/a b", " vscode://file/a b", "vscode:/file/a", "vscode:///a", "cursor://FILE/a/../b\\c", "vscode://file/é", "vscodium://:p@file/x", "x:y/z", "http:x", "HTTPS:", "mailto", "?a:b", "#a:b", "SANDBOX:/mnt/a", "sandbox:x", "t3-thread://v1/x", "mailto:a@b",
  "(prefers-color-scheme: dark)", "( PREFERS-color-scheme:light )", "a.png 1x, b.png 2x", ",a.png,, 2x", "language-js", "language-", "math-inline", "sr-only x", "text/html", "Application/XHTML+xml", "&amp;", "&lt=", "&ltx", "&copy", "&#x41;", "&#0;", "&#128;", "é漢😀", "a\u00a0b", "a\nb", "a\r\nb", "\0",
];
const ENTITIES =
  "&amp; &amp &lt; &lt &gt &nbsp; &copy &copy; &notit; &notin; &not &NotEqualTilde; &acE; &foo; &foo & &# &#; &#x; &#x &#65; &#65 &#x41 &#x1F600; &#xD800; &#x110000; &#99999999999999999999; &#150; &#13; &#0; &#10; &CounterClockwiseContourIntegral; &CounterClockwiseContourIntegral &ampx &am &hearts;;".split(
    " ",
  );
const TEXTS = ["x", " ", "\n", "\n\n", "  \n", "\t", "a b", "\0", "\r\n", "\r", "é", "漢字", "😀", "e\u0301", "\f", "\u00a0", "word word", "-", ">", "]", "'", '"', "/", "="];
const MARKDOWN = ["**", "*", "_", "`", "```\n", "```js\n", "# ", "- ", "1. ", "> ", "    ", "[", "](x)", "](/a/b.ts:1)", "![", "](y.png)", "| a | b |\n|---|---|\n| ", " | ", "~~", "[^1]", "[^1]: n\n", "\\", "https://e.x/a", "<https://e.x>", "- [ ] ", "---\n", "> [!NOTE]\n> ", "★ Insight ─────\n", "─────\n", "/home/a/b.ts", ":", "  \n"];

/** mulberry32 */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { next, below, pick: (list) => list[below(list.length)] };
}

/** Links that a URL parser has to agree on. */
function editorLink(r) {
  let out = r.pick(["vscode://file/", "vscode://file/", "cursor://file", "VSCode-Insiders://file/", "vscodium:", " vscode://", "vscode://FILE/", "sandbox:/"]);
  for (let i = r.below(8); i > 0; i--)
    out += r.pick(["a", "/", "//", "..", ".", "/../", "/./", "%2e", "%20", "%zz", " ", "?", "#", "é", "漢", "😀", "\\", "@", ":", ":80", "|", "^", "{", "`", "<", "[", "~", "'", "\t", "\n", "\0", "\u007f", "\u00a0", "C:", "&amp;", "..."]);
  return out;
}

function attribute(r) {
  if (r.next() < 0.03) return `href="${editorLink(r)}"`;
  const name = r.pick(ATTRIBUTES);
  const value = r.next() < 0.9 ? r.pick(VALUES) : r.pick(TEXTS) + r.pick(ENTITIES);
  const cased = r.next() < 0.1 ? name.toUpperCase() : name;
  switch (r.below(7)) {
    case 0: return cased;
    case 1: return `${cased}=${value}`;
    case 2: return `${cased}='${value}'`;
    case 3: return `${cased} = "${value}"`;
    case 4: return `${cased}="${value}"${r.pick(["", "x", "/", '"'])}`;
    default: return `${cased}="${value}"`;
  }
}
export function htmlToken(r, tags = TAGS) {
  const n = r.next();
  if (n < 0.45) {
    const tag = r.next() < 0.05 ? r.pick(tags).toUpperCase() : r.pick(tags);
    let attributes = "";
    while (r.next() < 0.3) attributes += r.pick([" ", " ", " ", "\n", "/", ""]) + attribute(r);
    return `<${tag}${attributes}${r.pick(["", "", "", "", "/", " /", " "])}>`;
  }
  if (n < 0.7) return `</${r.pick(tags)}${r.pick(["", "", "", " ", " x=y", "/"])}>`;
  if (n < 0.88) return r.pick(TEXTS);
  if (n < 0.94) return r.pick(ENTITIES);
  return r.pick([
    "<!-- c -->", "<!--", "-->", "<!-->", "<!--->", "<!-- a--!>", "<!-- <!-- x -->", "<!---", "--", "<![CDATA[", "]]>", "<![CDATA[x]]>", "<!DOCTYPE html>", "<!doctype", "<!doctype x PUBLIC 'a' \"b\">", "<!x>", "<?php x ?>", "</>", "</ x>", "<", "</", "<!", "<a", "<a href='", "<b x=\"", "<!-- \0 -->", "<script><!--<script>", "</script>-->", "< a>", "<!-", "<![CDA",
  ]);
}
/** Few different tags meet each other more often. */
function html(r) {
  const some = r.next() < 0.6 ? Array.from({ length: 2 + r.below(5) }, () => r.pick(TAGS)) : TAGS;
  let out = "";
  for (let i = 1 + r.below(r.next() < 0.2 ? 40 : 12); i > 0; i--) out += htmlToken(r, some);
  return out;
}
function mutate(r, seed, other) {
  let s = seed;
  for (let i = 1 + r.below(4); i > 0; i--) {
    const at = r.below(s.length + 1);
    const to = Math.min(s.length, at + r.below(12));
    switch (r.below(6)) {
      case 0: s = s.slice(0, at) + s.slice(to); break;
      case 1: s = s.slice(0, at) + s.slice(at, to) + s.slice(at); break;
      case 2: { const from = r.below(other.length + 1); s = s.slice(0, at) + other.slice(from, from + r.below(60)) + s.slice(at); break; }
      case 3: s = s.slice(0, at) + r.pick(MARKDOWN) + s.slice(at); break;
      default: s = s.slice(0, at) + htmlToken(r) + s.slice(at);
    }
  }
  return s.toWellFormed();
}
/** Cuts raw HTML into nodes, with elements and text from Markdown between them. */
function nodes(r, source, depth = 0) {
  const out = [];
  let rest = source;
  while (rest) {
    const n = r.next() < 0.3 ? rest.length : 1 + r.below(rest.length);
    out.push(["w", rest.slice(0, n).toWellFormed()]);
    rest = rest.slice(n);
    while (r.next() < 0.45) {
      if (r.next() < 0.4) out.push(["t", r.pick(TEXTS) + (r.next() < 0.3 ? r.pick(TEXTS) : "")]);
      else if (r.next() < 0.05) out.push(["c", "k"]);
      else {
        const properties = {};
        while (r.next() < 0.25)
          Object.assign(properties, r.pick([{ href: "x" }, { className: ["a", "b"] }, { checked: true, disabled: true }, { dataInlineCode: "" }, { start: 3 }, { align: "left" }, { src: "a.png", alt: "", title: "t" }, { dataFootnoteRef: true }, { id: "q" }, { dataCodeMeta: "x y" }, { type: "checkbox" }, { ariaDescribedBy: ["footnote-label"] }, { checked: false }]));
        const inner = r.next() < 0.6 && depth < 4 ? (rest && r.next() < 0.5 ? ((n) => { const part = rest.slice(0, n); rest = rest.slice(n); return part; })(1 + r.below(rest.length)) : html(r).slice(0, 40)) : "";
        out.push(["e", r.pick(r.next() < 0.7 ? "p em strong a code pre li ul ol blockquote h1 table thead tbody tr td th img br hr del input sup section span div".split(" ") : TAGS), properties, inner ? nodes(r, inner, depth + 1) : []]);
      }
    }
  }
  return out;
}

export function randomDocument(r, md, tags) {
  const n = r.next();
  if (n < 0.2) return { tree: [["w", html(r).toWellFormed()]] };
  if (n < 0.45) return { tree: nodes(r, html(r)) };
  if (n < 0.55 && tags.length) return { tree: nodes(r, mutate(r, r.pick(tags), r.pick(tags))) };
  const half = r.below(4);
  if (n < 0.65 && tags.length) return { md: mutate(r, r.pick(tags), r.pick(md)), half };
  if (n < 0.9) return { md: mutate(r, r.pick(md), r.pick(md)), half };
  let out = "";
  for (let i = 1 + r.below(20); i > 0; i--)
    out += r.next() < 0.5 ? r.pick(MARKDOWN) : r.next() < 0.5 ? r.pick(TEXTS) : htmlToken(r);
  return { md: out.toWellFormed(), half };
}

const build = ([kind, a, properties, children]) =>
  kind === "w" ? raw_(a)
  : kind === "t" ? text_(a)
  : kind === "c" ? { type: "comment", value: a }
  : element_(a, structuredClone(properties), children.map(build));
export function encode(document) {
  return caseOf(document.tree ? root_(document.tree.map(build)) : hastOf(document.md, document.half ?? 0));
}
