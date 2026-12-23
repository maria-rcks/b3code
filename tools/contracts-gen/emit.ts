// Codec IR -> Blood source: one type and `contracts.Codec` impl per nominal shape, plus small
// reader/writer functions for refined values that have no type of their own.
import { createHash } from "node:crypto";
import { deref, tagValues, type Check, type Field, type IR } from "./ir.ts";

const KEYWORDS = new Set(
  ("type fn let in match struct enum trait impl move mut view pub priv use loop for if else return break continue " +
    "region recur provide needs fails where const static self from service layer bundle test assert try catch fail " +
    "linear dyn extern is as while defer errdefer fork scope namespace mod yield await async true false requires ensures " +
    "copy super crate value_of shared handler effect unsafe package bytes str bool").split(" "),
);
const RESERVED_TYPES = new Set(
  "Vec Option Result Map Set Ordering Box Eq Copy Storable Shared Mutex Atomic NotFound Codec DecodeError Json DateTime Empty Void Scope RpcMethod Self Show Hash Default Discard Clone Portable".split(" "),
);

export const pascal = (s: string): string => {
  const out = s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return /^[0-9]/.test(out) ? "V" + out : out === "Self" ? "Self_" : out || "Blank";
};
export const snake = (s: string): string => {
  let out = s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase()
    .replace(/^_+|_+$/g, "");
  if (!out) out = "blank";
  if (s.startsWith("_")) out = out + "_tag_";
  out = out.replace(/_tag__?$/, "tag");
  if (/^[0-9]/.test(out)) out = "v" + out;
  return KEYWORDS.has(out) ? out + "_" : out;
};

/** A Blood string literal holding exactly `s`. */
export const lit = (s: string): string => {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "$") out += "$$";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else out += ch;
  }
  return out + '"';
};

const sigMemo = new Map<IR, string>();
/** Structural identity of a shape. Cycles hash by visit depth. */
export function signature(ir: IR, stack: IR[] = []): string {
  const d = deref(ir);
  const known = sigMemo.get(d);
  if (known) return known;
  const back = stack.indexOf(d);
  if (back >= 0) return `^${stack.length - back}`;
  stack.push(d);
  const sub = (x: IR) => signature(x, stack);
  let body: unknown;
  switch (d.k) {
    case "struct":
      body = [d.fields.map((f) => [f.wire, sub(f.ir), f.absent, f.nullAbsent, f.def, f.omitNull, f.lenient]), d.checks, d.rest && sub(d.rest)];
      break;
    case "union":
      body = [d.members.map(sub), d.checks];
      break;
    case "array":
      body = [sub(d.elem), d.checks, d.drop];
      break;
    case "record":
      body = [sub(d.key), sub(d.value), d.checks];
      break;
    case "nullable":
    case "lenientNull":
    case "jsonString":
      body = sub(d.inner);
      break;
    case "maybe":
      body = [sub(d.inner), d.def, d.lenient, d.omitNull];
      break;
    case "rewrite":
      body = [sub(d.inner), d.dec, d.enc, d.wire && sub(d.wire)];
      break;
    default:
      body = d;
  }
  stack.pop();
  const out = createHash("sha1").update(JSON.stringify([d.k, body])).digest("hex").slice(0, 16);
  if (stack.length === 0) sigMemo.set(d, out);
  return out;
}

type Named = { name: string; ir: IR; module: string; aliases: string[]; wrapper: boolean };

const isNominal = (d: IR): boolean =>
  d.k === "struct" ||
  d.k === "union" ||
  (d.k === "lit" && d.wire.length > 1) ||
  ((d.k === "str" || d.k === "int" || d.k === "num") && d.brand !== undefined) ||
  (d.k === "rewrite" && NOMINAL_REWRITES.has(d.dec!) && deref(d.inner).k === "struct");

const NOMINAL_REWRITES = new Set(["rw_model_selection", "rw_env_variable", "rw_device_state", "rw_speech_status", "rw_speech_benchmark", "rw_unknown_event", "rw_id_table"]);

export class Emitter {
  types: Named[] = [];
  private byIr = new Map<IR, Named>();
  private bySig = new Map<string, Named>();
  private names = new Set<string>(RESERVED_TYPES);
  private helpers = new Map<string, { module: string; code: string; name: string }>();
  private module = "misc";
  private edges = new Map<Named, Set<Named>>();
  private scc = new Map<Named, number>();
  private blocks = new Map<string, string[]>();
  patterns = new Map<string, { source: string; flags: string }>();
  customs = new Set<string>();
  rewrites = new Set<string>();

  private unique(base: string): string {
    let name = base;
    for (let i = 2; this.names.has(name); i++) name = base + i;
    this.names.add(name);
    return name;
  }

  /** Registers an exported or RPC schema. Returns the Blood type name. */
  root(exportName: string, ir: IR, module: string, wrapAny: boolean): string | undefined {
    const d = deref(ir);
    const wanted = pascal(exportName);
    if (isNominal(d)) {
      const known = this.byIr.get(d);
      if (known) {
        if (known.name !== wanted && !known.aliases.includes(wanted)) known.aliases.push(wanted);
        return known.name;
      }
      const named: Named = { name: this.unique(wanted), ir: d, module, aliases: [], wrapper: false };
      this.byIr.set(d, named);
      this.types.push(named);
      const sig = signature(d);
      if (!this.bySig.has(sig)) this.bySig.set(sig, named);
      return named.name;
    }
    if (!wrapAny) return undefined;
    const key = `wrap:${wanted}`;
    const sig = signature(d);
    const prior = this.bySig.get(key + sig);
    if (prior) return prior.name;
    const named: Named = { name: this.unique(wanted), ir: d, module, aliases: [], wrapper: true };
    this.bySig.set(key + sig, named);
    this.types.push(named);
    return named.name;
  }

  /** The nominal type for a shape met while walking, creating it from `hint`. */
  private nominal(ir: IR, hint: string): Named {
    const d = deref(ir);
    let named = this.byIr.get(d);
    if (named) return named;
    const sig = signature(d);
    named = this.bySig.get(sig);
    if (named) {
      this.byIr.set(d, named);
      return named;
    }
    const base = (d as { brand?: string }).brand ?? hint;
    named = { name: this.unique(pascal(base)), ir: d, module: this.module, aliases: [], wrapper: false };
    this.byIr.set(d, named);
    this.bySig.set(sig, named);
    this.types.push(named);
    return named;
  }

