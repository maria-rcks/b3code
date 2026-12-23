// Effect Schema AST -> a small codec IR. Reads `Schema.toCodecJson(schema).ast`, the form the
// server's RPC layer and JSON persistence use.
/** `say`: what Effect says was expected when the check refuses a value. */
export type Check = { say?: string } & CheckKind;
type CheckKind =
  | { c: "minLen" | "maxLen" | "minProps" | "maxProps"; n: number }
  | { c: "gt" | "gte" | "lt" | "lte"; n: number }
  | { c: "pattern"; source: string; flags: string }
  | { c: "trimmed" | "uuid" | "finite" }
  | { c: "custom"; fn: string };

export type Field = {
  wire: string;
  ir: IR;
  /** The decoded object may lack the key, so TypeScript's constructors leave it out. */
  optional: boolean;
  /** Key may be absent on the wire. */
  absent: boolean;
  /** `null` also means absent (`Schema.optional` in the JSON codec). */
  nullAbsent: boolean;
  /** Wire JSON decoded when the key is absent. */
  def?: string;
  /** Encoder never writes this key's value when it equals null (OmittedWhenNull). */
  omitNull?: boolean;
  /** A value that fails to decode is treated as absent (ForwardCompatibleOptional). */
  lenient?: boolean;
};

export type IR =
  | { k: "str"; brand?: string; ops: string[]; checks: Check[]; defaultIfEmpty?: string }
  | { k: "int" | "num"; brand?: string; checks: Check[]; clampMax?: number }
  | { k: "bool" }
  | { k: "lit"; values: unknown[]; wire: unknown[] }
  | { k: "null" }
  | { k: "undef" }
  | { k: "never" }
  | { k: "void" }
  | { k: "base64" }
  | { k: "raw"; checks: Check[] }
  | { k: "datetime" }
  | { k: "duration" }
  | { k: "empty"; checks: Check[] }
  | { k: "nullable"; inner: IR }
  /** A union with an `undefined` member, or a decoding default. Only struct fields consume it. */
  | { k: "maybe"; inner: IR; def?: string; lenient?: boolean; omitNull?: boolean }
  | { k: "lenientNull"; inner: IR }
  | { k: "array"; elem: IR; checks: Check[]; drop?: { mode: "fail" | "tag" | "rowTag" | "nonString"; key?: string; known?: string[] } }
  | { k: "record"; key: IR; value: IR; checks: Check[] }
  /** `rest`: the value of an index signature beside the properties. */
  | { k: "struct"; fields: Field[]; checks: Check[]; rest?: IR }
  | { k: "union"; members: IR[]; checks: Check[]; say?: string }
  | { k: "jsonString"; inner: IR }
  /** Hand-written JSON-to-JSON step around a generated codec (legacy wire shapes). */
  /** `wire` is decoded and written again first, when the rewrite's output is read by the decoded type. */
  | { k: "rewrite"; inner: IR; dec?: string; enc?: string; wire?: IR }
  /** Recursion: filled with the finished node. */
  | { k: "ref"; to?: IR };

const memo = new Map<any, IR>();

/** Not enumerable: helpers are named after their node's JSON, which wording does not change. */
const say = <T extends { say?: string }>(node: T, text: string): T => Object.defineProperty(node, "say", { value: text });

/** `getExpected` of Effect's internal/schema/annotations.ts. */
const expectedOf = (ast: any): string => {
  const own = (ast.checks ? ast.checks.at(-1).annotations : ast.annotations)?.identifier;
  return typeof own === "string" ? own : ast.getExpected(expectedOf);
};

