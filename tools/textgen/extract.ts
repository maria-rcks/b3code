// Writes pkg/text_generation/prompts_gen.blood from the TypeScript sources: every literal piece of the
// eval-tuned prompts, and the JSON schemas the providers are sent, byte for byte.
//
// tools/textgen/run.sh <t3code checkout> (copies this into the checkout, where its imports resolve)
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "../../../..");
const require = createRequire(import.meta.url);
const pnpm = path.join(root, "node_modules/.pnpm");
const ts = require(path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith("typescript@"))!, "node_modules/typescript"));

const SOURCES: Array<[string, string[]]> = [
  ["packages/provider-core/src/server/textGenerationPrompts.ts", []],
  ["apps/server/src/textGeneration/TextGenerationPresets.ts", []],
  ["packages/provider-core/src/server/threadTitleContext.ts", []],
  [
    "apps/server/src/git/GitManager.ts",
    ["resolveStylePolicy"],
  ],
];

const snake = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();

const escape = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .replace(/\$/g, "$$$$");

const constants: string[] = [];
const names = new Map<string, number>();
const emit = (owner: string, text: string) => {
  const words = text.match(/[A-Za-z0-9]+/g)?.slice(0, 4).join(" ") ?? "PIECE";
  let name = `${snake(owner)}_${snake(words)}`;
  const n = (names.get(name) ?? 0) + 1;
  names.set(name, n);
  if (n > 1) name += `_${n}`;
  constants.push(`pub const ${name}: str = "${escape(text)}"`);
};

for (const [file, only] of SOURCES) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
  constants.push(`\n// ${file}`);
  const walk = (node: any, owner: string, inside: boolean) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node)) return;
    let name = owner;
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      const isFunction = ts.isFunctionDeclaration(node) || ts.isSourceFile(node.parent?.parent?.parent ?? node);
      if (isFunction || only.includes(node.name.text)) name = node.name.text;
      if (only.includes(node.name.text)) inside = true;
    }
    if (ts.isCallExpression(node) && /^Schema\./.test(node.expression.getText(source))) return;
    const isPiece =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail;
    if (inside && isPiece && node.text.length >= 8 && /[A-Za-z]/.test(node.text)) emit(name, node.text);
    ts.forEachChild(node, (child: any) => walk(child, name, inside));
  };
  walk(source, path.basename(file, ".ts"), only.length === 0);
}

const prompts = await import(path.join(root, "packages/provider-core/src/server/textGenerationPrompts.ts"));
const operations = await import(path.join(root, "packages/provider-core/src/server/textGenerationOperations.ts"));
const utils = await import(path.join(root, "packages/provider-core/src/server/textGenerationUtils.ts"));
const schema = (value: unknown) => JSON.stringify(utils.toJsonSchemaObject(value));
const commit = { branch: null, stagedSummary: "", stagedPatch: "" };
const schemas: Array<[string, unknown]> = [
  ["COMMIT", prompts.buildCommitMessagePrompt(commit).outputSchema],
  ["COMMIT_WITH_BRANCH", prompts.buildCommitMessagePrompt({ ...commit, includeBranch: true }).outputSchema],
  ["PR", prompts.buildPrContentPrompt({ baseBranch: "", headBranch: "", commitSummary: "", diffSummary: "", diffPatch: "" }).outputSchema],
  ["REVIEW_GUIDE", prompts.buildReviewGuidePrompt({ number: 1, title: "", description: "", baseBranch: "", baseCommit: "", settledReview: "" }).outputSchema],
  ["BRANCH", prompts.buildBranchNamePrompt({ message: "" }).outputSchema],
  ["TITLE", prompts.buildThreadTitlePrompt({ message: "" }).outputSchema],
  ["TRANSCRIPTION", operations.TranscriptionPostProcessingOutput],
];
constants.push("\n// toJsonSchemaObject of each output schema, as JSON.stringify writes it.");
for (const [name, value] of schemas) constants.push(`pub const ${name}_SCHEMA: str = "${escape(schema(value))}"`);

// `foldLatinDiacritics` per code point, for every one whose result holds ASCII or nothing: all a
// branch name can tell apart.
const { foldLatinDiacritics } = await import(path.join(root, "packages/shared/src/path.ts"));
const from: number[] = [];
const to: string[] = [];
for (let cp = 0x80; cp <= 0x10ffff; cp++) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const char = String.fromCodePoint(cp);
  const folded: string = foldLatinDiacritics(char);
  if (folded !== char && (folded === "" || /[\x00-\x7f]/.test(folded))) {
    from.push(cp);
    to.push(folded);
  }
}
constants.push(`\npub const FOLD_FROM: [u32; ${from.length}] = [${from.join(", ")}]`);
constants.push(`pub const FOLD_TO: [str; ${to.length}] = [${to.map((s) => `"${escape(s)}"`).join(", ")}]`);

const out = `/// Generated by tools/textgen/extract.ts. Do not edit.
namespace text_generation
${constants.join("\n")}
`;
fs.writeFileSync(process.argv[2]!, out);
console.log(`${constants.filter((c) => c.startsWith("pub const")).length} constants`);