  // Which nominal types a nominal type holds inline, so recursion can be boxed.
  private collectEdges(owner: Named, ir: IR, hint: string, inline: boolean, seen: Set<IR>): void {
    const d = deref(ir);
    if (isNominal(d) && d !== owner.ir) {
      const child = this.nominal(d, hint);
      if (inline) this.edges.get(owner)!.add(child);
      return;
    }
    if (d === owner.ir && seen.has(d)) {
      if (inline) this.edges.get(owner)!.add(owner);
      return;
    }
    seen.add(d);
    switch (d.k) {
      case "struct":
        for (const f of d.fields) this.collectEdges(owner, f.ir, `${owner.name} ${f.wire}`, inline, seen);
        if (d.rest) this.collectEdges(owner, d.rest, `${owner.name} Rest`, false, seen);
        break;
      case "union":
        for (const m of d.members) if (!isAlias(m, d)) this.collectEdges(owner, m, this.memberHint(owner.name, d, m), inline, seen);
        break;
      case "array":
        this.collectEdges(owner, d.elem, `${hint} Item`, false, seen);
        break;
      case "record":
        this.collectEdges(owner, d.value, `${hint} Value`, false, seen);
        break;
      case "nullable":
      case "lenientNull":
      case "maybe":
      case "jsonString":
      case "rewrite":
        this.collectEdges(owner, d.inner, d.k === "rewrite" ? `${hint} Wire` : hint, inline, seen);
        break;
    }
  }

  private memberHint(owner: string, union: Extract<IR, { k: "union" }>, member: IR): string {
    const d = deref(member);
    const key = discriminator(union);
    if (key) {
      const tag = tagValues(d, key)[0];
      if (tag !== undefined) return `${owner} ${tag}`;
    }
    return `${owner} ${d.k === "struct" ? d.fields[0]!.wire : d.k}`;
  }