/** Custom `Schema.makeFilter` functions, recognised by a fragment of their source. */
const customChecks: Array<[string, string]> = [
  ["RESERVED_MCP_SERVER_NAMES", "chk_mcp_server_name"],
  ["citation.end > citation.start", "chk_citation"],
  ["s => s.trim() === s", "@trimmed"],
  ["SNAP_SHOT_ACCESSIBILITY_MAX_NODES", "chk_accessibility"],
  ["[term, ...aliases]", "chk_custom_words"],
  ["map((host) => host.id)", "chk_unique_ids"],
  ['id !== "local"', "chk_not_local"],
  ["host.idleMinutes < host.maxSessionMinutes", "chk_idle_minutes"],
  ["!url.username", "chk_base_url"],
  ["width * height <= PREVIEW_VIEWPORT_MAX_AREA", "chk_viewport_area"],
  ["shortcut.metaKey || shortcut.ctrlKey", "chk_shortcut_modifier"],
  ["encoded.length <= 64_000", "chk_context_payload"],
  ["record.lineEnd >= record.lineStart", "chk_line_range"],
  ["record.endIndex >= record.startIndex", "chk_index_range"],
  ["NAME_BREAKING_CHARACTER", "chk_guest_name"],
  ["!knownKinds.has(kind)", "@unknownKind"],
  ["!known.has(value)", "@unknownTag"],
  ["!knownDomainEventTypes.has", "chk_unknown_event"],
  ["map((record) => record.contextId)", "chk_unique_context"],
  ["COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS", "chk_context_size"],
  ["Object.keys(colors).length <= 48", "chk_theme_colors"],
  ["/^https:\\/\\/[^\\s/]+/i.test(value.trim())", "chk_https_url"],
  ["input.fromTurnCount <= input.toTurnCount", "chk_turn_range"],
  ["/[\\p{Cc}]/u.test(value)", "chk_thread_tag"],
  ["update.autoResume !== undefined", "chk_recovery_update"],
  ["isIsoWithOffset", "chk_iso_offset"],
  ["isWebhookDedupeTemplate", "chk_dedupe_template"],
  ["secretRequestPageUrl", "chk_http_url"],
  ["=> value.length > 0", "chk_non_empty"],
  ["(value ) => value.length > 0", "chk_non_empty"],
  ['device.platform === "ios"', "chk_relay_device"],
  ["map((field) => field.name)", "chk_unique_names"],
  ['"Coordinates require both x and y."', "chk_click_input"],
  ["Number(input.url !== undefined)", "chk_navigate_input"],
  ["input.reuseExistingTab === false", "chk_open_input"],
  ["Custom dimensions require both width and height", "chk_resize_input"],
  ["Provide deltaX or deltaY", "chk_scroll_input"],
  ["Number(input.selector !== undefined) + Number(input.locator !== undefined) === 1", "chk_select_input"],
  ["!(input.selector !== undefined && input.locator !== undefined)", "chk_type_input"],
  ["input.urlIncludes !== undefined", "chk_wait_input"],
  ["InternalRecord.ownEnumerableKeys", "@maxProps"],
  ["getProviderAttachmentLimitError", "chk_attachment_limit"],
  ['(plainWrite === "abort") === (data.length === 0)', "chk_terminal_write"],
  ['(input.action === "rename") === (input.title !== undefined)', "chk_thread_metadata"],
  ["(values) =>", "@noHoles"],
  ["hasOnlyPairedSurrogates", "@surrogates"],
  ["isJson", "@json"],
];

export const unknownFilters: string[] = [];

