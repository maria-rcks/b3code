// node find-cases.mjs <count> <seed> [files] > cases.jsonl, from apps/server of a T3 Code checkout: cases
// for the text thread find searches, answered by packages/shared. `files` adds every Markdown file of the
// checkout.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
const shared = (name) => import(pathToFileURL(path.resolve(`../../packages/shared/src/${name}.ts`)).href);
const { searchableMessageSegments, searchablePlanSegments } = await shared("threadFindText");
const { upgradeLegacyContextMessage } = await shared("composerContextLegacy");
const { countThreadSearchOccurrences } = await shared("threadSearch");
const L = await shared("markdownLinks"), F = await shared("fileLinks"), { mediaKindFromPath } = await shared("mediaPreview");

let seed = Number(process.argv[3] ?? 1);
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (list) => list[random(list.length)];
const some = (list, n, join = "") => Array.from({ length: 1 + random(n) }, () => pick(list)).join(join);
const PATHS = ["src/a.ts", "./src/a.ts", "../lib/b/a.ts:12", "/home/u/app/src/a.ts", "/home/u/app/src/a.ts:4:2", "/tmp/x y/b.md", "~/notes/a.md", "C:\\Users\\me\\a.ts", "C:/Users/me/a.ts#L4-L9", "\\\\srv\\share\\a.txt", "//srv/share/a.txt", "file:///home/u/a%20b.md#L3",
  "file://host/share/a.txt", "file:///C:/w/a.ts", "sandbox:/mnt/data/a.csv", "sandbox:/mnt/.../a.csv", "docs/", "docs/a/", "Makefile", "a/Dockerfile", "Makefile:3", "README", "I/W217:220", "example.com/a.ts", "example.com:80", "localhost:3000", "allocator.cc:217", "1.2.3", "v/1.2.3", "a.b/c.d:1-9", "/api/users.json",
  "/usr/bin/node server.js", "/Users/me/My Docs/a - b.md", "/usr/bin/python3 -m venv", "線性代數/考試.pdf", "a/…/b.ts", "a/.../b.ts", "(group)/[id]/+page.svelte", "@scope/pkg/a.ts", "me@example.com", "#a", "mailto:x@y.z", "https://x.y/a.ts", "a%20b.ts", "a%zz.ts", "/tmp/a.ts:0", "/tmp/a.ts#L0", "src\\win\\a.ts", "e\u0301/a.ts", "é/a.ts", "a.ts:123456789012345", "/home/u/app/logo.png", "movie.mp4", "chart.dat", "<a b.ts>", " a.ts ", "src/a.ts#L4C2", "src/a#b.ts#L4", "src/b/a.ts?x#L2"];
const LINES = ["# Title", "## Sub `src/a.ts`", "- item", "- [ ] task $fix", "1. one", "2) two", "> quote", ">> deep", "    code", "\tcode", "```ts", "```", "~~~", "---", "***", "| a | b |", "| - | - |", "| `src/a.ts` | $fix |", "[^1]: note", "[ref]: https://x.y/a \"t\"", "<details><summary>Sum</summary>", "</details>", "<div>", "</div>", "<!-- c -->", "* * *", "Setext", "===", "", "", "",
  "-     padded", "1.      padded `src/a.ts`", "★ Insight ─────", "`★ Insight ─────`", "─────", "`─────`", "[!NOTE]", "> [!NOTE]", "::artifact-template{artifact_kind=document display_name=\"Doc T\" skill_directory=/s skill_name=artifact-template-x}"];
const WORDS = ["word", "Sidebar", "**bold**", "*em*", "~~gone~~", "~one~", "`code`", "`` a`b ``", "$fix", "$5k", "$side-bar", "€fix", "a$fix", "$fix,", "&amp;", "&#42;", "\\*", "<b>raw</b>", "<br>", "<img src=\"/tmp/a.dat\">", "<a href=\"src/a.ts\">x</a>", "<a>", "https://x.y/a_b_", "www.x.y", "[^1]", "[ref]", "[ref][]", "日本語。", "**日本。**語", "👩‍👩‍👧", "é", "İΣς", "  ", "\n", "\\\n", "  \n", ":codex-file-citation[x]{path=\"src/a.ts\" line_range_start=3}", ":codex-followup[Do it]{prompt=\"p\"}",
  "[Assistant quote](t3-citation://v1/a/b/c?text=quoted%20x&start=1&end=8&prefix=&suffix=&comment=look%20here)", "[Assistant quote](t3-citation://v1/a/b/c?text=q&start=1&end=2&prefix=&suffix=)", "[Assistant quote](t3-citation://v1/a/b?text=q)", "[@a](t3-context://v1/file/x_1)", "![i](t3-context://v1/image/x)", "[@a](t3-context://v1/File/x)"];
