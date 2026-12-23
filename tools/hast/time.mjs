// Times the rehype half in both languages: node tools/hast/time.mjs PROOF_BINARY
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { caseOf, hastOf, raw_, rehype, root_ } from "./cases.mjs";
import { htmlSeeds, markdownFiles, markdownSeeds } from "./corpus.mjs";

const repeat = (unit, bytes) => [unit.repeat(Math.ceil(bytes / unit.length))];
const numbered = (make, count) => [Array.from({ length: count }, (_, i) => make(i)).join("")];
const markdown = (texts) => [texts.join("").length, () => texts.map((text) => hastOf(text))];
const html = (texts) => [texts.join("").length, () => texts.map((text) => root_([raw_(text)]))];
const sets = {
  "Markdown files, one in four": markdown(markdownFiles().filter((_, i) => i % 4 === 0)),
  "Markdown seeds": markdown(markdownSeeds()),
  "html5lib tests as raw HTML": html(htmlSeeds()),
  "plain table": html(repeat("<tr><td class=a>one &amp; two<td><b>three</b>\n", 500_000)),
  "<div> nested": html(repeat("<div>", 100_000)),
  "<x> nested, </y> repeated": html([`${"<x>".repeat(5000)}${"</y>".repeat(5000)}`]),
  "distinct <b>": html(numbered((i) => `<b id=${i}>`, 5000)),
  "distinct <b> across <p>": html(numbered((i) => `<p><b id=${i}>`, 700)),
  "one tag, many attributes": html([`<b ${numbered((i) => `a${i} `, 5000)}>`]),
  "<table> nested": html(repeat("<table>x", 40_000)),
  "<a><p> repeated": html(repeat("<a><p>", 30_000)),
  "<b></p> repeated": html(repeat("<b><p></b>x", 60_000)),
};
const directory = mkdtempSync(join(process.env.TMP_HAST ?? tmpdir(), "hast-"));
for (const [name, [bytes, make]] of Object.entries(sets)) {
  const file = join(directory, "cases");
  writeFileSync(file, make().map((tree) => caseOf(tree)).join(""));
  let node = Infinity;
  let threw = "";
  for (let i = 0; i < 5; i++) {
    const trees = make();
    const from = performance.now();
    for (const tree of trees) {
      try {
        rehype(tree);
      } catch (error) {
        threw = ` (threw ${String(error.message).slice(0, 40)})`;
      }
    }
    node = Math.min(node, performance.now() - from);
  }
  const { stdout } = spawnSync(process.argv[2], ["time", file], { encoding: "utf8" });
  const blood = Number(/in (\d+) us/.exec(stdout)?.[1]) / 1000;
  const per = (ms) => `${((ms / bytes) * 1e6).toFixed(1)} ms/MB`;
  console.log(`${name}: ${bytes} bytes, Node ${node.toFixed(1)} ms (${per(node)})${threw}, Blood ${blood.toFixed(1)} ms (${per(blood)})`);
}
rmSync(directory, { recursive: true, force: true });