function checksOf(ast: any, path: string): Check[] {
  const out: Check[] = [];
  const one = (c: any) => {
    if (c._tag === "FilterGroup") return c.checks.forEach(one);
    const from = out.length;
    convert(c);
    for (const made of out.slice(from)) if (typeof c.annotations?.expected === "string") say(made, c.annotations.expected);
  };
  const convert = (c: any) => {
    const rep = c.annotations?.representation;
    const p = rep?.payload;
    switch (rep?.id?.replace("effect/schema/", "")) {
      case "isMinLength": return out.push({ c: "minLen", n: p.minLength });
      case "isMaxLength": return out.push({ c: "maxLen", n: p.maxLength });
      case "isNonEmpty": return out.push({ c: "minLen", n: 1 });
      case "isMinProperties": return out.push({ c: "minProps", n: p.minProperties });
      case "isMaxProperties": return out.push({ c: "maxProps", n: p.maxProperties });
      case "isInt": return;
      case "isGreaterThan": return out.push({ c: "gt", n: p.exclusiveMinimum });
      case "isGreaterThanOrEqualTo": return out.push({ c: "gte", n: p.minimum });
      case "isLessThan": return out.push({ c: "lt", n: p.exclusiveMaximum });
      case "isLessThanOrEqualTo": return out.push({ c: "lte", n: p.maximum });
      case "isBetween":
        out.push({ c: p.exclusiveMinimum ? "gt" : "gte", n: p.minimum });
        return out.push({ c: p.exclusiveMaximum ? "lt" : "lte", n: p.maximum });
      case "isPattern": return out.push({ c: "pattern", source: p.source ?? p.regExp.source, flags: p.flags ?? p.regExp.flags });
      case "isTrimmed": return out.push({ c: "trimmed" });
      case "isUUID": return out.push({ c: "uuid" });
      case "isFinite": return out.push({ c: "finite" });
    }
    const src = String(c.run?.inner ?? c.run).replace(/\s+/g, " ");
    if (c.annotations?.expected === "a non-blank string") return out.push({ c: "custom", fn: "chk_non_blank" });
    const hit = customChecks.find(([frag]) => src.includes(frag));
    if (!hit) return void unknownFilters.push(`${path}: ${rep?.id ?? c.annotations?.expected} ${src.slice(0, 200)}`);
    const fn = hit[1];
    if (fn === "@trimmed") return out.push({ c: "trimmed" });
    if (fn === "@maxProps") return out.push({ c: "maxProps", n: Number(/at most (\d+)/.exec(c.annotations.expected)![1]) });
    // Enforced structurally: unknown-member fallbacks, hole-free arrays, parsed JSON.
    if (fn.startsWith("@")) return;
    out.push({ c: "custom", fn });
  };
  for (const c of ast.checks ?? []) one(c);
  return out;
}

/** Set by hook.mjs. */
const brandOf = (ast: any): string | undefined => ast.annotations?.t3Brand;

const typeTag = (ast: any): string | undefined => ast.annotations?.typeConstructor?._tag;

function strip(ast: any): any {
  const copy = Object.create(Object.getPrototypeOf(ast));
  Object.assign(copy, ast);
  Object.defineProperty(copy, "encoding", { value: undefined, enumerable: true, configurable: true });
  return copy;
}

export function deref(ir: IR): IR {
  // A ref without `to` is a recursive shape still being built.
  while (ir.k === "ref" && ir.to) ir = ir.to;
  return ir;
}

export function build(ast: any, path: string): IR {
  const seen = memo.get(ast);
  if (seen) return seen;
  const placeholder: IR = { k: "ref" };
  memo.set(ast, placeholder);
  let ir: IR;
  try {
    ir = buildNode(ast, path);
  } catch (error) {
    memo.delete(ast);
    throw error;
  }
  (placeholder as any).to = ir;
  memo.set(ast, ir);
  return ir;
}

function buildNode(ast: any, path: string): IR {
  if (ast._tag === "Suspend") return build(ast.thunk(), path);
  if (!ast.encoding) return buildBase(ast, path);
  let cur = decodeLinks(build(ast.encoding.at(-1).to, path), ast, path);
  const brand = brandOf(ast);
  const shape = deref(cur);
  if (brand && (shape.k === "str" || shape.k === "int" || shape.k === "num") && shape.brand !== brand) return { ...shape, brand };
  return cur;
}

/** Each link's `to` decodes with its own links before the link's transformation applies. */
function decodeLinks(cur: IR, ast: any, path: string): IR {
  const links = ast.encoding;
  for (let i = links.length - 1; i >= 0; i--) {
    if (i < links.length - 1) {
      // An untyped earlier stage (`Schema.Unknown`, or an array of it) takes the next stage's
      // shape, keeping its own checks.
      if (untyped(cur)) cur = keepChecks(build(links[i].to, path), cur);
      else if (links[i].to.encoding) cur = decodeLinks(cur, links[i].to, path);
    }
    cur = apply(links[i].transformation, cur, i > 0 ? links[i - 1].to : strip(ast), path);
  }
  return cur;
}

