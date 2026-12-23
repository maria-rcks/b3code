// Round-trip corpus: samples from the real Effect schemas, decoded and re-encoded by the Blood
// codecs, compared with what the TypeScript codec answers for the same input.
//   node --import ./hook.mjs corpus.ts <t3code> <repo> <blood binary> <shard> <shards> [fixtures.json]
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const [t3, repo, binary, shardArg, shardsArg, fixturesFile] = process.argv.slice(2) as string[];
const shard = Number(shardArg);
const shards = Number(shardsArg);
const VALID = Number(process.env.VALID ?? 40);
const MUTATED = Number(process.env.MUTATED ?? 40);
const src = path.join(t3!, "packages/contracts/src");
const load = (p: string) => import(pathToFileURL(p).href);
const { createRequire } = await import("node:module");
const effect = (name: string) => load(createRequire(path.join(src, "index.ts")).resolve(`effect/${name}`));
const Schema = await effect("Schema");
const Effect = await effect("Effect");
const Arbitrary = await effect("Arbitrary");
const index = await load(path.join(src, "index.ts"));
const manifest = JSON.parse(fs.readFileSync(path.join(repo!, "tools/contracts-gen/roundtrip/manifest.json"), "utf8"));
const fixtures: Record<string, unknown[]> = fixturesFile && fs.existsSync(fixturesFile) ? JSON.parse(fs.readFileSync(fixturesFile, "utf8")) : {};

let state = 1234567 + shard;
const random = (n: number) => {
  state = (state * 48271) % 2147483647;
  return state % n;
};

// Blood holds UTF-8, so a lone surrogate becomes U+FFFD there; both sides are given well-formed text.
const wellFormed = (json: string) =>
  JSON.stringify(
    JSON.parse(json, (_k, v) =>
      typeof v === "string"
        ? v.toWellFormed()
        : v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toWellFormed(), x]))
          : v,
    ),
  );

const sorted = (v: any): any =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k.toWellFormed(), sorted(v[k])]))
      : typeof v === "string"
        ? v.toWellFormed()
        : v;
const canonical = (v: unknown) => JSON.stringify(sorted(v));
const dropNulls = (v: any): any =>
  Array.isArray(v)
    ? v.map(dropNulls)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)]))
      : v;

const paths = (v: any, at: (string | number)[] = [], out: (string | number)[][] = []) => {
  out.push(at);
  if (v && typeof v === "object") for (const k of Object.keys(v)) paths(v[k], [...at, Array.isArray(v) ? Number(k) : k], out);
  return out;
};
function mutate(json: string): string {
  let value = JSON.parse(json);
  for (let round = random(2); round >= 0; round--) {
    const all = paths(value);
    const at = all[random(all.length)]!;
    const parent = at.slice(0, -1).reduce((x: any, k) => x?.[k], value);
    const key = at.at(-1);
    const old = key === undefined ? value : parent?.[key];
    const options: unknown[] = [null, true, 0, -1, 1.5, 1e300, 2 ** 53, "", "   ", "zzz", "  padded  ", "x".repeat(70_000), "NaN", [], {}, [null], { type: "zzz.unknown" }, "2020-13-45"];
    let next: unknown;
    const kind = random(8);
    if (kind === 0 && key !== undefined && !Array.isArray(parent)) {
      delete parent[key];
      continue;
    } else if (kind === 1 && typeof old === "string") next = `  ${old}\n`;
    else if (kind === 2 && typeof old === "number") next = -old - 1;
    else if (kind === 3 && Array.isArray(old)) next = [...old, options[random(options.length)]];
    else if (kind === 4 && old && typeof old === "object" && !Array.isArray(old)) next = { ...old, zzzUnknown: 1 };
    else if (kind === 5 && Array.isArray(old) && old.length) next = Array.from({ length: 300 }, () => old[0]);
    else next = options[random(options.length)];
    if (key === undefined) value = next;
    else parent[key] = next;
  }
  return JSON.stringify(value);
}

type Case = { schema: number; kind: "valid" | "mutated" | "fixture"; input: string; expected?: string };
const cases: Case[] = [];
const names: string[] = [];
const types: string[] = [];
const unsampled: string[] = [];
const rpcs = (index.WsRpcGroup as any).requests;
const emptyStruct = new Set<string>();
const isStream = (s: any) => s.success !== undefined && s.error !== undefined;