const word = () => { const k = random(6), p = pick(PATHS); return k === 0 ? `\`${p}\`` : k === 1 ? `[${pick([p, "label", "a.ts", `\`${p}\``, "a [b] c", ""])}](${pick([p, `<${p}>`, `${p} "t"`, `${p} (t)`])})` : k === 2 ? `![${pick(WORDS)}](${p})` : k === 3 && random(2) ? p : pick(WORDS); };
const inline = () => Array.from({ length: 1 + random(6) }, word).join(pick([" ", " ", ""]));
const doc = () => Array.from({ length: 1 + random(9) }, () => pick(["", "", "", "  ", "> ", "- ", "   ", "    "]) + (random(2) ? pick(LINES) : inline())).join(pick(["\n", "\n", "\n", "\n\n", "\r\n", "\r"]));
const BLOCKS = [
  "<terminal_context>\n- Terminal 1 line 4:\n  4 | npm test\n</terminal_context>", "<terminal_context>\n- Terminal 1 lines 4-9:\n  4 | a\n  5 | b\n\n- zsh line 2:\n  2 | x\n</terminal_context>", "<terminal_context>\n- bad:\n  x\n</terminal_context>", "<terminal_context>\n- zsh lines 9-2:\n  x\n</terminal_context>",
  "<element_context>\n- <Button> in page:\n  url: https://x.y\n  selector: #a\n  source: src/a.tsx:4:2\n  html:\n    <b>x</b>\n  styles:\n    color: red\n</element_context>", "<element_context>\n- div:\n  url: x\n</element_context>",
  "<preview_annotation>\nPreview annotation:\nId: 7\nPage: https://x.y/`a\nComment: fix *this*\n\nmore\nTargets: 2\nRequested visual changes:\n- color: red\n<element_context>\n- <A>:\n  url: u\n</element_context>\n</preview_annotation>", "<preview_annotation>\nComment: only\n</preview_annotation>",
  "<review_comment sectionId=\"s\" sectionTitle=\"T\" filePath=\"src/a&lt;b.ts\" startIndex=\"3\" endIndex=\"1\" rangeLabel=\"L1 to L3\">\nPlease\n```diff\n-a\n+</review_comment>\n```\n</review_comment>", "<review_comment filePath=\"a.ts\">\nx\n</review_comment>", "<review_comment sectionId=\"s\" filePath=\"d/a.ts\" startIndex=\"1\" endIndex=\"1\">\n````ts\n```\n</review_comment>\n````\n</review_comment>", "<review_comment sectionId=\"s\" filePath=\"a.ts\" startIndex=\"1\" endIndex=\"1\">open",
  "\u{fffc}", "@terminal-1:4", "@terminal-1:4-9", "x@terminal-1:4", "@zsh:2.", "@zsh:2.x", "\ue000" + "0\ue000", "text", "\n", "\n\n", " ", "```\n<terminal_context>\n```",
];
const legacy = () => Array.from({ length: 1 + random(7) }, () => pick(BLOCKS)).join(pick(["\n\n", "\n", "", " "]));
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const out = [];
const emit = (name, args, run) => {
  if (args.some((a) => lone.test(a))) return;
  let value;
  // Deep or malformed raw HTML makes the renderer itself throw.
  try { value = run(); } catch { return; }
  const line = JSON.stringify([name, args, value]);
  if (!/\\u[dD][89a-fA-F]/.test(line)) out.push(line);
};
const skills = [{ name: "fix", displayName: "Fix Things" }, { name: "side-bar" }];
const FOLDERS = ["", "/home/u/app", "C:\\Users\\me\\app", "\\\\srv\\share", "/"];
const texts = (t) => {
  const cwd = pick(FOLDERS), theme = pick(["", "dark", "light"]), known = [cwd || undefined, skills, theme || undefined];
  const context = random(2) === 1, streaming = random(3) === 0;
  emit("user", [t, String(context), cwd, theme], () => searchableMessageSegments({ role: "user", text: t, streaming: false, context: context ? { version: 1, records: [] } : undefined }, ...known));
  emit("assistant", [t, String(streaming), cwd, theme], () => searchableMessageSegments({ role: "assistant", text: t, streaming }, ...known));
  emit("plan", [t, "", cwd, theme], () => searchablePlanSegments(t, cwd || undefined, theme || undefined));
  emit("hrefs", [t], () => L.extractMarkdownLinkHrefs(t)), emit("spans", [t], () => L.extractInlineCodeSpans(t));
};
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" || e.name.startsWith(".git") ? [] : e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".md") ? [path.join(dir, e.name)] : []);
const found = process.argv[4] === "files" ? files("../..").map((f) => fs.readFileSync(f, "utf8")) : [];
found.forEach(texts);
for (let i = 0; i < Number(process.argv[2] ?? 1000); i++) {
  texts(doc());
  const old = legacy();
  emit("legacy", [old], () => upgradeLegacyContextMessage(old).text);
  const p = random(4) ? pick(PATHS) : some([...PATHS, "/", "\\", ":", "#", "L", "1", " ", "."], 3), cwd = pick(FOLDERS);
  const label = pick([p, p.replace(/^.*\//, ""), pick(PATHS), "`" + p + "`"]);
  emit("candidate", [p], () => L.inlineCodeFilePathCandidate(p));
  emit("resolve", [p, cwd], () => { const r = L.resolveMarkdownFileLink(p, cwd || undefined); return r && [r.position.path, r.position.line ?? 0, r.position.column ?? 0, r.position.endLine ?? 0]; });
  emit("names", [label, p], () => L.isMarkdownFileLinkLabel(label, p));
  emit("image", [p, cwd], () => L.shouldRenderMarkdownImageAsFileLink(L.classifyMarkdownImageSource(p, cwd || undefined), mediaKindFromPath(p)));
  const paths = Array.from({ length: 1 + random(5) }, () => pick(PATHS));
  emit("labels", paths, () => { const s = F.buildFileLinkParentSuffixByPath(paths); return paths.map((x) => F.fileLinkLabel(F.splitFilePathPosition(x), s)); });
  const t = some([...WORDS, "Σ", "ς", "σ", "İ", "i̇", "’", "'", "aa", "a", "ß", "𐐀", "𐐨"], 12), q = some(["a", "aa", "word", "σ", "Σ", "ς", "i", "İ", "'", "’", "𐐨", "ß", ""], 2);
  emit("count", [t, q], () => countThreadSearchOccurrences(t, q));
}
process.stdout.write(out.join("\n") + "\n");
