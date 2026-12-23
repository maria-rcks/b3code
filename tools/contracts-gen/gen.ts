// Generates contracts/gen/*.blood from packages/contracts in a T3 Code checkout.
//   node --import ./hook.mjs gen.ts <t3code dir> <output repo dir>
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { build, deref, setNoneOption, setRunSync, unknownFilters, type IR } from "./ir.ts";
import { Emitter, lit, pascal, snake } from "./emit.ts";

const [t3, repo] = process.argv.slice(2) as [string, string];
const src = path.join(t3, "packages/contracts/src");
const load = (p: string) => import(pathToFileURL(p).href);
const effect = async (name: string) => {
  const { createRequire } = await import("node:module");
  return load(createRequire(path.join(src, "index.ts")).resolve(`effect/${name}`));
};
const Schema = await effect("Schema");
const Option = await effect("Option");
const Effect = await effect("Effect");
setNoneOption(Option.none());
setRunSync(Effect.runSync);

const index = await load(path.join(src, "index.ts"));
const emitter = new Emitter();
const codec = (schema: any): any => Schema.toCodecJson(schema).ast;

/** `export name -> Blood type`, for the round-trip corpus. */
const manifest: { key: string; module: string; export?: string; rpc?: [string, string]; type: string }[] = [];
const skipped: string[] = [];

const modules = fs
  .readdirSync(src)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "index.ts")
  .sort();
// baseSchemas first so shared brands and shapes are named where they are declared.
modules.sort((a, b) => Number(b === "baseSchemas.ts") - Number(a === "baseSchemas.ts"));
const claimed = new Set<unknown>();
const exportNames = new Set<string>();
// Schemas the server keeps outside packages/contracts but persists or passes between its parts.
const EXTRA: [file: string, module: string, names: string[]][] = [
  [
    "packages/provider-core/src/server/ProviderAdapter.ts",
    "provider_adapter",
    ["ProviderAdapterV2RuntimeWorkspace", "ProviderAdapterV2RuntimePolicy", "ProviderAdapterV2TurnMessage", "ProviderAdapterV2SessionStatus", "ProviderAdapterV2Event"],
  ],
  ["apps/server/src/orchestration-v2/EffectOutbox.ts", "effect_outbox", ["OrchestrationEffectRequestV2", "OrchestrationEffectStatusV2"]],
];
const sources: [file: string, module: string, names?: string[]][] = [
  ...modules.map((file): [string, string] => [path.join(src, file), snake(file.slice(0, -3))]),
  ...EXTRA.map(([file, module, names]): [string, string, string[]] => [path.join(t3, file), module, names]),
];
for (const [file, moduleName, only] of sources) {
  const mod = await load(file);
  for (const [name, value] of Object.entries(mod)) {
    if (only && !only.includes(name)) continue;
    if (!Schema.isSchema(value) || claimed.has(value)) continue;
    claimed.add(value);
    if (exportNames.has(name)) continue;
    exportNames.add(name);
    let ir: IR;
    try {
      ir = build(codec(value), name);
    } catch (error) {
      skipped.push(`${name} (${file}): ${(error as Error).message.split("\n").slice(0, 3).join(" ")}`);
      continue;
    }
    const type = emitter.root(name, ir, moduleName, false);
    // The corpus loads modules from packages/contracts/src only.
    if (type && !only) manifest.push({ key: name, module: path.basename(file), export: name, type });
  }
}

if (skipped.length) console.log(skipped.join("\n"));

// ---- RPC

