// Writes pkg/cli/tree.blood from the TypeScript CLI's own command tree. Run from apps/server of a
// T3 Code checkout with dependencies installed:
//   node <this file> > <repo>/pkg/cli/tree.blood
import { pathToFileURL } from "node:url";

const { makeCli } = await import(pathToFileURL(`${process.cwd()}/src/binCli.ts`).href);
const some = (o) => (o && o._tag === "Some" ? o.value : undefined);

/** `Param.check` by parameter name. A new schema on a flag stops the generator until it is here. */
const CHECKS = {
  port: ".Port",
  "tailscale-serve-port": ".Port",
  "dev-url": ".Url",
  "base-url": ".HttpUrl",
  ttl: ".Duration",
  since: ".Duration",
  id: ".Id",
  "session-id": ".Id",
  "environment-id": ".Id",
  messages: ".Count",
  limit: ".Positive",
  // `Schema.Int` twice.
  "bootstrap-fd": undefined,
};

function flatten(p, acc = {}) {
  switch (p._tag) {
    case "Single":
      return { single: p, ...acc };
    case "Map":
      return flatten(p.param, acc);
    case "Transform":
      if (p.alternatives.length > 0) throw new Error("alternatives are not supported");
      return flatten(p.param, p.fallback === undefined ? { ...acc, checked: true } : acc);
    case "Optional":
      return flatten(p.param, { ...acc, optional: true });
    case "Variadic":
      if (some(p.min) > 0 || some(p.max) !== undefined) throw new Error("counted parameters are not supported");
      return flatten(p.param, { ...acc, variadic: true });
  }
  throw new Error(`unknown parameter ${p._tag}`);
}

const text = (s) =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replace(/\$(?=[A-Za-z_{$])/g, "$$$$")}"`;
const list = (items) => `[${items.map(text).join(", ")}]`;
const TYPES = { String: ".Text", Int: ".Int", Boolean: ".Bool", Choice: ".Choice" };

function param(p) {
  const { single: s, checked, optional, variadic } = flatten(p);
  const type = TYPES[s.primitiveType._tag];
  if (type === undefined) throw new Error(`${s.name}: ${s.primitiveType._tag} is not supported`);
  if (s.hidden || s.negation !== undefined || s.optionalValue !== undefined) throw new Error(`${s.name}: unsupported flag option`);
  if (checked && !(s.name in CHECKS)) throw new Error(`${s.name}: add its schema to CHECKS`);
  const fields = [`name: ${text(s.name)}`];
  if (s.kind === "argument") fields.push("positional: true");
  if (type !== ".Text") fields.push(`type_: ${type}`);
  if (s.aliases.length > 0) fields.push(`aliases: ${list(s.aliases)}`);
  if (s.primitiveType.choiceKeys) fields.push(`choices: ${list(s.primitiveType.choiceKeys)}`);
  if (s.typeName) fields.push(`metavar: ${text(s.typeName)}`);
  if (optional) fields.push("optional: true");
  if (variadic) fields.push("variadic: true");
  if (checked && CHECKS[s.name]) fields.push(`check: ${CHECKS[s.name]}`);
  const about = some(s.description);
  if (about) fields.push(`about: ${text(about)}`);
  return `Param { ${fields.join(", ")} }`;
}

function command(c, depth) {
  const pad = "    ".repeat(depth);
  const inner = `${pad}    `;
  if (c.contextConfig.orderedParams.length + c.globalFlags.length > 0 || c.alias) throw new Error(`${c.name}: unsupported command option`);
  const lines = [`name: ${text(c.name)},`];
  if (c.shortDescription) lines.push(`short: ${text(c.shortDescription)},`);
  if (c.description) lines.push(`about: ${text(c.description)},`);
  if (c.unlisted) lines.push("unlisted: true,");
  if (c.config.orderedParams.length > 0)
    lines.push("params: [", ...c.config.orderedParams.map((p) => `    ${param(p)},`), "],");
  const children = c.subcommands.flatMap((g) => {
    if (g.group !== undefined) throw new Error("command groups are not supported");
    return g.commands;
  });
  if (children.length > 0)
    lines.push("commands: [", ...children.map((s) => `    ${command(s, depth + 2).trimStart()},`), "],");
  if (c.examples.length > 0)
    lines.push("examples: [", ...c.examples.map((e) => `    Example { about: ${text(e.description ?? "")}, command: ${text(e.command)} },`), "],");
  return `${pad}Command {\n${lines.map((l) => inner + l).join("\n")}\n${pad}}`;
}

const slug = (name) => name.replace(/[^a-z0-9]+/g, "_").replace(/^_+/, "");
const root = makeCli({ cloudEnabled: true });
const unavailable = makeCli({ cloudEnabled: false }).subcommands[0].commands.find((c) => c.name === "connect");
const top = root.subcommands[0].commands;
const out = [
  "/// The command tree. Written by `tools/cli-gen/gen.mjs` from the TypeScript CLI; do not edit.",
  "///",
  "/// Covers [[tree]].",
  "namespace t3cli",
  "",
  "/// The program's command. `connect` is false in a build without T3 Connect's public configuration.",
  "pub fn tree(connect: bool) -> Command {",
  "    Command {",
  `        name: ${text(root.name)},`,
  `        about: ${text(root.description)},`,
  "        params: [",
  ...root.config.orderedParams.map((p) => `            ${param(p)},`),
  "        ],",
  "        commands: [",
  ...top.map((c) =>
    c.name === "connect"
      ? "            if connect { command_connect() } else { command_connect_unavailable() },"
      : `            command_${slug(c.name)}(),`,
  ),
  "        ],",
  "    }",
  "}",
];
for (const c of [...top, unavailable]) {
  const name = c === unavailable ? "connect_unavailable" : slug(c.name);
  out.push("", `priv fn command_${name}() -> Command {`, command(c, 1), "}");
}
console.log(out.join("\n"));