function untyped(ir: IR): boolean {
  const d = deref(ir);
  return d.k === "array" && !d.drop && deref(d.elem).k === "raw";
}

function keepChecks(next: IR, earlier: IR): IR {
  const from = deref(earlier) as Extract<IR, { k: "array" }>;
  const to = deref(next);
  return to.k === "array" ? { ...to, checks: [...from.checks, ...to.checks] } : next;
}

const getterSource = (g: any): string =>
  typeof g === "function" ? String(g) : g._tag + (g.transform ? String(g.transform) : "");

function runGetter(g: any, input: unknown): any {
  return g.transform(input, {});
}

function withChecks(ir: IR, target: any, path: string): IR {
  const extra = checksOf(target, path);
  if (extra.length === 0) return ir;
  const d = deref(ir);
  if (d.k === "maybe") return { ...d, inner: withChecks(d.inner, target, path) };
  if (d.k === "nullable") return { ...d, inner: withChecks(d.inner, target, path) };
  if ("checks" in d) return { ...d, checks: [...d.checks, ...extra] } as IR;
  if (d.k === "rewrite") return { ...d, inner: withChecks(d.inner, target, path) };
  if (d.k === "lit") return d;
  throw new Error(`${path}: checks on ${d.k}`);
}

/** Applies one decode step: `cur` reads the wire side, the result yields `target`'s type. */
function apply(t: any, cur: IR, target: any, path: string): IR {
  const own = () => buildBase(target, path);
  if (t._tag === "Middleware") {
    const dec = String(t.decode).replace(/\s+/g, " ");
    if (dec.startsWith("a => a") || dec === "identity") {
      // The value goes on through the target, whose members may check more than the wire did.
      if (target._tag === "Union" && hasNestedEncoding(target)) return buildBase(target, path);
      return withChecks(cur, target, path);
    }
    return { k: "lenientNull", inner: own() };
  }
  const d = getterSource(t.decode).replace(/\s+/g, " ");
  const e = getterSource(t.encode).replace(/\s+/g, " ");
  const c = deref(cur);
  const tag = typeTag(target);
  const has = (s: string) => d.includes(s);

  // A later step over a defaulted value keeps the default.
  if (c.k === "maybe" && !has("Predicate.isNotUndefined") && !has("decodeValue(raw.value)") && d !== "Transform() => undefined" && d !== "Passthrough") {
    return { ...c, inner: apply(t, c.inner, target, path) };
  }

  // `undefined` travels as `null`, and `Schema.Number` spells non-finite values as strings.
  if (d === "Transform() => undefined") return { k: "undef" };
  if (d.includes("function Number()")) return { k: "num", brand: brandOf(target), checks: checksOf(target, path) };
  // `Schema.Option` travels as its tagged union; the value keeps its own schema.
  if (has('e._tag === "None"')) {
    const members = (c as Extract<IR, { k: "union" }>).members.map((m) => {
      const member = deref(m) as Extract<IR, { k: "struct" }>;
      return { ...member, fields: member.fields.map((f) => (f.wire === "value" ? { ...f, ir: optionValue(f.ir, target.typeParameters[0], path) } : f)) } as IR;
    });
    return { ...(c as Extract<IR, { k: "union" }>), members };
  }
  if (has("Base64.decode")) return { k: "base64" };
  if (has("trim(value)")) return withChecks(addOp(c, "js"), target, path);
  if (has("trimAsciiWhitespace(value)")) return withChecks(addOp(c, "ascii"), target, path);
  if (has("trimUnescapedCliArgEdges")) return withChecks(addOp(c, "cli"), target, path);
  if (has("self.trim()")) return withChecks(addOp(c, "js"), target, path);
  if (has("Predicate.isNotUndefined")) {
    // The default is an encoded value; decode applies the rest of the chain to it.
    const effect = runGetter(t.decode, noneOption());
    const value = effectValue(effect);
    // `withDecodingDefaultType` hands back the decoded value, so a `Duration` is written as millis.
    const def = JSON.stringify(value === undefined ? null : value, function (this: any, key, v) {
      const raw = this[key];
      return raw?._id === "Duration" ? Number(raw.toString().replace(/[^0-9]/g, "")) : v;
    });
    // `decodeTo(self)` runs after the default, so the target's members keep their own transforms.
    let inner: IR;
    // Either side may carry the field's own transforms.
    if (hasNestedEncoding(target)) inner = buildBase(target, path);
    else inner = withChecks(c.k === "maybe" ? c.inner : c, target, path);
    const shape = deref(inner);
    return { k: "maybe", inner: shape.k === "maybe" ? shape.inner : inner, def };
  }
  if (has("values.filter((value) => value !== undefined)")) return dropArray(c, target, path, "fail");
  if (has("!isUnknownUnionMember((projected")) return dropArray(c, target, path, "rowTag");
  if (has("!isUnknownUnionMember(value)")) return dropArray(c, target, path, "tag");
  if (has('typeof value === "string")')) return dropArray(c, target, path, "nonString");
  // `UnknownArrayElement` only marks an element to drop.
  if (has("Option.some(t)")) return target._tag === "Undefined" ? { k: "never" } : cur;
  if (has("Redacted_.make")) return cur;
  if (has("Duration_.millis")) return { k: "duration" };
  if (has("DateTime.make(s)") || tag === "effect/DateTime.Utc") return { k: "datetime" };
  if (has("decodeValue(raw.value)) ? Option.some(raw.value")) {
    const inner = own();
    const i = deref(inner);
    return { k: "maybe", inner: i.k === "maybe" ? i.inner : i, lenient: true };
  }
  if (has("Option.some( Option.isSome(raw) && Option.isSome(decodeValue")) {
    const i = deref(own());
    return { k: "maybe", inner: i.k === "nullable" ? i.inner : i, lenient: true, omitNull: true, def: "null" };
  }
  if (has("Option.isSome(decodeValue(raw))")) return { k: "lenientNull", inner: own() };
  if (has("value || fallback")) {
    const fallback = effectValue(runGetter(t.decode, "")) as string;
    const orElse = (ir: IR): IR => {
      const x = deref(ir);
      return x.k === "maybe" ? { ...x, inner: orElse(x.inner) } : ({ ...x, defaultIfEmpty: fallback } as IR);
    };
    return orElse(c);
  }
  if (has("Math.min(value, maximum)")) {
    const n = c as Extract<IR, { k: "int" }>;
    return { ...n, clampMax: runGetter(t.decode, Number.MAX_SAFE_INTEGER) as number };
  }
  if (has("confirmQuit ?")) return { k: "rewrite", inner: own(), dec: "rw_confirm_quit" };
  if (has('"repo_conventions"')) return { k: "rewrite", inner: own(), dec: "rw_writing_style" };
  if (has("instanceIdSource")) return { k: "rewrite", inner: build(target, path), dec: "rw_model_selection" };
  if (has("coerceLegacyOptionsObjectToArray")) return { k: "rewrite", inner: own(), dec: "rw_legacy_options" };
  if (has("Object.entries(record).map")) return { k: "rewrite", inner: own(), dec: "rw_options_record" };
  if (has("icon.monogramText ?? icon.monogram")) return { k: "rewrite", inner: own(), dec: "rw_monogram_icon", wire: cur };
  if (has("isUnknownUnionMember(icon) ? null")) return { k: "rewrite", inner: own(), dec: "rw_received_icon" };
  if (has("secret === undefined ? variable")) return { k: "rewrite", inner: own(), dec: "rw_env_variable", enc: "ew_env_variable", wire: cur };
  if (has("easHosts, simlockHosts")) return { k: "rewrite", inner: own(), dec: "rw_device_state", enc: "ew_device_state", wire: cur };
  if (has("cpuSecondsPer30s")) return { k: "rewrite", inner: own(), dec: "rw_speech_benchmark", enc: "ew_speech_benchmark", wire: cur };
  if (has("status.benchmarkTier ??")) return { k: "rewrite", inner: own(), dec: "rw_speech_status", wire: cur };
  if (has("JSON.parse")) return { k: "jsonString", inner: own() };
  if (has("new UnknownUnionMember")) return { k: "never" };
  if (has('"unknown-event"')) return { k: "rewrite", inner: own(), dec: "rw_unknown_event" };
  if (has('childThreadId === undefined ? { kind: "subagent"')) return { k: "rewrite", inner: own(), dec: "rw_subagent_source" };
  if (has('kind: "background_task", })') || has('({ taskId, description, parentTaskId })')) return { k: "rewrite", inner: own(), dec: "rw_pending_task" };
  if (has('=> ({ kind: "background_task" })')) return { k: "rewrite", inner: own(), dec: "rw_notification_source" };
  if (has("raw.ids")) {
    const codec = build(target, path);
    return { k: "rewrite", inner: codec, dec: "rw_id_table", enc: "ew_id_table" };
  }
  if (has("() => to")) {
    const lit = own() as Extract<IR, { k: "lit" }>;
    return { k: "lit", values: lit.values, wire: (c as any).wire };
  }
  if (has("isJsonError")) return { k: "raw", checks: [] };
  if (has("a === null ? none()") || tag === "effect/Option") {
    if (c.k === "nullable") return { k: "nullable", inner: c.inner };
    return cur;
  }
  if (has("makeClassTrusted") || (d === "Passthrough" && e === "Passthrough")) return withChecks(cur, target, path);
  if (tag === "effect/Uint8Array") return cur;
  if (e === "Passthrough" && d === "Passthrough") return withChecks(cur, target, path);
  throw new Error(`${path}: unknown transformation\n D: ${d.slice(0, 300)}\n E: ${e.slice(0, 200)}`);
}