const { RPC_REQUIRED_SCOPES } = await load(path.join(t3, "apps/server/src/auth/RpcAuthorization.ts"));
const rpcs = [...(index.WsRpcGroup as any).requests.values()] as any[];
type RpcRow = { empty: boolean; method: string; variant: string; scope: string; stream: boolean; payload: string; success: string; error: string };
const rows: RpcRow[] = [];
const variantNames = new Set<string>();
for (const rpc of rpcs) {
  let variant = pascal(rpc._tag);
  while (variantNames.has(variant)) variant += "2";
  variantNames.add(variant);
  const stream = Schema.isSchema(rpc.successSchema) && rpc.successSchema.ast.annotations?.["~effect/rpc/RpcSchema/StreamSchema"] !== undefined;
  const streamSchema = rpc.successSchema as any;
  const isStream = stream || "~effect/rpc/RpcSchema/StreamSchema" in streamSchema || streamSchema.success !== undefined;
  const success = isStream ? streamSchema.success : rpc.successSchema;
  const error = isStream ? Schema.Union([streamSchema.error, rpc.errorSchema].filter((s: any) => s.ast._tag !== "Never")) : rpc.errorSchema;
  const named = (schema: any, suffix: "payload" | "success" | "error") => {
    const ir = build(codec(schema), `rpc ${rpc._tag} ${suffix}`);
    const exported = [...exportNames].find((n) => (index as any)[n] === schema);
    const type = emitter.root(exported ?? `${variant} ${suffix}`, ir, "rpc_types", true)!;
    manifest.push({ key: `rpc:${rpc._tag}:${suffix}`, module: "rpc.ts", rpc: [rpc._tag, suffix], type });
    return type;
  };
  const scope = RPC_REQUIRED_SCOPES[rpc._tag];
  if (!scope) throw new Error(`no scope for ${rpc._tag}`);
  rows.push({
    method: rpc._tag,
    variant,
    scope,
    stream: isStream,
    payload: named(rpc.payloadSchema, "payload"),
    empty: deref(build(codec(rpc.payloadSchema), `rpc ${rpc._tag} payload`)).k === "empty",
    success: named(success, "success"),
    error: named(error, "error"),
  });
}

const blocks = emitter.emit();

const eventTypes = (index.OrchestrationV2DomainEvent as any).members.flatMap((m: any) => m.fields.type.literals ?? [m.fields.type.literal ?? m.fields.type.ast.literal]);
const itemTypes = (index.OrchestrationV2TurnItem as any).members.flatMap((m: any) => m.fields.type.literals ?? [m.fields.type.literal ?? m.fields.type.ast.literal]);
const known = (fn: string, values: string[]) =>
  [`pub fn contracts.${fn}(name: str) -> bool {`, "    match name {", `        ${values.map(lit).join(" | ")} => true,`, "        _ => false,", "    }", "}", ""];

// ---- output

const out = path.join(repo, "pkg/contracts/gen");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const banner = "// Generated by tools/contracts-gen from packages/contracts. Do not edit.\nnamespace contracts;\n";
const LIMIT = 1200;
for (const [module, codes] of blocks) {
  let part = 1;
  let buffer: string[] = [];
  let lines = 0;
  const flush = () => {
    if (!buffer.length) return;
    fs.writeFileSync(path.join(out, `${module}${part > 1 ? `_${part}` : ""}.blood`), `${banner}\n${buffer.join("\n")}`);
    part++;
    buffer = [];
    lines = 0;
  };
  for (const code of codes) {
    const n = code.split("\n").length;
    if (lines + n > LIMIT) flush();
    buffer.push(code);
    lines += n;
  }
  flush();
}

