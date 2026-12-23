// The JavaScript side of the proof: runs the real plugins and writes cases for `hastproof`.
import { join } from "node:path";
import { SHARED, load, loadFile } from "./packages.mjs";

const { unified } = await load("unified");
const { default: remarkParse } = await load("remark-parse");
const { default: remarkRehype } = await load("remark-rehype");
export const pipeline = await loadFile(join(SHARED, "markdownPipeline.ts"));

const [placeholders, raw, ...rest] = pipeline.CHAT_MARKDOWN_REHYPE_PLUGINS;
const first = unified().use([placeholders, raw]).freeze();
const last = unified().use(rest).freeze();

/** The four assistant processors of threadFindText.ts, up to the rehype plugins. */
export const remarkHalves = [false, true].flatMap((breaks) =>
  [false, true].map((insights) =>
    unified()
      .use(remarkParse)
      .use(insights ? [pipeline.remarkAssistantInsights] : [])
      .use(
        breaks
          ? pipeline.CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS
          : pipeline.CHAT_MARKDOWN_REMARK_PLUGINS,
      )
      .use(remarkRehype, { allowDangerousHtml: true })
      .freeze(),
  ),
);

export function hastOf(markdown, half = 0) {
  const processor = remarkHalves[half];
  return processor.runSync(processor.parse(markdown), markdown);
}

const text = (s) => `${Buffer.byteLength(s)}:${s}`;
function value(v) {
  if (typeof v === "string") return `s${text(v)}`;
  if (typeof v === "boolean") return v ? "b1" : "b0";
  if (typeof v === "number") return `n${text(String(v))}`;
  if (Array.isArray(v)) return `l${v.length};${v.map((item) => text(String(item))).join("")}`;
  throw new Error(`property value ${JSON.stringify(v)}`);
}
export function write(node, sorted = false) {
  switch (node.type) {
    case "text":
      return `t${text(node.value)}`;
    case "raw":
      return `w${text(node.value)}`;
    case "comment":
      return `c${text(node.value)}`;
    case "doctype":
      return `d${text("")}`;
    case "root":
      return `r${node.children.length};${node.children.map((c) => write(c, sorted)).join("")}`;
    case "element": {
      let entries = Object.entries(node.properties ?? {}).filter(([, v]) => v !== null && v !== undefined);
      if (sorted) entries = entries.sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      const props = entries.map(([name, v]) => text(name) + value(v)).join("");
      return `e${text(node.tagName)}${entries.length};${props}${node.children.length};${node.children.map((c) => write(c, sorted)).join("")}`;
    }
    default:
      throw new Error(`node type ${node.type}`);
  }
}

/** What the JavaScript throws, with one document each. The port has to come through, and no more. */
export const throws = new Map();
export const counts = { thrown: 0 };
/** One case for a tree straight from remark-rehype. The plugins change `tree`. */
export function caseOf(tree) {
  const input = write(tree);
  let after;
  let clean;
  try {
    const parsed = first.runSync(tree);
    after = write(parsed, true);
    clean = write(last.runSync(parsed));
  } catch (error) {
    const reason = String(error.message).slice(0, 80);
    counts.thrown++;
    throws.set(reason, input.slice(0, 300));
    return text(input) + text("!") + text("!");
  }
  return text(input) + text(after) + text(clean);
}

// Raw nodes from Markdown always have a position, and without one parse5 loses their last text.
let offset = 0;
const position = () => ({
  start: { line: 1, column: 1, offset },
  end: { line: 1, column: 1, offset: (offset += 1) },
});
export const raw_ = (value) => ({ type: "raw", value, position: position() });
export const text_ = (value) => ({ type: "text", value, position: position() });
export const element_ = (tagName, properties, children) => ({
  type: "element",
  tagName,
  properties,
  children,
  position: position(),
});
export const root_ = (children) => ({ type: "root", children, position: position() });

const both = unified().use(pipeline.CHAT_MARKDOWN_REHYPE_PLUGINS).freeze();
export const rehype = (tree) => both.runSync(tree);