let none: any;
export function setNoneOption(value: unknown) {
  none = value;
}
const noneOption = () => none;
let runSync: (e: any) => any;
export function setRunSync(f: (e: any) => any) {
  runSync = f;
}
function effectValue(effect: any): unknown {
  const result = runSync(effect);
  return result?._tag === "Some" ? result.value : result;
}

/** The wire's value schema drops the type's own transforms and checks. */
function optionValue(wire: IR, type: any, path: string): IR {
  if (type.encoding || hasNestedEncoding(type)) return build(type, `${path}.value`);
  return withChecks(wire, type, path);
}

function hasNestedEncoding(ast: any, seen = new Set<any>()): boolean {
  if (seen.has(ast)) return false;
  seen.add(ast);
  const children =
    ast._tag === "Union" ? ast.types : ast._tag === "Arrays" ? ast.rest : ast._tag === "Objects" ? [...ast.propertySignatures, ...ast.indexSignatures].map((p: any) => p.type) : [];
  return children.some((c: any) => c.encoding !== undefined || hasNestedEncoding(c, seen));
}

function addOp(ir: IR, op: string): IR {
  if (ir.k === "maybe") return { ...ir, inner: addOp(deref(ir.inner), op) };
  if (ir.k !== "str") return ir;
  return { ...ir, ops: ir.ops.includes(op) ? ir.ops : [...ir.ops, op] };
}