for (let i = shard; i < manifest.length; i += shards) {
  const entry = manifest[i];
  let schema: any;
  if (entry.export) schema = (await load(path.join(src, entry.module)))[entry.export];
  else {
    const [method, part] = entry.rpc;
    const rpc = rpcs.get(method);
    if (part === "payload") schema = rpc.payloadSchema;
    else if (part === "success") schema = isStream(rpc.successSchema) ? rpc.successSchema.success : rpc.successSchema;
    else
      schema = isStream(rpc.successSchema)
        ? Schema.Union([rpc.successSchema.error, rpc.errorSchema].filter((s: any) => s.ast._tag !== "Never"))
        : rpc.errorSchema;
  }
  const codec = Schema.toCodecJson(schema);
  const shape: any = codec.ast;
  if (shape._tag === "Objects" && shape.propertySignatures.length === 0 && shape.indexSignatures.length === 0) emptyStruct.add(entry.type);
  const decode = Schema.decodeUnknownSync(codec);
  const encode = Schema.encodeSync(codec);
  const oracle = (input: string): string | undefined => {
    try {
      return canonical(JSON.parse(JSON.stringify(encode(decode(JSON.parse(input)))) ?? "null"));
    } catch {
      return undefined;
    }
  };
  const id = names.push(entry.key) - 1;
  types.push(entry.type);
  const add = (kind: Case["kind"], input: string) => cases.push({ schema: id, kind, input, expected: oracle(input) });

  const inputs: string[] = [];
  for (const size of [1, 3, 8]) {
    let values: readonly unknown[] = [];
    try {
      values = Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(schema), { count: Math.ceil(VALID / 3), size, seed: i * 31 + size, maxDiscards: 2000 }));
    } catch (error) {
      if (size === 1) unsampled.push(`${entry.key}: ${String((error as any)?._tag ?? (error as Error).message).slice(0, 120)}`);
    }
    for (const value of values) {
      try {
        inputs.push(wellFormed(JSON.stringify(encode(value)) ?? "null"));
      } catch {
        // A value this schema decodes but never sends, such as an unknown union member.
      }
    }
  }
  for (const input of inputs) add("valid", input);
  for (const fixture of fixtures[entry.key] ?? []) {
    const input = wellFormed(JSON.stringify(fixture) ?? "null");
    add("fixture", input);
    // Fixtures also seed mutations, which is all some schemas have.
    inputs.push(input);
  }
  for (let k = 0; k < MUTATED && inputs.length; k++) add("mutated", wellFormed(mutate(inputs[random(inputs.length)]!)));
}

const dir = fs.mkdtempSync("/tmp/corpus-");
fs.writeFileSync(`${dir}/in`, cases.map((c) => `${types[c.schema]}\t${c.input}\n`).join(""));
let crashed = false;
try {
  execFileSync(binary!, [`${dir}/in`, `${dir}/out`], { stdio: "inherit" });
} catch {
  crashed = true;
}
const answers = crashed ? [] : fs.readFileSync(`${dir}/out`, "utf8").split("\n");
fs.rmSync(dir, { recursive: true });

const totals = { schemas: names.length, valid: 0, mutated: 0, fixture: 0, accepted: 0, rejected: 0, same: 0, nullVsAbsent: 0, emptyStruct: 0, mismatches: 0, crashed: crashed ? 1 : 0 };
const failures: { schema: string; type: string; what: string; input: string; expected?: string; got: string }[] = [];
const perSchema = new Map<string, number>();
cases.forEach((c, i) => {
  if (crashed) return;
  totals[c.kind]++;
  const [verdict, ...rest] = (answers[i] ?? "err\tmissing").split("\t");
  const body = rest.join("\t");
  let what: string | undefined;
  if (c.expected === undefined) {
    if (verdict === "err") totals.rejected++;
    else what = "blood accepts, typescript rejects";
  } else if (verdict === "err") what = "blood rejects, typescript accepts";
  else {
    let got: any;
    try {
      got = JSON.parse(body);
    } catch {
      what = "blood wrote invalid JSON";
    }
    if (!what) {
      totals.accepted++;
      if (canonical(got) === c.expected) totals.same++;
      else if (canonical(dropNulls(got)) === canonical(dropNulls(JSON.parse(c.expected)))) totals.nullVsAbsent++;
      // `Schema.Struct({})` hands any value back; Blood writes `{}`.
      else if (body === "{}" && emptyStruct.has(types[c.schema]!)) totals.emptyStruct++;
      else what = "different value";
    }
  }
  if (what) {
    totals.mismatches++;
    const name = names[c.schema]!;
    const seen = perSchema.get(`${name} ${what}`) ?? 0;
    perSchema.set(`${name} ${what}`, seen + 1);
    if (seen < 2) failures.push({ schema: name, type: types[c.schema]!, what, input: c.input.slice(0, 300_000), expected: c.expected?.slice(0, 300_000), got: body.slice(0, 300_000) });
  }
});
if (crashed) fs.writeFileSync(`/tmp/corpus-crash-${shard}`, cases.map((c) => `${types[c.schema]}\t${c.input}\n`).join(""));
console.log(JSON.stringify({ totals, unsampled, failures, counts: [...perSchema] }));