  private components(): void {
    let index = 0;
    let comp = 0;
    const idx = new Map<Named, number>();
    const low = new Map<Named, number>();
    const stack: Named[] = [];
    const on = new Set<Named>();
    const visit = (v: Named) => {
      idx.set(v, index);
      low.set(v, index++);
      stack.push(v);
      on.add(v);
      for (const w of this.edges.get(v) ?? []) {
        if (!idx.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
      }
      if (low.get(v) === idx.get(v)) {
        let w: Named;
        do {
          w = stack.pop()!;
          on.delete(w);
          this.scc.set(w, comp);
        } while (w !== v);
        comp++;
      }
    };
    for (const t of this.types) if (!idx.has(t)) visit(t);
  }

  private typeOf(ir: IR, hint: string, owner?: Named): string {
    const d = deref(ir);
    if (isNominal(d) && !(owner?.wrapper && d === owner.ir)) {
      const n = this.nominal(d, hint);
      const name = `contracts.${n.name}`;
      const cyclic = owner && !owner.wrapper && this.scc.get(n) !== undefined && this.scc.get(n) === this.scc.get(owner);
      return cyclic ? `Box<${name}>` : name;
    }
    switch (d.k) {
      case "str":
        return "str";
      case "int":
        return "i64";
      case "num":
      case "duration":
        return "f64";
      case "bool":
        return "bool";
      case "lit":
      case "null":
      case "undef":
      case "never":
        return "bool";
      case "datetime":
        return "contracts.DateTime";
      case "base64":
        return "contracts.Bytes";
      case "raw":
        return "contracts.Json";
      case "empty":
        return "contracts.Empty";
      case "void":
        return "contracts.Void";
      case "array":
        return `Vec<${this.typeOf(d.elem, `${hint} Item`)}>`;
      case "record":
        return `Map<str, ${this.typeOf(d.value, `${hint} Value`)}>`;
      case "nullable":
      case "lenientNull":
      case "maybe":
        return `Option<${this.typeOf(d.inner, hint, owner)}>`;
      case "jsonString":
      case "rewrite":
        return this.typeOf(d.inner, hint, owner);
      default:
        throw new Error(`no Blood type for ${d.k} (${hint})`);
    }
  }

  /** Whether the `Codec` impl reached through the Blood type already does exactly this shape. */
  private plain(ir: IR): boolean {
    const d = deref(ir);
    if (isNominal(d)) return true;
    switch (d.k) {
      case "str":
        return d.checks.length === 0 && d.ops.length === 0 && d.defaultIfEmpty === undefined;
      case "int":
        return d.checks.length === 0 && d.clampMax === undefined;
      case "num":
        return d.checks.length === 0;
      case "duration":
        return false;
      case "bool":
      case "datetime":
      case "base64":
      case "void":
        return true;
      case "raw":
      case "empty":
        return d.checks.length === 0;
      case "array":
        return d.checks.length === 0 && !d.drop && this.plain(d.elem);
      case "record":
        return d.checks.length === 0 && this.plain(d.key) && this.plain(d.value);
      case "nullable":
      case "maybe":
        return this.plain(d.inner);
      default:
        return false;
    }
  }

  private helper(ir: IR, hint: string, kind: "r" | "w"): string {
    const type = this.typeOf(ir, hint);
    const key = `${kind} ${signature(ir)} ${type}`;
    let found = this.helpers.get(key);
    if (!found) {
      const name = `contracts.${kind}_${createHash("sha1").update(key).digest("hex").slice(0, 10)}`;
      found = { module: this.module, name, code: "" };
      this.helpers.set(key, found);
      found.code =
        kind === "r"
          ? `pub fn ${name}(s: [u8], mut at: u64) -> ${type} fails { contracts.DecodeError } {\n${this.readBody(ir, type, hint)}\n}\n`
          : `pub fn ${name}(x: ${type}, mut out: std.bytes.Bytes) {\n${this.writeBody(ir, hint)}\n}\n`;
    }
    return found.name;
  }

  /** Expression decoding the value at `at`. */
  private read(ir: IR, hint: string, boxed = ""): string {
    const d = deref(ir);
    if (this.plain(d)) return boxed ? `contracts.rd<${boxed}>(s, mut at)?` : `contracts.rd(s, mut at)?`;
    return `${this.helper(d, hint, "r")}(s, mut at)?`;
  }

  private write(ir: IR, value: string, hint: string): string {
    const d = deref(ir);
    if (this.plain(d)) return `contracts.wr(${value}, mut out)`;
    return `${this.helper(d, hint, "w")}(${value}, mut out)`;
  }

  private checkLines(checks: Check[], value: string, kind: string): string[] {
    const out: string[] = [];
    for (const c of checks) {
      const need = (cond: string, what: string) => out.push(`    contracts.need(${cond}, at, ${lit(c.say ?? what)})?`);
      switch (c.c) {
        case "minLen":
          need(kind === "str" ? `contracts.len16(${value}) >= ${c.n}` : `${value}.len() >= ${c.n}`, `length >= ${c.n}`);
          break;
        case "maxLen":
          need(kind === "str" ? `contracts.len16(${value}) <= ${c.n}` : `${value}.len() <= ${c.n}`, `length <= ${c.n}`);
          break;
        case "minProps":
          need(`contracts.props(s[start..at]) >= ${c.n}`, `at least ${c.n} entries`);
          break;
        case "maxProps":
          need(`contracts.props(s[start..at]) <= ${c.n}`, `at most ${c.n} entries`);
          break;
        case "gt":
        case "gte":
        case "lt":
        case "lte": {
          const op = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[c.c];
          const bound = kind === "int" ? String(c.n) : Number.isInteger(c.n) ? `${c.n}.0` : String(c.n);
          need(`${value} ${op} ${bound}`, `a number ${op} ${c.n}`);
          break;
        }
        case "pattern": {
          const name = "re_" + createHash("sha1").update(`${c.source}/${c.flags}`).digest("hex").slice(0, 8);
          this.patterns.set(name, c);
          need(`contracts.${name}(${value})`, `match of ${c.source}`);
          break;
        }
        case "trimmed":
          need(`contracts.trim_js(${value}).len() == ${value}.len()`, "a trimmed string");
          break;
        case "uuid":
          need(`contracts.is_uuid(${value})`, "a UUID");
          break;
        case "finite":
          need(`contracts.is_finite(${value})`, "a finite number");
          break;
        case "custom":
          this.customs.add(c.fn);
          if (c.fn === "chk_non_blank") need(`!contracts.trim_js(${value}).is_empty()`, "a non-blank string");
          else need(`contracts.${c.fn}(s[start..at])`, c.fn);
          break;
      }
    }
    return out;
  }

  private readBody(ir: IR, type: string, hint: string): string {
    const d = deref(ir);
    const lines: string[] = [];
    const custom = (checks: Check[]) =>
      checks.some((c) => c.c === "minProps" || c.c === "maxProps" || (c.c === "custom" && c.fn !== "chk_non_blank"));
    const open = (checks: Check[]) => {
      lines.push("    at = std.json.skip_ws(s, at)");
      if (custom(checks)) lines.push("    let start: u64 = at");
    };
    switch (d.k) {
      case "str": {
        open(d.checks);
        lines.push("    let v: str = contracts.rd(s, mut at)?");
        const trims: Record<string, string> = { js: "trim_js", ascii: "trim_ascii", cli: "trim_cli" };
        for (const op of d.ops) lines.push(`    v = contracts.${trims[op]}(v).to_owned()`);
        if (d.defaultIfEmpty !== undefined) lines.push(`    if v.is_empty() { v = ${lit(d.defaultIfEmpty)} }`);
        lines.push(...this.checkLines(d.checks, "v", "str"), "    v");
        break;
      }
      case "int":
      case "num":
        open(d.checks);
        lines.push(`    let v: ${d.k === "int" ? "i64" : "f64"} = contracts.rd(s, mut at)?`);
        lines.push(...this.checkLines(d.checks, "v", d.k));
        if (d.k === "int" && d.clampMax !== undefined) lines.push(`    if v > ${d.clampMax} { v = ${d.clampMax} }`);
        lines.push("    v");
        break;
      case "duration":
        // `Duration.millis(NaN)` is zero.
        lines.push("    let v: f64 = contracts.rd(s, mut at)?", "    if v != v { 0.0 } else { v }");
        break;
      case "raw":
      case "empty":
        open(d.checks);
        lines.push(`    let v: ${type} = contracts.rd(s, mut at)?`, ...this.checkLines(d.checks, "v", d.k), "    v");
        break;
      case "lit":
        lines.push(`    contracts.expect(s, mut at, ${lit(JSON.stringify(d.wire[0]))})?`, "    true");
        break;
      case "null":
      case "undef":
      case "never":
        lines.push(`    contracts.expect(s, mut at, "null")?`, "    true");
        break;
      case "array": {
        open(d.checks);
        lines.push(`    let v: ${type} = []`, "    contracts.open_list(s, mut at)?", "    while contracts.next_elem(s, mut at) {");
        const read = this.read(d.elem, `${hint} Item`);
        if (!d.drop) lines.push(`        v.push(${read})`);
        else if (d.drop.mode === "nonString") lines.push(`        if contracts.is_str(s, at) { v.push(${read}) } else { contracts.skip(s, mut at) }`);
        else {
          lines.push("        let from: u64 = at");
          const onFail =
            d.drop.mode === "fail"
              ? "at = from; contracts.skip(s, mut at)"
              : `contracts.need(contracts.unknown_tag(s, from, ${lit(d.drop.mode === "rowTag" ? "item" : "")}, ${lit(d.drop.key!)}, ${lit(
                  d.drop.known!.map((k) => JSON.stringify(k)).join(""),
                )}), e_at, e_want)?\n                at = from\n                contracts.skip(s, mut at)`;
          lines.push(
            `        try { v.push(${read}) } catch {`,
            d.drop.mode === "fail"
              ? `            contracts.DecodeError { .. } => { ${onFail} }`
              : `            contracts.DecodeError { at: e_at, expected: e_want } => {\n                ${onFail}\n            }`,
            "        }",
          );
        }
        lines.push("    }", ...this.checkLines(d.checks, "v", "array"), "    v");
        break;
      }
      case "record": {
        open(d.checks);
        lines.push(`    let v: ${type} = Map.new()`, "    contracts.open_obj(s, mut at)?", "    while contracts.next_key(s, mut at) is .Some(raw) {");
        const key = deref(d.key);
        if (key.k !== "str" && key.k !== "lit") throw new Error(`record key ${key.k}`);
        lines.push("        let k: str = contracts.key_str(raw)?");
        let cond = "";
        if (key.k === "str") {
          const trims: Record<string, string> = { js: "trim_js", ascii: "trim_ascii", cli: "trim_cli" };
          for (const op of key.ops) lines.push(`        k = contracts.${trims[op]}(k).to_owned()`);
          if (key.checks.length > 0) {
            const keyName = this.helper(key, `${hint} Key`, "r");
            lines.push(
              "        let quoted = contracts.quoted(k)",
              "        let key_at: u64 = 0",
              `        let key_fits: bool = try { let _ = ${keyName}(quoted.view_of(), mut key_at)?`,
              "            true } catch { contracts.DecodeError { .. } => false }",
            );
            cond = "key_fits";
          }
        } else cond = key.wire.map((w) => `k == ${lit(String(w))}`).join(" || ");
        if (cond) {
          const transformed = key.k === "str" && key.ops.length > 0;
          lines.push(transformed ? `        contracts.need(${cond}, at, "a key")?` : `        if !(${cond}) { contracts.skip(s, mut at); continue }`);
        }
        const value = deref(d.value);
        if (value.k === "maybe") lines.push("        if contracts.is_null(s, at) { contracts.skip(s, mut at); continue }");
        lines.push(`        v.insert(move k, ${this.read(value.k === "maybe" ? value.inner : value, `${hint} Value`)})`, "    }", ...this.checkLines(d.checks, "v", "record"), "    v");
        break;
      }
      case "nullable":
      case "maybe":
        lines.push(`    if contracts.take_null(s, mut at) { return .None }`, `    .Some(${this.read(d.inner, hint)})`);
        break;
      case "lenientNull":
        lines.push(
          "    at = std.json.skip_ws(s, at)",
          "    if contracts.take_null(s, mut at) { return .None }",
          "    let from: u64 = at",
          `    try { .Some(${this.read(d.inner, hint)}) } catch { contracts.DecodeError { .. } => { at = from; contracts.skip(s, mut at); .None } }`,
        );
        break;
      case "jsonString":
        lines.push("    let text: str = contracts.rd(s, mut at)?", `    ${this.sub("text", d.inner, hint)}`);
        break;
      case "rewrite":
        this.rewrites.add(d.dec!);
        lines.push(
          "    at = std.json.skip_ws(s, at)",
          "    let start: u64 = at",
          "    contracts.skip(s, mut at)",
          ...this.stored(d, hint),
          `    if contracts.${d.dec}(${d.wire ? "stored.view_of()" : "s[start..at]"}) is .Some(text) ${this.sub("text", d.inner, hint)} else ${this.sub(d.wire ? "stored.view_of()" : "s[start..at]", d.inner, hint)}`,
        );
        break;
      default:
        throw new Error(`no reader for ${d.k} (${hint})`);
    }
    return lines.join("\n");
  }

  /** A block decoding the whole of `text`, a `str` or `[u8]`, as this shape. */
  private sub(text: string, ir: IR, hint: string): string {
    const call = this.plain(ir) ? `contracts.rd<${this.typeOf(ir, hint)}>` : this.helper(ir, hint, "r");
    return `{ contracts.validate(${text})?\n        let sub_at: u64 = 0\n        ${call}(${text}, mut sub_at)? }`;
  }

  private writeBody(ir: IR, hint: string): string {
    const d = deref(ir);
    switch (d.k) {
      case "str": {
        let v = "x";
        const trims: Record<string, string> = { js: "trim_js", ascii: "trim_ascii", cli: "trim_cli" };
        for (const op of d.ops) v = `contracts.${trims[op]}(${v})`;
        return `    std.json.push_str(mut out, ${v})`;
      }
      case "int":
      case "num":
      case "duration":
      case "raw":
      case "empty":
        return "    contracts.wr(x, mut out)";
      case "lit":
        return `    out.push_str(${lit(JSON.stringify(d.wire[0]))})`;
      case "null":
      case "undef":
      case "never":
        return `    out.push_str("null")`;
      case "array":
        return [
          "    out.push_byte('[')",
          "    for i in 0..x.len() {",
          "        if i > 0 { out.push_byte(',') }",
          `        ${this.write(d.elem, "x[i]", `${hint} Item`)}`,
          "    }",
          "    out.push_byte(']')",
        ].join("\n");
      case "record":
        return [
          "    let start: u64 = out.len()",
          "    for k in x.keys_view() {",
          "        if x.get_view(k) is .Some(v) {",
          "            out.push_byte(',')",
          "            std.json.push_str(mut out, k)",
          "            out.push_byte(':')",
          `            ${this.write(d.value, "v", `${hint} Value`)}`,
          "        }",
          "    }",
          "    contracts.close_obj(mut out, start)",
        ].join("\n");
      case "nullable":
      case "maybe":
      case "lenientNull":
        return `    if x is .Some(v) { ${this.write(d.inner, "v", hint)} } else { out.push_str("null") }`;
      case "jsonString":
        return ["    let inner = std.bytes.Bytes.new()", `    ${this.write(d.inner, "x", hint).replace("mut out", "mut inner")}`, "    std.json.push_str_bytes(mut out, inner.view_of())"].join("\n");
      case "rewrite":
        if (!d.enc) return `    ${this.write(d.inner, "x", hint)}`;
        this.rewrites.add(d.enc);
        return [
          "    let plain = std.bytes.Bytes.new()",
          `    ${this.write(d.inner, "x", hint).replace("mut out", "mut plain")}`,
          `    if contracts.${d.enc}(plain.view_of()) is .Some(text) { out.push_str(text) } else { out.push_bytes(plain.view_of()) }`,
        ].join("\n");
      default:
        throw new Error(`no writer for ${d.k} (${hint})`);
    }
  }

  // ---- nominal types

  private emitType(t: Named): string {
    const d = deref(t.ir);
    const name = `contracts.${t.name}`;
    const doc = t.aliases.length ? `/// Also exported as ${t.aliases.join(", ")}.\n` : "";
    const impl = (read: string, write: string) =>
      `impl contracts.Codec for ${name} {\n    fn read(s: [u8], mut at: u64) -> ${name} fails { contracts.DecodeError } {\n${read}\n    }\n    fn write(x: ${name}, mut out: std.bytes.Bytes) {\n${write}\n    }\n}\n`;
    if (t.wrapper) {
      const type = this.typeOf(t.ir, t.name, t);
      return (
        `${doc}pub struct ${name} { pub value: ${type} }\n\n` +
        impl(`        ${name} { value: ${this.read(t.ir, t.name)} }`, `        ${this.write(t.ir, "x.value", t.name)}`)
      );
    }
    switch (d.k) {
      case "str":
      case "int":
      case "num": {
        const inner = { ...d, brand: undefined } as IR;
        const type = this.typeOf(inner, t.name);
        const derive = d.k === "str" ? "@derive(std.Eq, std.Hash, std.Show)\n" : "@derive(Copy, std.Eq, std.Hash, std.Show)\n";
        return (
          `${doc}${derive}pub struct ${name} { pub value: ${type} }\n\n` +
          impl(`        ${name} { value: ${this.read(inner, t.name)} }`, `        ${this.write(inner, "x.value", t.name)}`)
        );
      }
      case "lit":
        return doc + this.emitLit(t, d, impl);
      case "struct":
        return doc + this.emitStruct(t, d, impl);
      case "union":
        return doc + this.emitUnion(t, d, impl);
      case "rewrite": {
        this.rewrites.add(d.dec!);
        if (d.enc) this.rewrites.add(d.enc);
        const inner = deref(d.inner) as Extract<IR, { k: "struct" }>;
        return (
          doc +
          this.emitStruct(t, inner, (body, write) => {
            const plainRead = `contracts.r_wire_${t.name}`;
            const plainWrite = `contracts.w_wire_${t.name}`;
            this.helpers.set(`rw ${t.name}`, {
              module: t.module,
              name: plainRead,
              code:
                `pub fn ${plainRead}(s: [u8], mut at: u64) -> ${name} fails { contracts.DecodeError } {\n${dedent(body)}\n}\n` +
                (d.enc ? `\npub fn ${plainWrite}(x: ${name}, mut out: std.bytes.Bytes) {\n${dedent(write)}\n}\n` : ""),
            });
            return impl(
              [
                "        at = std.json.skip_ws(s, at)",
                "        let start: u64 = at",
                "        contracts.skip(s, mut at)",
                ...this.stored(d, `${t.name}`).map((l) => "    " + l),
                `        if contracts.${d.dec}(${d.wire ? "stored.view_of()" : "s[start..at]"}) is .Some(text) { contracts.validate(text)?\n        let sub_at: u64 = 0\n        ${plainRead}(text, mut sub_at)? } else ${
                  d.wire ? `{ let sub_at: u64 = 0\n        ${plainRead}(stored.view_of(), mut sub_at)? }` : `{ let sub_at: u64 = start\n        ${plainRead}(s, mut sub_at)? }`
                }`,
              ].join("\n"),
              d.enc
                ? [
                    "        let plain = std.bytes.Bytes.new()",
                    `        ${plainWrite}(x, mut plain)`,
                    `        if contracts.${d.enc}(plain.view_of()) is .Some(text) { out.push_str(text) } else { out.push_bytes(plain.view_of()) }`,
                  ].join("\n")
                : write,
            );
          })
        );
      }
      default:
        throw new Error(`nominal ${d.k}`);
    }
  }

  private emitLit(t: Named, d: Extract<IR, { k: "lit" }>, impl: (r: string, w: string) => string): string {
    const name = `contracts.${t.name}`;
    const variants = variantNames(d.values.map((v) => String(v)));
    const strings = d.wire.every((w) => typeof w === "string");
    const read: string[] = [];
    if (strings) {
      read.push("        at = std.json.skip_ws(s, at)", "        let start: u64 = at", "        contracts.skip(s, mut at)", "        let raw: [u8] = s[start..at]");
    } else read.push("        at = std.json.skip_ws(s, at)", "        let start: u64 = at", "        contracts.skip(s, mut at)", "        let raw: [u8] = s[start..at]");
    d.wire.forEach((w, i) => read.push(`        if contracts.tok(raw, ${lit(JSON.stringify(w))}) { return .${variants[i]} }`));
    read.push(`        fail contracts.DecodeError { at: start, expected: ${lit(d.wire.map((w) => JSON.stringify(w)).join(" | "))} }`);
    const write = [`        out.push_str(x.wire())`].join("\n");
    const arms = d.wire.map((w, i) => `        .${variants[i]} => ${lit(JSON.stringify(w))},`).join("\n");
    return (
      `@derive(Copy, std.Eq, std.Show)\npub enum ${name} {\n${variants.map((v) => `    ${v},`).join("\n")}\n}\n\n` +
      `/// The value as JSON.\npub fn ${name}.wire(x: ${name}) -> str {\n    match x {\n${arms}\n    }\n}\n\n` +
      impl(read.join("\n"), write)
    );
  }

  private isCopy(ir: IR, seen = new Set<IR>()): boolean {
    const d = deref(ir);
    if (seen.has(d)) return false;
    seen.add(d);
    switch (d.k) {
      case "bool":
      case "int":
      case "num":
      case "duration":
      case "datetime":
      case "empty":
      case "void":
      case "null":
      case "undef":
      case "never":
        return true;
      case "lit":
        return true;
      case "nullable":
      case "maybe":
      case "lenientNull":
        return this.isCopy(d.inner, seen);
      case "struct":
        return d.fields.every((f) => this.isCopy(f.ir, new Set(seen)));
      default:
        return false;
    }
  }

  /** Decodes the stored shape and writes it to `stored`, for rewrites that read it back. */
  private stored(d: Extract<IR, { k: "rewrite" }>, hint: string): string[] {
    if (!d.wire) return [];
    const wireHint = `${hint} Stored`;
    const call = this.plain(d.wire) ? `contracts.rd<${this.typeOf(d.wire, wireHint)}>` : this.helper(d.wire, wireHint, "r");
    return [
      "    let stored_at: u64 = start",
      `    let was: ${this.typeOf(d.wire, wireHint)} = ${call}(s, mut stored_at)?`,
      "    let stored = std.bytes.Bytes.new()",
      `    ${this.write(d.wire, "was", wireHint).replace("mut out", "mut stored")}`,
    ];
  }

  private emitStruct(t: Named, d: Extract<IR, { k: "struct" }>, impl: (r: string, w: string) => string): string {
    const name = `contracts.${t.name}`;
    const decls: string[] = [];
    const locals: string[] = [];
    const arms: string[] = [];
    const finals: string[] = [];
    const inits: string[] = [];
    const writes: string[] = [];
    const used = new Set<string>(["held", "held2"]);
    // One bit for each member the value can hold as a key while it has nothing to write:
    // `null` for `undefined`, or a `null`/`[]`/`{}` default that construction leaves out.
    let bits = 0;
    /** Bits decoding sets whatever the input held, because a default fills the key. */
    const filled = [0n, 0n];
    const bit = () => {
      const n = bits++;
      if (n >= 128) throw new Error(`${t.name}: more than 128 members to track`);
      const word = n < 64 ? "held" : "held2";
      const mask = 1n << BigInt(n % 64);
      return { n, mask, word, set: `f_${word} |= ${mask}`, test: `(x.${word} & ${mask}) != 0` };
    };
    /** Named bits, so a caller never writes a number that a schema change would move. */
    const constants: string[] = [];
    for (const f of d.fields) {
      const before = bits;
      let prop = snake(f.wire);
      for (let i = 2; used.has(prop); i++) prop = `${snake(f.wire)}${i}`;
      used.add(prop);
      const v = `f_${prop}`;
      const hint = `${t.name} ${f.wire}`;
      const ir = deref(f.ir);
      const key = lit(`,${JSON.stringify(f.wire)}:`);
      const missing = `fail contracts.DecodeError { at, expected: ${lit(`.${f.wire}`)} }`;
      const constant = (ir.k === "lit" && ir.wire.length === 1) || ir.k === "null" || ir.k === "undef" || ir.k === "never";
      if (constant) {
        const token = ir.k === "lit" ? JSON.stringify(ir.wire[0]) : "null";
        if (!f.absent) {
          locals.push(`        let ${v}: bool = false`);
          arms.push(`contracts.expect(s, mut at, ${lit(token)})?\n                ${v} = true`);
          finals.push(`        if !${v} { ${missing} }`);
          writes.push(`        out.push_str(${lit(`,${JSON.stringify(f.wire)}:${token}`)})`);
        } else if (f.def !== undefined) {
          arms.push(f.nullAbsent ? `if !contracts.take_null(s, mut at) { contracts.expect(s, mut at, ${lit(token)})? }` : `contracts.expect(s, mut at, ${lit(token)})?`);
          const whole = `out.push_str(${lit(`,${JSON.stringify(f.wire)}:${token}`)})`;
          if (f.optional) {
            const held = bit();
            filled[held.n < 64 ? 0 : 1]! |= held.mask;
            writes.push(`        if ${held.test} { ${whole} }`);
          } else writes.push(`        ${whole}`);
        } else {
          decls.push(`    /// Present on the wire as ${token.replace(/\n/g, " ")} when true.\n    pub ${prop}: bool = false,`);
          locals.push(`        let ${v}: bool = false`);
          const present = `contracts.expect(s, mut at, ${lit(token)})?\n                ${v} = true`;
          const whole = `if x.${prop} { out.push_str(${lit(`,${JSON.stringify(f.wire)}:${token}`)}) }`;
          inits.push(`${prop}: ${v}`);
          if (f.nullAbsent) {
            const held = bit();
            arms.push(`if contracts.take_null(s, mut at) { ${held.set} } else {\n                ${present}\n                }`);
            writes.push(`        ${whole} else if ${held.test} { out.push_str(${lit(`,${JSON.stringify(f.wire)}:null`)}) }`);
          } else {
            arms.push(present);
            writes.push(`        ${whole}`);
          }
        }
        arms[arms.length - 1] = `${lit(f.wire)}\u0000${arms.at(-1)}`;
        if (bits > before) constants.push(bitName(name, prop, before));
        continue;
      }
      const nullable = ir.k === "nullable" || ir.k === "lenientNull";
      const nullKey = lit(`,${JSON.stringify(f.wire)}:null`);
      const base = this.typeOf(ir, hint, t);
      const boxed = base.includes("Box<") ? base : "";
      const read = this.read(ir, hint, boxed);
      let type = base;
      let arm: string;
      let write: string;
      const set = (expr: string) => `${v} = .Some(${expr})`;
      if (f.omitNull || f.lenient) {
        type = `Option<${base}>`;
        locals.push(`        let ${v}: ${type} = .None`);
        const attempt =
          `let from: u64 = at\n` +
          `                    try { ${set(read)} } catch { contracts.DecodeError { .. } => { at = from; contracts.skip(s, mut at); ${v} = .None } }`;
        // Where the value itself may be `null`, the reader takes it.
        arm = nullable ? attempt : `if !contracts.take_null(s, mut at) {\n                    ${attempt}\n                } else { ${v} = .None }`;
        finals.push("");
        inits.push(`${prop}: ${v}`);
        write = `        if x.${prop} is .Some(v) {\n            out.push_str(${key})\n            ${this.write(ir, "v", hint)}\n        }`;
      } else if (f.def !== undefined) {
        // Absent (or null, for `optional`) decodes the declared wire default.
        locals.push(`        let ${v}: Option<${type}> = .None`);
        const skipNull = f.nullAbsent && !nullable ? "if !contracts.take_null(s, mut at) { " : "";
        arm = `${skipNull}${set(read)}${skipNull ? " }" : ""}`;
        finals.push(`        let v_${prop}: ${type} = if move ${v} is .Some(got) { got } else ${this.sub(lit(f.def), ir, hint)}`);
        inits.push(`${prop}: v_${prop}`);
        write = `        out.push_str(${key})\n        ${this.write(ir, `x.${prop}`, hint)}`;
        // A constructor may leave the key out, and decoding its absence gives the same value back.
        const empty = !f.optional ? undefined : f.def === "null" && type.startsWith("Option<") ? "option" : f.def === "[]" && type.startsWith("Vec<") ? "len" : f.def === "{}" && type.startsWith("Map<") ? "len" : undefined;
        if (empty) {
          const held = bit();
          filled[held.n < 64 ? 0 : 1]! |= held.mask;
          write =
            empty === "option"
              ? `        if x.${prop} is .Some(v) {\n            out.push_str(${key})\n            ${this.write(withoutNull(ir), "v", hint)}\n        } else if ${held.test} { out.push_str(${nullKey}) }`
              : `        if x.${prop}.len() > 0 || ${held.test} {\n            out.push_str(${key})\n            ${this.write(ir, `x.${prop}`, hint)}\n        }`;
        }
      } else if (f.absent) {
        type = `Option<${base}>`;
        locals.push(`        let ${v}: ${type} = .None`);
        arm = set(read);
        inits.push(`${prop}: ${v}`);
        write = `        if x.${prop} is .Some(v) {\n            out.push_str(${key})\n            ${this.write(ir, "v", hint)}\n        }`;
        if (f.nullAbsent && !nullable) {
          // `null` is a key holding `undefined`: TypeScript writes it back.
          const held = bit();
          arm = `if contracts.take_null(s, mut at) {\n                    ${held.set}\n                    ${v} = .None\n                } else { ${set(read)} }`;
          write += ` else if ${held.test} { out.push_str(${nullKey}) }`;
        }
      } else if (f.nullAbsent && !nullable) {
        // Required key holding `T | undefined`.
        type = `Option<${base}>`;
        locals.push(`        let ${v}: ${type} = .None`, `        let h_${prop}: bool = false`);
        arm = `h_${prop} = true\n                if !contracts.take_null(s, mut at) { ${set(read)} }`;
        finals.push(`        if !h_${prop} { ${missing} }`);
        inits.push(`${prop}: ${v}`);
        write = `        out.push_str(${key})\n        if x.${prop} is .Some(v) { ${this.write(ir, "v", hint)} } else { out.push_str("null") }`;
      } else {
        locals.push(`        let ${v}: Option<${type}> = .None`);
        arm = set(read);
        finals.push(`        let .Some(v_${prop}) = move ${v} else { ${missing} }`);
        inits.push(`${prop}: v_${prop}`);
        write = `        out.push_str(${key})\n        ${this.write(ir, `x.${prop}`, hint)}`;
      }
      const dflt = type.startsWith("Option<") && f.absent ? " = .None" : "";
      decls.push(`    pub ${prop}: ${type}${dflt},`);
      arms.push(`${lit(f.wire)}\u0000${arm}`);
      writes.push(write);
      if (bits > before) constants.push(bitName(name, prop, before));
    }
    let other = "contracts.skip(s, mut at)";
    if (d.rest) {
      // `rest` cannot also be a property's name.
      const value = this.typeOf(d.rest, `${t.name} Rest`, t);
      const inner = deref(d.rest).k === "maybe" ? (deref(d.rest) as Extract<IR, { k: "maybe" }>).inner : d.rest;
      decls.push(`    /// Members beyond the ones above.\n    pub rest: Map<str, ${value}>,`);
      locals.push(`        let f_rest: Map<str, ${value}> = Map.new()`);
      inits.push("rest: f_rest");
      other = `let name: str = contracts.key_str(k)?\n            f_rest.insert(move name, ${this.read(inner, `${t.name} Rest`)})`;
      if (value.startsWith("Option<")) other = `let name: str = contracts.key_str(k)?\n            if contracts.take_null(s, mut at) { f_rest.insert(move name, .None) } else { f_rest.insert(move name, .Some(${this.read(inner, `${t.name} Rest`)})) }`;
      writes.push(
        [
          "        for k in x.rest.keys_view() {",
          "            if x.rest.get_view(k) is .Some(v) {",
          "                out.push_byte(',')",
          "                std.json.push_str(mut out, k)",
          "                out.push_byte(':')",
          `                ${this.write(d.rest, "v", `${t.name} Rest`)}`,
          "            }",
          "        }",
        ].join("\n"),
      );
    }
    for (let word = 0; word * 64 < bits; word++) {
      const prop = word === 0 ? "held" : "held2";
      decls.push(`    /// Members written although empty, one bit each in the order of their writers below. Decoding\n    /// sets it; a value built here leaves those keys out. See docs/CONTRACTS.md.\n    pub ${prop}: u64 = 0,`);
      locals.push(`        let f_${prop}: u64 = ${filled[word]}`);
      inits.push(`${prop}: f_${prop}`);
    }
    const custom = d.checks.filter((c) => c.c === "custom");
    const read: string[] = [];
    if (custom.length) read.push("        at = std.json.skip_ws(s, at)", "        let start: u64 = at");
    read.push(...locals, "        contracts.open_obj(s, mut at)?", "        while contracts.next_key(s, mut at) is .Some(k) {");
    arms.forEach((a) => {
      const [key, body] = a.split("\u0000");
      read.push(`            if std.json.key_eq(k, ${key}) {\n                ${body}\n                continue\n            }`);
    });
    read.push(`            ${other}`, "        }", ...finals.filter(Boolean));
    read.push(...this.checkLines(custom, "", "struct").map((l) => "    " + l));
    read.push(`        ${name} { ${inits.join(", ")} }`);
    const write = ["        let start: u64 = out.len()", ...writes, "        contracts.close_obj(mut out, start)"];
    const copies = !d.rest && d.fields.every((f) => this.isCopy(f.ir));
    const derive = copies ? "@derive(Copy)\n" : "";
    const header = derive + (decls.length ? `pub struct ${name} {\n${decls.join("\n")}\n}\n\n` : `pub struct ${name} {}\n\n`);
    return header + constants.join("") + impl(read.join("\n"), write.join("\n"));
  }

  private emitUnion(t: Named, d: Extract<IR, { k: "union" }>, impl: (r: string, w: string) => string): string {
    const name = `contracts.${t.name}`;
    // `X | fromJsonString(X)` is one variant that also accepts the text form.
    const texts = d.members.map(deref).filter((m) => m.k === "jsonString") as Extract<IR, { k: "jsonString" }>[];
    const all = flatten(d);
    const members = all.filter((m) => m.k !== "jsonString" && !isAlias(m, d));
    const aliases = all.filter((m) => isAlias(m, d)) as Extract<IR, { k: "rewrite" }>[];
    const key = discriminator({ k: "union", members, checks: [] });
    type V = { name: string; ir: IR; type?: string; token?: string; tags: string[]; kind: string };
    const variants: V[] = [];
    const taken: string[] = [];
    const add = (base: string) => {
      let n = pascal(base);
      for (let i = 2; taken.includes(n); i++) n = pascal(base) + i;
      taken.push(n);
      return n;
    };
    for (const m of members) {
      if (m.k === "lit") {
        m.wire.forEach((w, i) => variants.push({ name: add(String(m.values[i])), ir: m, token: JSON.stringify(w), tags: [], kind: "lit" }));
        continue;
      }
      const tags = key ? tagValues(m, key) : [];
      const type = this.typeOf(m, this.memberHint(t.name, d, m), t);
      const label = tags[0] ?? (type.startsWith("contracts.") || type.startsWith("Box<") ? type.replace(/^Box<|>$/g, "").replace("contracts.", "").replace(t.name, "") || m.k : m.k);
      variants.push({ name: add(label), ir: m, type, tags, kind: m.k });
    }
    const custom = d.checks.filter((c) => c.c === "custom");
    const read: string[] = ["        at = std.json.skip_ws(s, at)", "        let start: u64 = at"];
    const done = (v: V) => {
      if (v.token !== undefined) return `contracts.skip(s, mut at); return .${v.name}`;
      const boxed = v.type!.startsWith("Box<") ? v.type! : "";
      return `return .${v.name}(${this.read(v.ir, `${t.name} ${v.name}`, boxed)})`;
    };
    const attempt = (v: V) =>
      v.token !== undefined
        ? []
        : [`            try { ${done(v)} } catch { contracts.DecodeError { at: e_at, expected: e_want } => { at = contracts.note(mut why, start, e_at, e_want) } }`];
    const fail = `        fail contracts.DecodeError { at: start, expected: ${lit(d.say ?? t.name)} }`;
    // Legacy shapes are rewritten first; their rewrite answers `.None` when it does not apply.
    for (const a of aliases) {
      this.rewrites.add(a.dec!);
      const target = variants.find((v) => v.token === undefined && sameMember(v.ir, a.inner));
      const into = target
        ? `.${target.name}(${this.sub("text", target.ir, `${t.name} ${target.name}`)})`
        : `{ contracts.validate(text)?\n                let sub_at: u64 = 0\n                contracts.rd<${name}>(text, mut sub_at)? }`;
      // A legacy shape that fails to decode may still fit a later member.
      read.push(
        "        let alias_end: u64 = start",
        "        contracts.skip(s, mut alias_end)",
        `        if contracts.${a.dec}(s[start..alias_end]) is .Some(text) {`,
        `            try {`,
        `                let found: ${name} = ${into}`,
        "                at = alias_end",
        "                return found",
        "            } catch { contracts.DecodeError { .. } => { at = start } }",
        "        }",
      );
    }
    // Literals first: they only match their exact token.
    for (const v of variants.filter((v) => v.token !== undefined)) read.push(`        if contracts.at_tok(s, start, ${lit(v.token!)}) { ${done(v)} }`);
    const rest = variants.filter((v) => v.token === undefined);
    const tagged = rest.filter((v) => v.tags.length > 0);
    // Untagged members, and those whose tag may be missing, are tried when no tag matches.
    const others = rest.filter((v) => v.tags.length === 0 || (key !== undefined && optionalTag(v.ir, key)));
    if (key && tagged.length) {
      read.push(`        let tag: [u8] = contracts.peek_tag(s, start, ${lit(key)})`);
      const groups = new Map<string, V[]>();
      for (const v of tagged) for (const tag of v.tags) groups.set(tag, [...(groups.get(tag) ?? []), v]);
      for (const [tag, vs] of groups) {
        const all = [...new Set([...vs, ...others])];
        if (all.length === 1) read.push(`        if contracts.tok(tag, ${lit(tag)}) { ${done(vs[0]!)} }`);
        else {
          read.push(`        if contracts.tok(tag, ${lit(tag)}) {`);
          for (const v of all) read.push(...attempt(v));
          read.push("        }");
        }
      }
    }
    const kindTest: Record<string, string> = {
      str: "contracts.is_str(s, start)",
      int: "contracts.is_num(s, start)",
      num: "contracts.is_num(s, start)",
      bool: "contracts.is_bool(s, start)",
      array: "contracts.is_list(s, start)",
      struct: "contracts.is_obj(s, start)",
      record: "contracts.is_obj(s, start)",
    };
    others.forEach((v) => {
      const d0 = deref(v.ir);
      const branded = isNominal(d0) ? d0.k : v.kind;
      const test = kindTest[branded];
      const testOf = (o: V) => {
        const inner = deref(o.ir);
        return kindTest[isNominal(inner) ? inner.k : o.kind] ?? (inner.k === "rewrite" ? kindTest.struct : undefined);
      };
      const exclusive = test !== undefined && others.every((o) => o === v || (testOf(o) !== undefined && testOf(o) !== test));
      const single = rest.length === 1 || (exclusive && !(test === kindTest.struct && tagged.length) && test !== kindTest.str && test !== kindTest.int);
      if (single && test) read.push(`        if ${test} { ${done(v)} }`);
      else read.push(`        try { ${done(v)} } catch { contracts.DecodeError { at: e_at, expected: e_want } => { at = contracts.note(mut why, start, e_at, e_want) } }`);
    });
    for (const j of texts) {
      const target = variants.find((v) => v.token === undefined && signature(v.ir) === signature(j.inner)) ?? rest[0]!;
      const inner = deref(j.inner);
      const sameUnion = inner.k === "union" || inner.k === "struct";
      const whole = signature(inner);
      const self = variants.length > 1 && !variants.some((v) => signature(v.ir) === whole);
      if (self) {
        // The text holds the whole union, not one member.
        read.push(`        if contracts.is_str(s, start) {`, "            let text: str = contracts.rd(s, mut at)?", "            contracts.validate(text)?", "            let sub_at: u64 = 0", `            return contracts.rd<${name}>(text, mut sub_at)?`, "        }");
      } else if (sameUnion) {
        read.push(`        if contracts.is_str(s, start) {`, "            let text: str = contracts.rd(s, mut at)?", `            return .${target.name}(${this.sub("text", target.ir, `${t.name} ${target.name}`)})`, "        }");
      }
    }
    if (read.some((l) => l.includes("contracts.note("))) {
      read.splice(2, 0, "        let why: Option<contracts.DecodeError> = .None");
      read.push("        if why is .Some(w) { fail w.clone() }");
    }
    read.push(fail);
    let body = read.join("\n");
    if (custom.length) {
      const inner = `contracts.r_u_${t.name}`;
      this.helpers.set(`u ${t.name}`, { module: t.module, name: inner, code: `pub fn ${inner}(s: [u8], mut at: u64) -> ${name} fails { contracts.DecodeError } {\n${read.map((l) => l.slice(4)).join("\n")}\n}\n` });
      body = ["        at = std.json.skip_ws(s, at)", "        let start: u64 = at", `        let v: ${name} = ${inner}(s, mut at)?`, ...this.checkLines(custom, "v", "union").map((l) => "    " + l), "        v"].join("\n");
    }
    const arms = variants.map((v) =>
      v.token !== undefined
        ? `            .${v.name} => out.push_str(${lit(v.token)}),`
        : `            .${v.name}(v) => { ${this.write(v.ir, v.type!.startsWith("Box<") ? "v.view()" : "v", `${t.name} ${v.name}`)} }`,
    );
    const legacy = aliases.some((a) => a.dec === "rw_subagent_source");
    let write = `        match x {\n${arms.join("\n")}\n        }`;
    if (legacy) {
      this.rewrites.add("ew_notification_source");
      this.helpers.set(`ew ${t.name}`, { module: t.module, name: `contracts.w_wire_${t.name}`, code: `pub fn contracts.w_wire_${t.name}(x: ${name}, mut out: std.bytes.Bytes) {\n${dedent(write)}\n}\n` });
      write = [
        "        let plain = std.bytes.Bytes.new()",
        `        contracts.w_wire_${t.name}(x, mut plain)`,
        "        if contracts.ew_notification_source(plain.view_of()) is .Some(text) { out.push_str(text) } else { out.push_bytes(plain.view_of()) }",
      ].join("\n");
    }
    const decl = `pub enum ${name} {\n${variants.map((v) => (v.type ? `    ${v.name}(${v.type}),` : `    ${v.name},`)).join("\n")}\n}\n\n`;
    return decl + impl(body, write);
  }

  /** Emits every registered type, returning source blocks per module. */
  emit(): Map<string, string[]> {
    // Discover all nominal types first so recursion is known before fields are typed.
    for (let i = 0; i < this.types.length; i++) {
      const t = this.types[i]!;
      this.module = t.module;
      this.edges.set(t, new Set());
      if (t.wrapper) this.collectEdges({ ...t, ir: { k: "never" } }, t.ir, t.name, false, new Set());
      else if (t.ir.k === "struct" || t.ir.k === "union") this.collectEdges(t, t.ir, t.name, true, new Set());
      else if (t.ir.k === "rewrite") {
        const inner = deref(t.ir.inner) as Extract<IR, { k: "struct" }>;
        for (const f of inner.fields) this.collectEdges(t, f.ir, `${t.name} ${f.wire}`, true, new Set());
        if (t.ir.wire) this.collectEdges(t, t.ir.wire, `${t.name} Stored`, false, new Set());
      }
    }
    this.components();
    const emitted = new Set<Named>();
    for (let i = 0; i < this.types.length; i++) {
      const t = this.types[i]!;
      if (emitted.has(t)) continue;
      emitted.add(t);
      this.module = t.module;
      const code = this.emitType(t);
      (this.blocks.get(t.module) ?? this.blocks.set(t.module, []).get(t.module)!).push(code);
    }
    for (const h of this.helpers.values()) (this.blocks.get(h.module) ?? this.blocks.set(h.module, []).get(h.module)!).push(h.code);
    return this.blocks;
  }
}

const dedent = (code: string) => code.split("\n").map((l) => l.slice(4)).join("\n");

/** The same variant: identical shape, or the same constant tag. */
function sameMember(a: IR, b: IR): boolean {
  if (signature(a) === signature(b)) return true;
  const x = deref(a);
  const y = deref(b);
  if (x.k !== "struct" || y.k !== "struct") return false;
  return x.fields.some((f) => {
    const t = deref(f.ir);
    return t.k === "lit" && t.wire.length === 1 && !f.absent && tagValues(y, f.wire)[0] === String(t.wire[0]);
  });
}

/** A legacy wire shape that decodes into another member, or into the union itself. */
function isAlias(member: IR, union: Extract<IR, { k: "union" }>): boolean {
  const m = deref(member);
  if (m.k !== "rewrite" || m.enc || NOMINAL_REWRITES.has(m.dec!)) return false;
  const inner = deref(m.inner);
  if (inner.k === "union") return true;
  return union.members.some((o) => o !== member && sameMember(o, inner));
}

/** The shape behind the `Option`: `v` in `.Some(v)`. */
function withoutNull(ir: IR): IR {
  let d = deref(ir);
  while (d.k === "nullable" || d.k === "lenientNull") d = deref(d.inner);
  return d;
}

/** The bit of `held` (or `held2`) that keeps `prop` written although empty. */
function bitName(struct: string, prop: string, n: number): string {
  const word = n < 64 ? "HELD" : "HELD2";
  return `pub const ${struct}.${word}_${prop.replace(/_$/, "").toUpperCase()}: u64 = ${1n << BigInt(n % 64)}\n`;
}

/** Unions of unions dispatch as one. */
function flatten(u: Extract<IR, { k: "union" }>): IR[] {
  return u.members.flatMap((m) => {
    const d = deref(m);
    return d.k === "union" && d.checks.length === 0 ? flatten(d) : [d];
  });
}

const isTag = (ir: IR) => ir.k === "lit" && ir.wire.length === 1;

/** Whether the member may leave its discriminator out. */
function optionalTag(member: IR, key: string): boolean {
  const d = deref(member);
  const s = d.k === "rewrite" ? deref(d.inner) : d;
  return s.k === "struct" && s.fields.some((f) => f.wire === key && f.absent);
}

export function discriminator(u: Extract<IR, { k: "union" }>): string | undefined {
  const structs = u.members.map(deref).filter((m) => m.k === "struct" || m.k === "union" || m.k === "rewrite");
  if (structs.length < 2) return undefined;
  const count = new Map<string, number>();
  for (const m of structs) {
    const s = m.k === "rewrite" ? deref(m.inner) : m;
    if (s.k !== "struct") continue;
    for (const f of s.fields) if (isTag(deref(f.ir)) && !f.absent) count.set(f.wire, (count.get(f.wire) ?? 0) + 1);
  }
  const score = (k: string) => count.get(k)! + (k === "_tag" ? 0.3 : k === "type" ? 0.2 : k === "kind" ? 0.1 : 0);
  return [...count.keys()].sort((a, b) => score(b) - score(a))[0];
}

function variantNames(values: string[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    let n = pascal(v);
    for (let i = 2; out.includes(n); i++) n = pascal(v) + i;
    out.push(n);
  }
  return out;
}

export type { Field };
