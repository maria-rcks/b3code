// Runs the web chat's real Markdown processors, up to their rehype plugins, over a corpus.
// node oracle.mjs <t3code> <corpus> <out> <modes> [from] [count]
// Both files hold records of `<byte length>\n<bytes>`; the output has one per document and mode, in the
// format of `dump` in main.blood. `error` stands for a document the JavaScript pipeline throws on.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const [root, corpusFile, outFile, modesArg, from = "0", count = "1e12"] = process.argv.slice(2);
const shared = `${root}/packages/shared`;
const require = createRequire(`${shared}/package.json`);
const load = async (name) => (await import(pathToFileURL(require.resolve(name)).href)).default;
const { unified } = await import(pathToFileURL(require.resolve("unified")).href);
const remarkParse = await load("remark-parse");
const remarkRehype = await load("remark-rehype");
const p = await import(`${shared}/src/markdownPipeline.ts`);
const plan = await import(`${shared}/src/proposedPlanText.ts`);
const codex = await import(`${shared}/src/codexMarkdownDirectives.ts`);

const user = [p.CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS, p.CHAT_USER_MARKDOWN_REMARK_PLUGINS];
const chat = (lists, insights) => {
  const u = unified().use(remarkParse).use(insights ? [p.remarkAssistantInsights] : []);
  for (const l of lists) u.use(process.env.NOPATHS ? l.filter((x) => x.name !== "remarkLinkAbsoluteFilePaths") : l);
  return u.use(remarkRehype, { allowDangerousHtml: true }).freeze();
};
// The same syntax without the plugins that change the tree.
const syntaxOnly = (lists) => {
  const u = unified().use(remarkParse);
  for (const entry of lists.flat()) {
    const [plugin, ...options] = Array.isArray(entry) ? entry : [entry];
    u.use(function (...args) { plugin.call(this, ...args); }, ...options);
  }
  return u.use(remarkRehype, { allowDangerousHtml: true }).freeze();
};
const processors = {
  g: syntaxOnly([p.CHAT_MARKDOWN_REMARK_PLUGINS]),
  a: chat([p.CHAT_MARKDOWN_REMARK_PLUGINS]),
  b: chat([p.CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS]),
  i: chat([p.CHAT_MARKDOWN_REMARK_PLUGINS], true),
  j: chat([p.CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS], true),
  u: chat(user),
};
const str = (s) => `${Buffer.byteLength(s)}:${s}`;
const value = (v) =>
  typeof v === "string" ? `S${str(v)}` : typeof v === "boolean" ? `B${v ? 1 : 0}` : typeof v === "number" ? `N${v};`
    : Array.isArray(v) ? `L${v.length};${v.map((x) => str(String(x))).join("")}` : `?${typeof v}`;
const dump = (n) => {
  if (n.type === "text") return `T${str(n.value)}`;
  if (n.type === "raw") return `H${str(n.value)}`;
  const kids = n.children.map(dump).join("");
  if (n.type === "root") return `R(${kids})`;
  return `E${str(n.tagName)}{${Object.entries(n.properties).map(([k, v]) => str(k) + value(v)).join("")}}(${kids})`;
};
const point = (x) => (x ? `${x.offset},${x.line}` : "-");
const mdast = (n, d = 0) => {
  const { type, children, position, data, ...rest } = n;
  return `${" ".repeat(d)}${type} ${point(position?.start)} ${point(position?.end)} ${JSON.stringify(rest)}${data ? JSON.stringify(data) : ""}\n${(children ?? []).map((c) => mdast(c, d + 1)).join("")}`;
};
export const run = (mode, text) => {
  try {
    if (mode === "p") return `${plan.proposedPlanTitle(text) ?? "\0"}\n${plan.stripDisplayedPlanMarkdown(text)}`;
    if (mode === "c") return codex.renderCodexInlineDirectivesAsMarkdown(text);
    if (mode === "e") return p.decodeMarkdownLinkEscapes(text);
    if (mode === "m") return mdast(processors.g.parse(text));
    const u = processors[mode];
    return dump(u.runSync(u.parse(text), text));
  } catch (error) {
    if (process.env.THROW) throw error;
    return "error";
  }
};
export const records = (file) => {
  const b = readFileSync(file);
  const out = [];
  for (let i = 0; i < b.length; ) {
    const e = b.indexOf(10, i);
    const n = Number(b.toString("latin1", i, e));
    out.push(b.toString("utf8", e + 1, e + 1 + n));
    i = e + 1 + n;
  }
  return out;
};
if (corpusFile && outFile === "-") {
  // Only the time.
  const docs = records(corpusFile);
  for (let round = 0; round < 2; round++) for (const m of modesArg) {
    const t = performance.now();
    let n = 0;
    for (const d of docs) { const u = processors[m]; try { n += u.runSync(u.parse(d), d).children.length; } catch {} }
    console.log(`node ${m} round ${round}: ${(performance.now() - t).toFixed(0)} ms, ${n} blocks`);
  }
} else if (corpusFile) {
  const docs = records(corpusFile).slice(Number(from), Number(from) + Number(count));
  const parts = [];
  for (const d of docs) for (const m of modesArg) {
    const s = run(m, d);
    parts.push(Buffer.from(`${Buffer.byteLength(s)}\n`), Buffer.from(s));
  }
  writeFileSync(outFile, Buffer.concat(parts));
}