function dropArray(c: IR, target: any, path: string, mode: "fail" | "tag" | "rowTag" | "nonString"): IR {
  if (c.k === "maybe") return { ...c, inner: dropArray(deref(c.inner), target, path, mode) };
  const checks = checksOf(target, path);
  if (c.k !== "array") throw new Error(`${path}: filtered ${c.k}`);
  const elem = deref(c.elem);
  if (mode === "nonString") return { ...c, checks, drop: { mode } };
  if (mode === "fail") {
    // Union[element, UnknownArrayElement]: the second member only marks a dropped element.
    let real: IR = elem.k === "union" ? rebuildWithout(elem) : elem;
    if (deref(real).k === "maybe") real = (deref(real) as Extract<IR, { k: "maybe" }>).inner;
    if (deref(real).k === "union") real = rebuildWithout(deref(real) as Extract<IR, { k: "union" }>);
    return { k: "array", elem: real, checks, drop: { mode } };
  }
  const members = mode === "tag" ? (elem as any).members : unknownRow(elem);
  const known = new Set<string>();
  const kept: IR[] = [];
  for (const m of members) {
    const mm = deref(m);
    if (mm.k === "never") continue;
    kept.push(mm);
    for (const v of tagValues(mm, "type")) known.add(v);
  }
  if (mode === "tag") return { k: "array", elem: { k: "union", members: kept, checks: [] }, checks, drop: { mode, key: "type", known: [...known] } };
  // Rows: skip those whose item type is unknown.
  const item = (elem as any).fields.find((f: Field) => f.wire === "item").ir;
  const knownRow = new Set<string>();
  const collect = (ir: IR) => {
    const x = deref(ir);
    if (x.k === "union") x.members.forEach(collect);
    else if (x.k !== "never") for (const v of tagValues(x, "type")) knownRow.add(v);
  };
  collect(item);
  // The wire row keeps the item's transforms.
  return { k: "array", elem, checks, drop: { mode, key: "type", known: [...knownRow] } };
}
const unknownRow = (elem: IR) => (elem.k === "union" ? elem.members : [elem]);

