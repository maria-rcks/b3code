// Writes app/look/lang_data.blood: the file icons of `@pierre/trees`, which T3 Code shows at code blocks and files.
//   node tools/app-icons/langs.mjs <T3 Code checkout>
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2], store = path.join(root, "node_modules/.pnpm");
const trees = fs.readdirSync(store).find((n) => n.startsWith("@pierre+trees@"));
const sheet = fs.readFileSync(path.join(store, trees, "node_modules/@pierre/trees/dist/builtInIcons.js"), "utf8");
const colors = Object.fromEntries([...fs.readFileSync(path.join(root, "apps/web/src/components/chat/PierreEntryIcon.tsx"), "utf8")
  .matchAll(/^ {2}(\w+): \["(#\w+)", "(#\w+)"\],$/gm)].map((m) => [m[1], [m[2], m[3]]]));
// Which endings and fence names mean an icon.
const NAMES = {
  typescript: ["ts", "mts", "cts", "typescript"], react: ["tsx", "jsx"], javascript: ["js", "mjs", "cjs", "javascript"], json: ["json", "jsonc", "json5"], python: ["py", "python"],
  rust: ["rs", "rust"], go: ["go", "golang"], css: ["css"], sass: ["scss", "sass"], html: ["html", "htm", "xml"], markdown: ["md", "mdx", "markdown"], bash: ["sh", "bash", "zsh", "shell", "shellscript", "console", "fish"],
  yml: ["yml", "yaml"], database: ["sql", "sqlite", "db"], c: ["c", "h"], cpp: ["cpp", "cc", "hpp", "cxx", "c++"], ruby: ["rb", "ruby"], swift: ["swift"], zig: ["zig"], vue: ["vue"], svelte: ["svelte"], svg: ["svg"],
  docker: ["dockerfile", "docker"], graphql: ["graphql", "gql"], terraform: ["tf", "hcl"], image: ["png", "jpg", "jpeg", "gif", "webp"], table: ["csv", "tsv"], zip: ["zip", "gz", "tgz"], wasm: ["wasm"], astro: ["astro"],
};
const icon = (name) => {
  const m = new RegExp(`<symbol id="file-tree-builtin-${name}" viewBox="([^"]+)">([\\s\\S]*?)</symbol>`).exec(sheet);
  if (!m) throw new Error("no icon " + name);
  const inner = m[2].replace(/ class="[^"]*"/g, "").replace(/currentColor/g, "@").replace(/>\s+</g, "><").trim();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${m[1]}">${inner}</svg>`;
};
const hex = (c) => "0x" + c.slice(1);
const all = Object.keys(NAMES);
const text = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "$$$$");
fs.writeFileSync(path.join(import.meta.dirname, "../../app/look/lang_data.blood"), `/// Written by tools/app-icons/langs.mjs from @pierre/trees (Apache-2.0) and T3 Code's colors. Do not edit.
///
/// Covers [[lang_icon]].
namespace look

/// The icon a file ending or the name of a code block stands for.
pub fn lang_icon(name: str) -> str {
    match name {
${all.map((n) => `        ${NAMES[n].map((x) => `"${x}"`).join(" | ")} => "${n}"`).join("\n")}
        _ => "text"
    }
}

/// Its drawing, with \`@\` where the color goes, and the color in light and in dark.
priv fn lang_svg(icon: str) -> (str, u32, u32) {
    match icon {
${all.map((n) => `        "${n}" => ("${text(icon(n))}", ${hex(colors[n][0])}, ${hex(colors[n][1])})`).join("\n")}
        _ => ("${text(icon("text"))}", ${hex(colors.text[0])}, ${hex(colors.text[1])})
    }
}
`);
console.log(all.length + 1, "icons");