const rpc = [
  banner,
  "/// Every WebSocket RPC method. Each variant's comment names its payload, success (stream item) and",
  "/// error types, all in `contracts`.",
  "@derive(Copy, std.Eq, std.Show)",
  "pub enum contracts.RpcMethod {",
  ...rows.map((r) => `    /// payload ${r.payload}, ${r.stream ? "streams" : "success"} ${r.success}, error ${r.error}\n    ${r.variant},`),
  "}",
  "",
  "pub struct contracts.RpcSpec {",
  "    pub method: contracts.RpcMethod,",
  "    pub name: str,",
  "    /// The scope in the server's permission table. See `contracts.rpc_scope_note`.",
  "    pub scope: str,",
  "    pub stream: bool,",
  "}",
  "",
  "pub fn contracts.RpcMethod.parse(name: str) -> Option<contracts.RpcMethod> {",
  "    match name {",
  ...rows.map((r) => `        ${lit(r.method)} => .Some(.${r.variant}),`),
  "        _ => .None,",
  "    }",
  "}",
  "",
  "pub fn contracts.RpcMethod.name(m: contracts.RpcMethod) -> str {",
  "    match m {",
  ...rows.map((r) => `        .${r.variant} => ${lit(r.method)},`),
  "    }",
  "}",
  "",
  "/// The base scope of the method. Some calls need other or further scopes depending on their",
  "/// payload: see `requiredScopesForRpcCall` in apps/server/src/auth/RpcAuthorization.ts.",
  "pub fn contracts.RpcMethod.scope(m: contracts.RpcMethod) -> str {",
  "    match m {",
  ...rows.map((r) => `        .${r.variant} => ${lit(r.scope)},`),
  "    }",
  "}",
  "",
  "/// Whether the method answers with a stream of success values.",
  "pub fn contracts.RpcMethod.is_stream(m: contracts.RpcMethod) -> bool {",
  "    match m {",
  ...rows.map((r) => `        .${r.variant} => ${r.stream},`),
  "    }",
  "}",
  "",
  "/// Whether the payload is `Schema.Struct({})`, which every value but `null` fits.",
  "pub fn contracts.RpcMethod.takes_empty(m: contracts.RpcMethod) -> bool {",
  "    match m {",
  `        ${rows.filter((r) => r.empty).map((r) => `.${r.variant}`).join(" | ")} => true,`,
  "        _ => false,",
  "    }",
  "}",
  "",
  ...known("is_known_event_type", eventTypes),
  ...known("is_known_turn_item_type", itemTypes),
];
fs.writeFileSync(path.join(out, "rpc_table.blood"), rpc.join("\n"));

// ---- round-trip harness

const harness = path.join(repo, "tools/contracts-gen/roundtrip");
fs.mkdirSync(harness, { recursive: true });
const byType = [...new Set(manifest.map((m) => m.type))];
const chunk = 120;
const parts: string[] = [];
for (let i = 0; i * chunk < byType.length; i++) {
  const slice = byType.slice(i * chunk, (i + 1) * chunk);
  parts.push(
    [
      `fn contracts_roundtrip.dispatch${i}(name: str, json: [u8], mut out: std.bytes.Bytes) -> bool fails { contracts.DecodeError } {`,
      "    match name {",
      ...slice.map((t) => `        ${lit(t)} => contracts.recode<contracts.${t}>(json, mut out)?,`),
      "        _ => return false,",
      "    }",
      "    true",
      "}",
      "",
    ].join("\n"),
  );
}
fs.writeFileSync(
  path.join(harness, "dispatch.blood"),
  [
    "// Generated by tools/contracts-gen. Do not edit.",
    "namespace contracts_roundtrip;",
    "",
    "fn contracts_roundtrip.dispatch(name: str, json: [u8], mut out: std.bytes.Bytes) -> bool fails { contracts.DecodeError } {",
    ...parts.map((_, i) => `    if contracts_roundtrip.dispatch${i}(name, json, mut out)? { return true }`),
    "    false",
    "}",
    "",
    ...parts,
  ].join("\n"),
);
fs.writeFileSync(path.join(harness, "manifest.json"), JSON.stringify(manifest, null, 0) + "\n");

console.log(
  JSON.stringify({
    exports: exportNames.size,
    types: emitter.types.length,
    rpcs: rows.length,
    manifest: manifest.length,
    patterns: [...emitter.patterns].map(([n, c]) => `${n} ${c.source} /${c.flags}`),
    customs: [...emitter.customs],
    rewrites: [...emitter.rewrites],
    skipped,
    unknownFilters,
  }, null, 1),
);