function rebuildWithout(u: Extract<IR, { k: "union" }>): IR {
  // `raw` is the placeholder's wire side: anything at all.
  const real = u.members.filter((m) => !["never", "undef", "raw"].includes(deref(m).k));
  return real.length === 1 ? real[0]! : { ...u, members: real };
}

export function tagValues(ir: IR, key: string): string[] {
  const d = deref(ir);
  if (d.k === "union") return d.members.flatMap((m) => tagValues(m, key));
  if (d.k !== "struct") return [];
  const f = d.fields.find((x) => x.wire === key);
  if (!f) return [];
  const t = deref(f.ir);
  return t.k === "lit" ? t.wire.filter((v) => typeof v === "string" || typeof v === "boolean").map(String) : [];
}

function buildBase(ast: any, path: string): IR {
  const checks = () => checksOf(ast, path);
  const brand = (): string | undefined => brandOf(ast);
  switch (ast._tag) {
    case "Suspend":
      return build(ast.thunk(), path);
    case "String":
      return { k: "str", brand: brand(), ops: [], checks: checks() };
    case "Number": {
      const all = JSON.stringify(flatIds(ast));
      return { k: all.includes("isInt") ? "int" : "num", brand: brand(), checks: checks() };
    }
    case "Boolean":
      return { k: "bool" };
    case "Literal":
      return { k: "lit", values: [ast.literal], wire: [ast.literal] };
    case "Null":
      return { k: "null" };
    case "Undefined":
      return { k: "undef" };
    case "Never":
      return { k: "never" };
    case "Unknown":
    case "Any":
    case "ObjectKeyword":
      return { k: "raw", checks: checks() };
    case "Void":
      return { k: "void" };
    case "TemplateLiteral":
      return { k: "str", ops: [], checks: [{ c: "pattern", source: templateSource(ast), flags: "" }] };
    case "Declaration": {
      const tag = typeTag(ast);
      if (tag === "effect/DateTime.Utc") return { k: "datetime" };
      if (tag === "effect/Duration") return { k: "duration" };
      return { k: "raw", checks: [] };
    }
    case "Arrays": {
      if (ast.rest.length !== 1) throw new Error(`${path}: tuple`);
      const elem = build(ast.rest[0], `${path}[]`);
      const extra: Check[] = ast.elements.length ? [{ c: "minLen", n: ast.elements.length }] : [];
      return { k: "array", elem, checks: [...extra, ...checks()] };
    }
    case "Objects": {
      if (ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0) return { k: "empty", checks: checks() };
      if (ast.propertySignatures.length === 0) {
        const [index] = ast.indexSignatures;
        return { k: "record", key: build(index.parameter, `${path}{key}`), value: build(index.type, `${path}{}`), checks: checks() };
      }
      const fields: Field[] = ast.propertySignatures.map((p: any): Field => field(p, `${path}.${String(p.name)}`));
      const renamed = fields.some((f) => {
        const t = deref(f.ir);
        return t.k === "lit" && t.values.length === 1 && t.values[0] === "command" && t.wire[0] === "background_command";
      });
      if (renamed) {
        const canonical = fields.map((f) => (f.wire === "kind" ? { ...f, ir: { k: "lit", values: ["command"], wire: ["command"] } as IR } : f));
        return { k: "rewrite", dec: "rw_background_command", inner: { k: "struct", fields: canonical, checks: checks() } };
      }
      const [index] = ast.indexSignatures;
      return { k: "struct", fields, checks: checks(), ...(index ? { rest: build(index.type, `${path}{}`) } : {}) };
    }
    case "Union": {
      const members: IR[] = [];
      let undef = false;
      let nil = false;
      const add = (m: IR) => {
        const d = deref(m);
        if (d.k === "undef") undef = true;
        else if (d.k === "null") nil = true;
        else if (d.k === "never") return;
        else if (d.k === "maybe") {
          undef = true;
          add(d.inner);
        } else if (d.k === "nullable") {
          nil = true;
          add(d.inner);
        } else members.push(m.k === "ref" ? m : d);
      };
      for (const t of ast.types) add(build(t, path));
      let inner: IR;
      const uchecks = checks();
      if (members.length === 0) inner = { k: "null" };
      else if (members.every((m) => deref(m).k === "lit")) {
        const lits = members.map((m) => deref(m) as Extract<IR, { k: "lit" }>);
        inner = { k: "lit", values: lits.flatMap((l) => l.values), wire: lits.flatMap((l) => l.wire) };
      } else if (members.length === 1 && uchecks.length === 0) inner = members[0]!;
      else inner = say({ k: "union", members, checks: uchecks } as Extract<IR, { k: "union" }>, expectedOf(ast));
      if (nil && members.length > 0) inner = { k: "nullable", inner };
      return undef ? { k: "maybe", inner } : inner;
    }
    default:
      throw new Error(`${path}: AST ${ast._tag}`);
  }
}

