// Proves pkg/hast against the JavaScript it ports.
//   node tools/hast/check.mjs PROOF_BINARY seeds              specs, tests, html5lib, *.md
//   node tools/hast/check.mjs PROOF_BINARY random COUNT SEED  that many random documents
// Prints each mismatch as the smallest document that still shows it.
import { fork, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { counts, throws } from "./cases.mjs";
import { encode, htmlSeeds, markdownFiles, markdownSeeds, random, randomDocument } from "./corpus.mjs";

const [, , proof, what, count = "0", seed = "1", part] = process.argv;
const WORKERS = 5;
const directory = mkdtempSync(join(process.env.TMP_HAST ?? tmpdir(), "hast-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

/** Indexes of the documents that differ, or that stop the program. */
function mismatches(documents) {
  const file = join(directory, "cases");
  writeFileSync(file, documents.map(encode).join(""));
  const { stdout, status, stderr } = spawnSync(proof, ["check", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (status !== 0 && status !== 1 || !stdout.includes(" cases, ")) {
    if (documents.length === 1) return [0];
    const half = documents.length >> 1;
    return [...mismatches(documents.slice(0, half)), ...mismatches(documents.slice(half)).map((i) => i + half)];
  }
  if (stderr) console.error(stderr);
  return [...stdout.matchAll(/^mismatch \S+ (\d+)/gm)].map(([, i]) => Number(i));
}

function* smallerTexts(s) {
  for (let size = s.length >> 1; size >= 1; size >>= 1)
    for (let at = 0; at < s.length; at += size) yield (s.slice(0, at) + s.slice(at + size)).toWellFormed();
}
function* smallerTrees(tree) {
  for (let i = 0; i < tree.length; i++) {
    const [before, node, after] = [tree.slice(0, i), tree[i], tree.slice(i + 1)];
    yield [...before, ...after];
    if (node[0] === "e") {
      yield [...before, ...node[3], ...after];
      if (Object.keys(node[2]).length) yield [...before, ["e", node[1], {}, node[3]], ...after];
      for (const inner of smallerTrees(node[3])) yield [...before, ["e", node[1], node[2], inner], ...after];
    } else {
      if (after[0]?.[0] === "w" && node[0] === "w") yield [...before, ["w", node[1] + after[0][1]], ...after.slice(1)];
      for (const s of smallerTexts(node[1])) if (s) yield [...before, [node[0], s], ...after];
    }
  }
}
function shrink(document) {
  let best = document;
  for (;;) {
    const candidates = best.tree
      ? [...smallerTrees(best.tree)].map((tree) => ({ tree }))
      : [...(best.half ? [{ md: best.md, half: 0 }] : []), ...[...smallerTexts(best.md)].map((md) => ({ md, half: best.half }))];
    let found;
    for (let at = 0; at < candidates.length && !found; at += 400) {
      const group = candidates.slice(at, at + 400);
      const bad = mismatches(group);
      if (bad.length) found = group[bad[0]];
    }
    if (!found) return best;
    best = found;
  }
}
function report(documents, bad) {
  const seen = new Set();
  for (const i of bad.slice(0, 12)) {
    const text = JSON.stringify(shrink(documents[i]));
    if (seen.has(text)) continue;
    seen.add(text);
    console.log(`mismatch ${text}`);
  }
}

if (what === "seeds") {
  const md = markdownSeeds();
  const files = markdownFiles();
  const tags = htmlSeeds();
  const documents = [
    ...md.flatMap((text) => [0, 1, 2, 3].map((half) => ({ md: text, half }))),
    ...md.map((text) => ({ tree: [["w", text]] })),
    ...files.map((text, i) => ({ md: text, half: i % 4 })),
    ...tags.flatMap((text) => [{ tree: [["w", text]] }, { md: text, half: 0 }]),
  ];
  console.log(`${md.length} Markdown seeds, ${files.length} files, ${tags.length} html5lib tests`);
  let total = 0;
  for (let at = 0; at < documents.length; at += 4000) {
    const group = documents.slice(at, at + 4000);
    const bad = mismatches(group);
    total += bad.length;
    report(group, bad);
  }
  console.log(`${documents.length} documents, ${total} mismatches, ${counts.thrown} the JavaScript throws on`);
  for (const [reason, tree] of throws) console.log(`threw: ${reason} ${JSON.stringify(tree.slice(0, 120))}`);
} else if (what === "random" && part === undefined) {
  const each = Math.ceil(Number(count) / WORKERS);
  const results = await Promise.all(
    Array.from({ length: WORKERS }, (_, i) => new Promise((resolve) => {
      let result = { documents: 0, bad: 0, thrown: 0 };
      fork(import.meta.filename, [proof, "random", String(each), String(Number(seed) * 1000 + i), "part"])
        .on("message", (message) => (result = message))
        .on("exit", () => resolve(result));
    })),
  );
  const sum = (key) => results.reduce((n, result) => n + result[key], 0);
  console.log(`${sum("documents")} random documents, ${sum("bad")} mismatches, ${sum("thrown")} the JavaScript throws on`);
} else {
  const r = random(Number(seed));
  const md = markdownSeeds();
  const tags = htmlSeeds();
  let done = 0;
  let bad = 0;
  while (done < Number(count) && bad < 12) {
    const documents = Array.from({ length: Math.min(2000, Number(count) - done) }, () => randomDocument(r, md, tags));
    const wrong = mismatches(documents);
    done += documents.length;
    bad += wrong.length;
    report(documents, wrong);
  }
  for (const [reason, tree] of throws) console.log(`threw: ${reason} ${JSON.stringify(tree.slice(0, 120))}`);
  process.send({ documents: done, bad, thrown: counts.thrown });
}