const flatIds = (ast: any): string[] => {
  const out: string[] = [];
  const one = (c: any) => (c._tag === "FilterGroup" ? c.checks.forEach(one) : out.push(c.annotations?.representation?.id));
  (ast.checks ?? []).forEach(one);
  return out;
};

const templateSource = (ast: any) =>
  "^" + ast.parts.map((p: any) => (p._tag === "Literal" ? String(p.literal).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "[\\s\\S]*?")).join("") + "$";

function field(p: any, path: string): Field {
  let encoded = p.type;
  while (encoded.encoding) encoded = encoded.encoding.at(-1).to;
  let ir = build(p.type, path);
  const out: Field = { wire: String(p.name), ir, optional: !!p.type.context?.isOptional, absent: !!encoded.context?.isOptional, nullAbsent: false };
  let d = deref(ir);
  while (d.k === "maybe") {
    out.nullAbsent = true;
    if (d.def !== undefined) out.def = d.def;
    if (d.lenient) out.lenient = true;
    if (d.omitNull) out.omitNull = true;
    ir = d.inner;
    d = deref(ir);
  }
  // `optionalKey` with a default or lenient wrapper still reads an explicit null through the codec.
  if (out.def !== undefined && !encodedHasUndefined(p.type)) out.nullAbsent = false;
  out.ir = ir;
  return out;
}

function encodedHasUndefined(ast: any): boolean {
  while (ast.encoding) ast = ast.encoding.at(-1).to;
  return ast._tag === "Union" && ast.types.some((t: any) => t._tag === "Undefined");
}
