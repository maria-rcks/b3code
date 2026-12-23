// Walks a function the way it runs and proves what it can of every operation that could end the process.
//
// Numbers are sums of atoms: `i + 1`, `s.len() - 4`. An atom names one value for good: a variable gets a new
// version when it changes, so a fact never goes stale. Facts are sums that are not negative, learned from
// conditions, early exits, loops and what a called function promises. What stays open and speaks only of
// parameters becomes a demand on every caller.
import { dotted } from "./blood.mjs";

const BIG = 2 ** 62;
export const WILD = 2 ** 63;
export const SAFE = 2 ** 53;
const MAX_FACTS = 160;

// Sums: Map atom -> factor, "" is the constant.
const K = (n) => new Map(n === 0 ? [] : [["", n]]);
const A = (a) => new Map([[a, 1]]);
const plus = (a, b, f = 1) => {
  const out = new Map(a);
  for (const [k, v] of b) {
    const n = (out.get(k) ?? 0) + v * f;
    if (n === 0) out.delete(k);
    else out.set(k, n);
  }
  return out;
};
const times = (a, f) => (f === 0 ? new Map() : new Map([...a].map(([k, v]) => [k, v * f])));
const constant = (a) => (a.size === 0 ? 0 : a.size === 1 && a.has("") ? a.get("") : undefined);
const show = (a) => (a.text ??= write(a));
const write = (a) => [...a].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => (k === "" ? `${v}` : v === 1 ? k : `${v}*${k}`)).join(" + ") || "0";

const UNSIGNED = new Set(["u8", "u16", "u32", "u64", "usize"]);
const SIGNED = new Set(["i8", "i16", "i32", "i64"]);
const TOP = { u8: 255, u16: 65535, u32: 2 ** 32 - 1, bool: 1 };
const T = (n, ...a) => ({ n, a });
const short = (t) => t?.n?.split(".").pop();
const isText = (t) => t?.n === "str" || t?.n === "std.text.Builder";
const isBytes = (t) => ["Vec", "buf"].includes(short(t)) || t?.n === "std.bytes.Bytes";

class State {
  constructor(from) {
    this.vars = new Map(from?.vars);
    this.facts = from ? from.facts.slice() : [];
    this.cuts = from ? from.cuts.slice() : [];
    this.gone = from?.gone ?? false;
  }
  copy() {
    return new State(this);
  }
}

/** What the whole program says: types of fields, results, constants, and summaries. */
export class World {
  constructor() {
    this.fns = new Map();
    this.fields = new Map();
    this.aliases = new Map();
    this.consts = new Map();
    this.variants = new Map();
    this.json = new Set();
    this.summaries = new Map();
    this.demands = new Map();
    this.called = new Set();
    this.shrinks = new Map();
  }
  add(file, parsed) {
    for (const t of parsed.types) {
      const name = t.name.split(".").pop();
      if (t.kind === "alias") {
        this.aliases.set(name, t.to);
        continue;
      }
      for (const key of [name, `${t.ns}.${name}`]) {
        const map = this.fields.get(key) ?? new Map();
        for (const [f, type] of t.fields) map.set(f, type);
        this.fields.set(key, map);
      }
      if (t.attrs.some((a) => /std\.Json/.test(a))) this.json.add(`${t.ns}.${name}`);
    }
    for (const c of parsed.consts) {
      const name = c.name.split(".").pop();
      this.consts.set(`${c.ns}.${name}`, { ...c, file });
    }
    const pkg = file.split("/").slice(0, 2).join("/");
    if (!this.shrinks.has(pkg)) this.shrinks.set(pkg, new Set());
    const less = this.shrinks.get(pkg);
    for (const f of parsed.fns) visit(f.body, (n) => {
      if (n.e === "assign" && n.op === "=" && n.to.e === "field") less.add(n.to.v);
      if (n.e === "mut" && n.x.e === "field") less.add(n.x.v);
      if (n.e === "call" && n.f.e === "field" && n.f.x.e === "field" && /^(pop|try_pop|remove|try_remove|swap_remove|truncate|clear|retain|drop_front|consume|drain_with|dedup|dedup_by|take)$/.test(n.f.v)) less.add(n.f.x.v);
      return true;
    });
    for (const f of parsed.fns) {
      const plain = f.name.startsWith(`${f.ns}.`) ? f.name.slice(f.ns.length + 1) : f.name;
      const id = f.owner ? `${f.ns}.${f.owner.split(":")[0]}#${plain}@${file}` : `${f.ns}.${plain}`;
      const fn = { ...f, plain, id, file };
      f.fn = fn;
      if (!f.owner) this.fns.set(id, fn);
      else if (f.owner.split(":").length === 1 && !f.body) this.fns.set(`${f.ns}.${f.owner}.${plain}`, { ...fn, op: true });
    }
  }
  /** Whether lists in fields called `name` are only ever added to in the package of `file`. */
  grows(file, name) {
    const pkg = file.split("/").slice(0, 2).join("/");
    return !this.shrinks.get(pkg)?.has(name);
  }
  fieldsOf(t, ns) {
    if (!t?.n) return undefined;
    const s = short(t);
    const full = t.n.includes(".") ? t.n : `${ns}.${t.n}`;
    return this.fields.get(full) ?? this.fields.get(s);
  }
  constant(ns, name) {
    const found = this.consts.get(name.includes(".") ? name : `${ns}.${name}`);
    return found;
  }
  /** The function a call names, seen from `ns`. */
  resolve(ns, name, receiver) {
    if (receiver) {
      const s = short(receiver);
      const at = receiver.n.includes(".") ? receiver.n.slice(0, receiver.n.lastIndexOf(".")) : ns;
      return this.fns.get(`${at}.${s}.${name}`) ?? this.fns.get(`${ns}.${s}.${name}`);
    }
    return this.fns.get(`${ns}.${name}`) ?? this.fns.get(name);
  }
}

const POSITIONS = new Set(["find", "rfind", "find_from", "find_fold_from", "find_byte_in", "find_sub_in", "skip_bytes", "rskip_bytes", "find_byte_from"]);
const SAME_TEXT = new Set(["clone", "to_owned", "to_str", "view_of", "into_vec", "to_bytes"]);
const NO_CHANGE = new Set(["len", "is_empty", "byte", "get", "get_view", "get_cloned", "clone", "contains", "starts_with", "ends_with", "find", "rfind", "trim", "split", "lines", "chars", "view_of", "to_str", "slice", "is_some", "is_none", "lookup", "keys_view", "at", "find_index", "any", "all", "eq", "map", "filter", "for_each", "join", "find_from", "replace", "index_of", "binary_search", "count", "is_ok", "is_err", "ok", "err", "to_u64", "to_i64", "to_u32", "to_i32", "to_u8", "to_f64", "min", "max", "clamp", "fold", "contains_str", "elapsed", "is_char_boundary", "floor_char_boundary", "skip_bytes"]);
const LITERAL_BYTES = (s) => Buffer.byteLength(s, "utf8");

export class Walk {
  /** `report(site)` is called once per operation with `proved`. */
  constructor(world, fn, report) {
    this.w = world;
    this.fn = fn;
    this.ns = fn.ns;
    this.report = report;
    this.quiet = 0;
    this.loops = [];
    this.returns = [];
    this.fresh = 0;
    this.tops = new Map();
    this.mins = new Map();
    this.types = new Map();
    this.steps = 0;
  }

  // Variables ---------------------------------------------------------------------------------
  bind(st, name, type, value) {
    const v = ++this.fresh;
    st.vars.set(name, { v, type, value, deep: v });
    if (value === undefined && type) this.typed(`${name}#${v}`, type);
    return `${name}#${v}`;
  }
  typed(atom, type) {
    const s = short(type);
    if (UNSIGNED.has(s)) this.mins.set(atom, 0);
    if (TOP[s]) this.tops.set(atom, TOP[s]);
  }
  atom(hint, type) {
    const a = `${hint}#${++this.fresh}`;
    if (type) this.typed(a, type);
    this.types.set(a, type);
    return a;
  }
  /** The root variable of a place, and its path. */
  place(x) {
    if (x.e === "path") return { root: x.v, path: x.v };
    if (x.e === "field") {
      const in_ = this.place(x.x);
      return in_ && { root: in_.root, path: `${in_.path}.${x.v}` };
    }
    if (x.e === "index") {
      const in_ = this.place(x.x);
      return in_ && { root: in_.root, path: in_.path, part: true };
    }
    if (x.e === "mut" || x.e === "move" || x.e === "ask") return this.place(x.x);
    return undefined;
  }
  /** The value at `x` changed. `inner`: only something inside it, so its length stands. */
  change(st, x, inner = false) {
    const p = this.place(x);
    if (!p) return;
    const old = st.vars.get(p.root);
    if (!old) return;
    const v = ++this.fresh;
    const next = { ...old, deep: v, paths: new Map(old.paths) };
    if (p.path === p.root && !p.part && !inner) {
      next.v = v;
      next.value = undefined;
      next.paths = new Map();
      if (old.type) this.typed(`${p.root}#${v}`, old.type);
    } else if (!p.part && !inner) {
      for (const k of next.paths.keys()) if (k.startsWith(`${p.path}.`)) next.paths.delete(k);
      next.paths.set(p.path, v);
      const t = this.type(st, x);
      if (t) this.typed(`${this.key({ vars: new Map([[p.root, next]]) }, x)}`, t);
    } else if (inner && p.path === p.root) next.v = old.v;
    st.vars.set(p.root, next);
  }

  /** A name for the value of `x`, the same while nothing it reads has changed. */
  key(st, x) {
    switch (x.e) {
      case "path": {
        const v = st.vars.get(x.v);
        return v ? `${x.v}#${v.v}` : x.v;
      }
      case "field": {
        const p = this.place(x);
        const v = p && !p.part && st.vars.get(p.root);
        if (v) {
          let mark = "";
          for (const [k, n] of v.paths ?? []) if (p.path === k || p.path.startsWith(`${k}.`)) mark += `~${n}`;
          return `${p.root}#${v.v}${p.path.slice(p.root.length)}${mark}`;
        }
        return `${this.key(st, x.x)}.${x.v}`;
      }
      case "index": {
        const p = this.place(x);
        const v = p && st.vars.get(p.root);
        return `${this.key(st, x.x)}${v ? `!${v.deep}` : ""}[${this.key(st, x.i)}]`;
      }
      case "num":
        return String(x.v);
      case "str":
        return JSON.stringify(x.parts.map((p) => (typeof p === "string" ? p : `\${${this.key(st, p)}}`)));
      case "bin":
        return `(${this.key(st, x.a)}${x.op}${this.key(st, x.b)})`;
      case "call": {
        const all = x.f.e === "field" ? [x.f.x, ...x.args] : x.args;
        return `${x.f.e === "field" ? `.${x.f.v}` : this.key(st, x.f)}(${all.map((a) => this.deepKey(st, a)).join(",")})`;
      }
      case "range":
        return `${x.a ? this.key(st, x.a) : ""}..${x.b ? this.key(st, x.b) : ""}`;
      case "mut":
      case "move":
      case "ask":
      case "try":
        return this.key(st, x.x);
      case "not":
      case "neg":
        return `${x.e}${this.key(st, x.x)}`;
      default:
        return `${x.e}@${x.at}#${++this.fresh}`;
    }
  }
  deepKey(st, x) {
    const p = this.place(x);
    const v = p && st.vars.get(p.root);
    return v && x.e !== "num" ? `${this.key(st, x)}^${v.deep}` : this.key(st, x);
  }

  // Types -------------------------------------------------------------------------------------
  type(st, x) {
    switch (x.e) {
      case "path": {
        const v = st.vars.get(x.v);
        if (v) return v.type;
        const c = this.w.constant(this.ns, x.v);
        return c?.type ?? (c ? this.type(st, c.x) : undefined);
      }
      case "num":
        return x.suffix ? T(x.suffix) : undefined;
      case "str":
        return T("str");
      case "list":
        return T("Vec", x.items[0] && this.type(st, x.items[0]));
      case "listfor":
        return T("Vec");
      case "tuple":
        return T("tuple", ...x.items.map((i) => this.type(st, i)));
      case "struct":
        return x.name.startsWith(".") ? undefined : T(x.name);
      case "mut":
      case "move":
      case "ask":
      case "try":
        return this.type(st, x.x.e === "block" ? { e: "none" } : x.x);
      case "neg":
        return this.type(st, x.x) ?? T("i64");
      case "not":
      case "is":
        return T("bool");
      case "bin":
        if (["+", "-", "*", "/", "%", "|", "&", "^", "<<", ">>"].includes(x.op)) return this.type(st, x.a) ?? this.type(st, x.b);
        if (x.op === "??") {
          const t = this.type(st, x.a);
          return short(t) === "Option" || short(t) === "Result" ? t.a[0] : t ?? this.type(st, x.b);
        }
        return T("bool");
      case "field": {
        const name = dotted(x);
        if (name && !st.vars.has(name.split(".")[0])) {
          const c = this.w.constant(this.ns, name);
          if (c) return c.type ?? this.type(st, c.x);
        }
        const t = this.type(st, x.x);
        if (!t) return undefined;
        if (t.n === "tuple") return t.a[Number(x.v)];
        if (short(t) === "Pair" && /^[01]$/.test(x.v)) return T("str");
        if (x.v === "len") return T("u64");
        return this.w.fieldsOf(t, this.ns)?.get(x.v) ?? this.alias(t, x.v);
      }
      case "index": {
        const t = this.type(st, x.x);
        if (x.i.e === "range") return t;
        if (isText(t)) return T("u8");
        if (t?.n === "std.bytes.Bytes") return T("u8");
        return ["Vec", "buf"].includes(short(t)) ? t.a[0] : undefined;
      }
      case "call":
        return this.callType(st, x);
      case "if":
        return this.lastType(st, x.then) ?? (x.other && this.lastType(st, x.other));
      case "block":
        return this.lastType(st, x);
      default:
        return undefined;
    }
  }
  alias(t, f) {
    const a = this.w.aliases.get(short(t));
    return a && this.w.fieldsOf(a, this.ns)?.get(f);
  }
  lastType(st, b) {
    const last = b.body?.at(-1);
    return last && !["let", "assign", "block", "if", "match"].includes(last.e) ? this.type(st, last) : undefined;
  }
  callee(st, x) {
    if (x.f.e === "path") return this.w.resolve(this.ns, x.f.v);
    if (x.f.e !== "field") return undefined;
    const name = dotted(x.f);
    if (name && !st.vars.has(name.split(".")[0])) return this.w.resolve(this.ns, name);
    const t = this.type(st, x.f.x);
    return t && this.w.resolve(this.ns, x.f.v, t);
  }
  callType(st, x) {
    const f = this.callee(st, x);
    if (f?.ret) return f.ret;
    const name = x.f.e === "field" ? x.f.v : x.f.v;
    if (x.f.e === "field") {
      const full = dotted(x.f);
      if (full === "std.num.min" || full === "std.num.max" || full === "std.num.clamp" || full === "std.mem.take" || full === "std.mem.replace") return this.type(st, x.args[0]) ?? (x.args[1] && this.type(st, x.args[1]));
      if (/^std\.num\.parse_[iu]64/.test(full ?? "")) return T(name.slice(6, 9));
      if (/^std\.bytes\.of_str$/.test(full ?? "")) return T("Vec", T("u8"));
      if (/from_utf8|^std\.text\.(join|show|lower|upper|ascii_lower_str|trim|replace|repeat|from_scalar)|^std\.path\.|^std\.json\.encode/.test(full ?? "")) return T("str");
      const t = this.type(st, x.f.x);
      const s = short(t);
      if (["len", "to_u64"].includes(name)) return T("u64");
      if (/^to_[iu](8|16|32|64)$/.test(name)) return T(name.slice(3));
      if (name === "to_f64") return T("f64");
      if (name === "byte") return T("u8");
      if (["clone", "to_owned", "view_of", "min", "max", "filter", "slice", "slice_mut", "trim", "trim_start", "trim_end", "trim_view", "view", "take"].includes(name) && s !== "Option") return isText(t) && name === "view_of" ? T("Vec", T("u8")) : t;
      if (["clone", "to_owned", "take"].includes(name)) return t;
      if (["trim", "trim_start", "trim_end", "trim_view", "to_str", "replace", "replace_ascii_byte"].includes(name)) return T("str");
      if (["split", "lines", "splitn", "split_whitespace"].includes(name)) return T("Vec", T("str"));
      if (["split_views", "lines_views", "words_views"].includes(name)) return T("Vec", T("str"));
      if (POSITIONS.has(name) && isText(t)) return T("u64");
      if (name === "split_once" || name === "rsplit_once") return T("Pair");
      if (["Vec", "buf"].includes(s)) {
        if (["get", "pop", "remove", "swap_remove"].includes(name)) return t.a[0];
        if (["get_view", "get_cloned", "find", "try_pop"].includes(name)) return T("Option", t.a[0]);
        if (["index_of", "binary_search"].includes(name)) return T("u64");
        if (name === "find_index") return T("Option", T("u64"));
      }
      if (["Map", "OrderedMap", "SecureMap"].includes(s)) {
        if (["get_view", "get_cloned", "lookup", "remove", "shift_remove", "get_view_str"].includes(name)) return T("Option", t.a[1]);
        if (name === "get") return t.a[1];
        if (["keys", "keys_view"].includes(name)) return T("Vec", t.a[0]);
        if (["values", "values_view"].includes(name)) return T("Vec", t.a[1]);
      }
      if (s === "Set" && ["items", "items_view"].includes(name)) return T("Vec", t.a[0]);
      if (s === "Option" || s === "Result") {
        if (name === "ok") return T("Option", t.a[0]);
        if (name === "unwrap_or") return t.a[0];
      }
      // `try s.find(x)` keeps the plain type; `.ok()` of it is an Option.
      if (name === "ok") return T("Option", t);
      if (full && /^[A-Z]/.test(full.split(".").at(-2) ?? "") && (name === "new" || name === "with_capacity")) return { n: full.split(".").slice(0, -1).join("."), a: x.f.x.targs ?? x.f.targs ?? [] };
    }
    return undefined;
  }

  // Sums --------------------------------------------------------------------------------------
  len(st, x) {
    x = this.bare(x);
    if (x.e === "str") {
      if (x.v !== undefined) return K(LITERAL_BYTES(x.v));
      return A(this.lenAtom(st, x));
    }
    if (x.e === "list") return K(x.items.length);
    if (x.e === "listfor" && !x.test && x.over.e !== "range") return this.len(st, x.over);
    if (x.e === "index" && x.i.e === "range") {
      const whole = this.len(st, x.x);
      const to = x.i.b ? this.sum(st, x.i.b) : whole;
      return plus(to, x.i.a ? this.sum(st, x.i.a) : K(0), -1);
    }
    if (x.e === "call" && x.f.e === "field") {
      const full = dotted(x.f);
      if (SAME_TEXT.has(x.f.v) && x.args.length === 0) return this.len(st, x.f.x);
      if ((full === "std.bytes.of_str" || full === "std.text.ascii_lower_str" || full === "std.text.ascii_upper_str") && x.args.length === 1) return this.len(st, x.args[0]);
      if (/^(std\.)?Vec\.(filled|zeroed_u8)$/.test(full ?? "") && x.args[0]) return this.sum(st, x.args[0]);
    }
    const size = ["path", "field", "call", "index"].includes(x.e) && this.type(st, x)?.size;
    if (size?.e === "num") return K(size.v);
    if (x.e === "path") {
      const v = st.vars.get(x.v);
      if (v?.length) return v.length;
      if (!v) {
        const c = this.w.constant(this.ns, x.v);
        if (c) return this.len(st, c.x);
      }
    }
    if (x.e === "field") {
      const name = dotted(x);
      const c = name && !st.vars.has(name.split(".")[0]) && this.w.constant(this.ns, name);
      if (c) return this.len(st, c.x);
    }
    return A(this.lenAtom(st, x));
  }
  lenAtom(st, x) {
    const a = `len(${this.key(st, x)})`;
    this.mins.set(a, x.e === "call" && x.f.e === "field" && ["split", "splitn", "split_views"].includes(x.f.v) ? 1 : 0);
    this.tops.set(a, 2 ** 40);
    return a;
  }
  bare(x) {
    while (x.e === "mut" || x.e === "move" || x.e === "ask" || (x.e === "try" && x.x.e !== "block")) x = x.x;
    return x;
  }
  /** `x` as a sum, without looking for operations in it. */
  sum(st, x) {
    x = this.bare(x);
    switch (x.e) {
      case "num":
        return K(x.v);
      case "path": {
        const v = st.vars.get(x.v);
        if (v) return v.value ?? A(`${x.v}#${v.v}`);
        const c = this.w.constant(this.ns, x.v);
        if (c && c.x.e !== "call") return this.sum({ vars: new Map() }, c.x);
        return A(x.v);
      }
      case "bin": {
        if (x.op === "??") return this.either(st, x);
        if (x.op === "+" || x.op === "-") return plus(this.sum(st, x.a), this.sum(st, x.b), x.op === "+" ? 1 : -1);
        const a = this.sum(st, x.a);
        const b = this.sum(st, x.b);
        const ca = constant(a);
        const cb = constant(b);
        if (x.op === "*") {
          if (ca !== undefined) return times(b, ca);
          if (cb !== undefined) return times(a, cb);
        }
        if (ca !== undefined && cb !== undefined && cb !== 0 && x.op === "/") return K(Math.trunc(ca / cb));
        const at = `(${show(a)} ${x.op} ${show(b)})`;
        if (!this.mins.has(at) && this.floor(st, a)) {
          this.mins.set(at, 0);
          if (x.op === "%" && cb > 0) this.tops.set(at, cb - 1);
          if (x.op === "&" && cb >= 0) this.tops.set(at, cb);
          if (x.op === "/" && cb > 0) this.below.set(at, [a, cb]);
          if (x.op === ">>" && cb >= 0) this.below.set(at, [a, 2 ** cb]);
          if (x.op === "%" && cb === undefined) this.below.set(at, [plus(b, K(-1)), 1]);
        }
        return A(at);
      }
      case "field": {
        const name = dotted(x);
        if (name && !st.vars.has(name.split(".")[0])) {
          const c = this.w.constant(this.ns, name);
          if (c && c.x.e !== "call") return this.sum({ vars: new Map() }, c.x);
        }
        if (x.v === "len") return this.len(st, x.x);
        const a = this.key(st, x);
        const root = st.vars.get(this.place(x)?.root);
        const own = root?.fields?.get(a);
        if (own) return own;
        if (!this.mins.has(a) && !this.tops.has(a)) {
          const t = this.type(st, x);
          if (t) this.typed(a, t);
          this.spread(st, x, a, t);
        }
        return A(a);
      }
      case "index": {
        const a = this.key(st, x);
        const t = this.type(st, x);
        if (t) this.typed(a, t);
        return A(a);
      }
      case "call": {
        const f = x.f.e === "field" ? x.f.v : undefined;
        if (f === "len" && x.args.length === 0) return this.len(st, x.f.x);
        if (/^to_[iu]64$/.test(f ?? "") && this.whole(st, x.f.x)) {
          const v = this.sum(st, x.f.x);
          // A negative number becomes a huge one.
          if (f === "to_u64" && !this.floor(st, v)) return A(this.named(`${show(v)}.to_u64()`, T("u64")));
          return v;
        }
        if (/^to_[iu](8|16|32)$/.test(f ?? "")) {
          const v = this.sum(st, x.f.x);
          return this.fits(st, v, f.slice(3)) ? v : A(this.named(`${show(v)}.${f}()`, T(f.slice(3))));
        }
        const full = x.f.e === "field" ? dotted(x.f) : undefined;
        if (full === "within.less" || full === "within.less32") {
          const [a, b] = x.args.map((y) => this.sum(st, y));
          if (this.prove(st, plus(a, b, -1), 3)) return plus(a, b, -1);
          const at = `max(${show(plus(a, b, -1))}, 0)`;
          this.pairs.set(at, [true, plus(a, b, -1), K(0)]);
          this.mins.set(at, 0);
          return A(at);
        }
        if (full === "std.num.min" || full === "std.num.max" || (["min", "max"].includes(f) && x.args.length === 1 && !full?.startsWith("std."))) {
          const [a, b] = x.args.length === 2 ? x.args : [x.f.x, x.args[0]];
          const l = this.sum(st, a);
          const r = this.sum(st, b);
          const at = `${full?.endsWith("max") || f === "max" ? "max" : "min"}(${show(l)}, ${show(r)})`;
          if (!this.pairs.has(at)) this.pairs.set(at, [at.startsWith("max"), l, r]);
          const t = this.type(st, a) ?? this.type(st, b);
          if (at.startsWith("max") ? this.floor(st, l) || this.floor(st, r) : this.floor(st, l) && this.floor(st, r)) this.mins.set(at, 0);
          if (t) this.typed(at, t);
          return A(at);
        }
        if (full === "std.num.clamp" && x.args.length === 3) {
          const [, lo, hi] = x.args.map((a) => this.sum(st, a));
          const at = `clamp(${show(this.sum(st, x.args[0]))}, ${show(lo)}, ${show(hi)})`;
          this.pairs.set(at, ["clamp", lo, hi]);
          if (this.floor(st, lo)) this.mins.set(at, 0);
          return A(at);
        }
        const a = this.key(st, x);
        const t = this.type(st, x);
        if (t) this.typed(a, t);
        if (isText(this.type(st, x.f.x ?? { e: "none" })) && f === "floor_char_boundary") {
          this.pairs.set(a, [false, this.sum(st, x.args[0]), this.len(st, x.f.x)]);
          this.mins.set(a, 0);
        }
        return A(a);
      }
      case "neg":
        return times(this.sum(st, x.x), -1);
      case "if":
      case "match":
      case "catch":
        return this.either(st, x);
      default:
        return A(this.named(this.key(st, x), this.type(st, x)));
    }
  }
  /** A choice between values in the middle of an expression: a name with the bounds every choice has. */
  either(st, x) {
    const known = this.chosen.get(x)?.get(st.facts.length);
    if (known) return A(known);
    const t = this.type(st, x);
    const name = "choice ";
    const s = st.copy();
    const before = s.facts.length;
    const cuts = s.cuts.length;
    this.quiet++;
    const ok = this.numeric(t) || t === undefined ? this.shaped(s, name, x, t) : false;
    this.quiet--;
    if (!ok || s.gone || !s.vars.get(name)) return A(this.named(this.key(st, x), t));
    const v = s.vars.get(name);
    const a = `${name}#${v.v}`;
    for (const f of s.facts.slice(Math.max(0, before - 2))) if (f.has(a)) this.learn(st, f);
    for (const c of s.cuts.slice(cuts)) if (c[1].has(a)) st.cuts.push(c);
    if (t) this.typed(a, t);
    if (!this.chosen.has(x)) this.chosen.set(x, new Map());
    this.chosen.get(x).set(st.facts.length, a);
    return v.value ?? A(a);
  }
  named(a, type) {
    if (type) this.typed(a, type);
    return a;
  }
  whole(st, x) {
    const t = short(this.type(st, x));
    return t !== "f64" && t !== "f32";
  }
  spread(st, x, a, t) {
    // An integer of the contract is one JavaScript holds exactly.
    const owner = this.type(st, x.x);
    if (!t || !["i64", "u64"].includes(short(t))) return;
    if (/^contracts\./.test(owner?.n ?? "") || this.ns === "contracts") this.tops.set(a, SAFE);
    else if (this.w.json.has(owner?.n?.includes(".") ? owner.n : `${this.ns}.${owner?.n}`)) this.wild.add(a);
  }
  floor(st, a) {
    return this.prove(st, a, 1);
  }
  fits(st, v, type) {
    return TOP[type] !== undefined && this.prove(st, plus(K(TOP[type]), v, -1), 2) && this.prove(st, v, 2);
  }

  // Proofs ------------------------------------------------------------------------------------
  /** Whether `goal` can be shown not to be negative. */
  prove(st, goal, depth = 4) {
    if (st.gone) return true;
    this.steps = 0;
    return this.holds(st, goal, depth);
  }
  holds(st, goal, depth) {
    this.steps++;
    let low = 0;
    let bad;
    for (const [k, v] of goal) {
      if (k === "") low += v;
      else if (v > 0) {
        const min = this.mins.get(k);
        if (min === undefined) bad ??= k;
        else low += v * min;
      } else {
        const top = this.tops.get(k);
        if (top === undefined || top > 2 ** 39) bad = k;
        else low += v * top;
      }
    }
    if (bad === undefined && low >= 0) return true;
    if (depth === 0 || this.steps > 900) return false;
    // What bounds the term in the way.
    for (const [k, v] of goal) {
      if (k === "") continue;
      if (v < 0) {
        const pair = this.pairs.get(k);
        if (pair) {
          const [max, a, b] = pair;
          const over = (side) => this.holds(st, plus(plus(goal, A(k), -v), side, v), depth - 1);
          if (max === "clamp") {
            if (this.holds(st, plus(plus(goal, A(k), -v), b, v), depth - 1)) return true;
          } else if (max ? over(a) && over(b) : over(a) || over(b)) return true;
        }
        const under = this.below.get(k);
        if (under && this.holds(st, times(plus(times(plus(goal, A(k), -v), under[1]), under[0], v), 1), depth - 1)) return true;
      } else {
        const pair = this.pairs.get(k);
        if (pair) {
          const [max, a, b] = pair;
          const over = (side) => this.holds(st, plus(plus(goal, A(k), -v), side, v), depth - 1);
          if (max === "clamp" ? over(a) : max ? over(a) || over(b) : over(a) && over(b)) return true;
        }
      }
    }
    for (const f of st.facts) {
      let use = 0;
      for (const [k, v] of goal) if (k !== "" && f.has(k) && Math.sign(f.get(k)) === Math.sign(v)) use = Math.max(use, Math.min(4096, Math.ceil(v / f.get(k))));
      if (use > 0 && this.holds(st, plus(goal, f, -use), depth - 1)) return true;
    }
    return false;
  }
  learn(st, fact) {
    if (st.gone) return;
    const c = constant(fact);
    if (c !== undefined) {
      if (c < 0) st.gone = true;
      return;
    }
    const s = show(fact);
    for (const f of st.facts) if (show(f) === s) return;
    st.facts.push(fact);
    if (st.facts.length > MAX_FACTS) st.facts.shift();
  }
  /** `at` is where a character of the text at `key` begins, or its end. */
  cutAt(st, key, at) {
    st.cuts.push([key, at]);
    if (st.cuts.length > 60) st.cuts.shift();
  }
  isCut(st, x, at) {
    x = this.bare(x);
    if (constant(at) === 0) return true;
    const whole = this.len(st, x);
    if (constant(plus(at, whole, -1)) === 0) return true;
    if (x.e === "str" && x.v !== undefined && /^[\x00-\x7f]*$/.test(x.v)) return true;
    const key = this.key(st, x);
    for (const [k, c] of st.cuts) if (k === key && constant(plus(at, c, -1)) === 0) return true;
    // A cut of a part is a cut of the whole.
    const only = [...at];
    if (only.length === 1 && only[0][0].startsWith("min(")) {
      const [, a, b] = this.pairs.get(only[0][0]) ?? [];
      if (a && this.isCut(st, x, a) && this.isCut(st, x, b)) return true;
    }
    if (only.length === 1 && only[0][0].startsWith(".floor_char_boundary(")) return only[0][0].startsWith(`.floor_char_boundary(${this.deepKey(st, x)},`);
    return false;
  }

  // Conditions --------------------------------------------------------------------------------
  assume(st, x, yes) {
    x = this.bare(x);
    if (st.gone) return;
    if (x.e === "not") return this.assume(st, x.x, !yes);
    if (x.e === "path" && (x.v === "true" || x.v === "false")) {
      if ((x.v === "true") !== yes) st.gone = true;
      return;
    }
    if (x.e === "path") {
      const v = st.vars.get(x.v);
      if (v?.test) for (const [facts, cuts] of [v.test[yes ? 0 : 1]]) {
        for (const f of facts) this.learn(st, f);
        for (const [k, at] of cuts) this.cutAt(st, k, at);
      }
      return;
    }
    if (x.e === "bin" && (x.op === "&&" || x.op === "||")) {
      if ((x.op === "&&") === yes) {
        this.assume(st, x.a, yes);
        this.assume(st, x.b, yes);
        return;
      }
      // One of the two holds.
      const left = st.copy();
      this.assume(left, x.a, yes);
      const right = st.copy();
      this.assume(right, x.a, !yes);
      this.assume(right, x.b, yes);
      const joined = this.join(st, [left, right]);
      Object.assign(st, { facts: joined.facts, cuts: joined.cuts, gone: joined.gone });
      return;
    }
    if (x.e === "bin" && ["==", "!=", "<", "<=", ">", ">="].includes(x.op)) return this.compare(st, x, yes);
    if (x.e === "is") {
      if (yes) this.match(st, x.x, x.pat);
      else if (x.pat.p === "variant") this.miss(st, x.x, x.pat);
      return;
    }
    if (x.e === "call" && x.f.e === "field") {
      const on = x.f.x;
      const name = x.f.v;
      if (name === "is_empty") {
        const n = this.len(st, on);
        this.learn(st, yes ? times(n, -1) : plus(n, K(-1)));
        return;
      }
      const full = dotted(x.f);
      if (yes && (name === "starts_with" || name === "ends_with") && x.args.length === 1) {
        const n = this.len(st, x.args[0]);
        const all = this.len(st, on);
        this.learn(st, plus(all, n, -1));
        this.cutAt(st, this.key(st, on), name === "starts_with" ? n : plus(all, n, -1));
        return;
      }
      if (yes && name === "is_char_boundary" && x.args.length === 1) {
        const at = this.sum(st, x.args[0]);
        this.cutAt(st, this.key(st, on), at);
        this.learn(st, plus(this.len(st, on), at, -1));
        return;
      }
      if (yes && (full === "std.text.matches_at" || name === "matches_at")) {
        const [s, at, what] = full === "std.text.matches_at" ? x.args : [on, ...x.args];
        const from = this.sum(st, at);
        const to = plus(from, this.len(st, what));
        this.learn(st, plus(this.len(st, s), to, -1));
        const k = this.key(st, s);
        this.cutAt(st, k, from);
        this.cutAt(st, k, to);
        return;
      }
      if (yes && (name === "contains" || name === "contains_str") && isText(this.type(st, on)) && x.args.length === 1) {
        this.learn(st, plus(this.len(st, on), this.len(st, x.args[0]), -1));
        return;
      }
      if (yes && name === "contains" && ["Vec", "Map", "Set"].includes(short(this.type(st, on)))) this.learn(st, plus(this.len(st, on), K(-1)));
      const vec = ["Vec", "buf"].includes(short(this.type(st, on)));
      if (yes && vec && (name === "any")) this.learn(st, plus(this.len(st, on), K(-1)));
    }
    // A function that is one condition over its parameters says what the condition says.
    if (x.e === "call") {
      const f = this.callee(st, x);
      const only = f?.body?.body.length === 1 && f.ret?.n === "bool" ? f.body.body[0] : undefined;
      if (only && !this.inside && ["bin", "not", "is", "call"].includes(only.e)) {
        const args = x.f.e === "field" && f.params.length === x.args.length + 1 ? [x.f.x, ...x.args] : x.args;
        if (args.length !== f.params.length) return;
        this.inside = true;
        const byName = new Map(f.params.map((p, i) => [p.name, args[i]]));
        try {
          this.assume(st, swap(only, byName), yes);
        } finally {
          this.inside = false;
        }
      }
    }
  }
  compare(st, x, yes) {
    const flip = { "==": "!=", "!=": "==", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };
    const op = yes ? x.op : flip[x.op];
    const [a, b] = [this.bare(x.a), this.bare(x.b)];
    // Text equal to a literal has its length.
    if (op === "==" || op === "!=") {
      for (const [l, r] of [[a, b], [b, a]])
        if (r.e === "str" && r.v !== undefined) {
          const n = this.len(st, l);
          if (op === "==") {
            this.learn(st, plus(n, K(LITERAL_BYTES(r.v)), -1));
            this.learn(st, plus(K(LITERAL_BYTES(r.v)), n, -1));
          } else if (r.v === "") this.learn(st, plus(n, K(-1)));
          return;
        }
      if (op === "==" && isText(this.type(st, a)) && isText(this.type(st, b))) {
        this.learn(st, plus(this.len(st, a), this.len(st, b), -1));
        this.learn(st, plus(this.len(st, b), this.len(st, a), -1));
        return;
      }
      // An ASCII byte is a whole character.
      for (const [l, r] of [[a, b], [b, a]]) {
        const at = this.byteAt(st, l);
        const c = at && constant(this.sum(st, r));
        if (at && op === "==" && c !== undefined && c < 128) {
          this.cutAt(st, at[0], at[1]);
          this.cutAt(st, at[0], plus(at[1], K(1)));
        }
      }
    }
    if (["bool", "f64", "str"].includes(short(this.type(st, a))) || a.e === "path" && /^(true|false)$/.test(a.v)) return;
    const l = this.sum(st, a);
    const r = this.sum(st, b);
    if (op === "<") this.learn(st, plus(plus(r, l, -1), K(-1)));
    if (op === "<=") this.learn(st, plus(r, l, -1));
    if (op === ">") this.learn(st, plus(plus(l, r, -1), K(-1)));
    if (op === ">=") this.learn(st, plus(l, r, -1));
    if (op === "==") {
      this.learn(st, plus(l, r, -1));
      this.learn(st, plus(r, l, -1));
    }
    if (op === "!=") {
      const up = plus(l, r, -1);
      const down = plus(r, l, -1);
      if (this.prove(st, up, 2)) this.learn(st, plus(up, K(-1)));
      else if (this.prove(st, down, 2)) this.learn(st, plus(down, K(-1)));
    }
  }
  byteAt(st, x) {
    if (x.e === "call" && x.f.e === "field" && x.f.v === "byte" && x.args.length === 1) return [this.key(st, x.f.x), this.sum(st, x.args[0])];
    if (x.e === "index" && x.i.e !== "range" ) return [this.key(st, x.x), this.sum(st, x.i)];
    if (x.e === "path") return st.vars.get(x.v)?.byteOf;
    return undefined;
  }

  /** A position some text was searched for: the text, and how much is there. */
  position(st, x) {
    x = this.bare(x);
    if (x.e === "call" && x.f.e === "field" && (x.f.v === "ok" || x.f.v === "to_u64")) return this.position(st, x.f.x);
    if (x.e !== "call") return undefined;
    const name = x.f.v;
    if (x.f.e === "field" && POSITIONS.has(name)) {
      const full = dotted(x.f);
      const [s, ...rest] = full?.startsWith("std.text.") ? x.args : [x.f.x, ...x.args];
      if (!s) return undefined;
      const t = this.type(st, s);
      if (short(t) === "Vec" && name === "find") return undefined;
      const needle = ["find", "rfind", "find_from", "find_fold_from"].includes(name) && rest[0] ? this.len(st, rest[0]) : undefined;
      return { s, needle, some: !name.startsWith("skip") && !name.startsWith("rskip"), from: ["find_from", "skip_bytes", "find_fold_from"].includes(name) ? rest[name === "skip_bytes" ? 0 : 1] : undefined };
    }
    if (x.f.e === "field" && ["find_index", "index_of", "binary_search"].includes(name)) {
      const t = this.type(st, x.f.x);
      if (short(t) === "Vec" || t === undefined) return { s: x.f.x, needle: K(1), vec: true };
    }
    return undefined;
  }
  /** What `x` having the shape of `pat` says; binds its names. */
  match(st, x, pat) {
    x = this.bare(x);
    if (pat.p === "or") {
      const states = pat.any.map((p) => {
        const s = st.copy();
        this.match(s, x, p);
        return s;
      });
      const joined = this.join(st, states);
      Object.assign(st, joined);
      for (const p of pat.any) for (const n of names(p)) if (!st.vars.has(n)) this.bind(st, n);
      return;
    }
    const inner = pat.p === "variant" ? pat.parts[0] : pat.p === "record" && pat.fields.length === 1 ? pat.fields[0][1] : undefined;
    const kind = pat.name?.split(".").pop();
    if ((kind === "Some" || kind === "Ok") && inner) {
      if (inner.p === "bind" && inner.name !== "_") {
        const t = this.type(st, x);
        const type = short(t) === "Option" || short(t) === "Result" ? t.a[0] : x.e === "try" || kind === "Ok" ? t : undefined;
        this.name(st, inner.name, x, type);
        return;
      }
      this.bindAll(st, inner, short(this.type(st, x)) === "Option" ? this.type(st, x).a[0] : undefined);
      return;
    }
    if (kind === "Some" || kind === "Ok") {
      const p = this.position(st, x);
      if (p?.needle && p.some) this.learn(st, plus(this.len(st, p.s), p.needle, -1));
      this.found(st, x);
      return;
    }
    if (pat.p === "bind") {
      if (pat.name !== "_") this.name(st, pat.name, x, this.type(st, x));
      return;
    }
    if (pat.p === "lit") return this.assume(st, { e: "bin", op: "==", a: x, b: typeof pat.v === "number" ? { e: "num", v: pat.v } : { e: "str", v: pat.v, parts: [pat.v] } }, true);
    if (pat.p === "tuple") {
      if (x.e === "tuple") return pat.parts.forEach((p, i) => x.items[i] && this.match(st, x.items[i], p));
      const t = this.type(st, x);
      const made = this.summary(st, x);
      pat.parts.forEach((p, i) => {
        if (p.p === "bind" && p.name !== "_") {
          const at = this.bind(st, p.name, t?.n === "tuple" ? t.a[i] : undefined);
          if (made?.parts?.[i]) this.promise(st, x, made.parts[i], A(at));
        } else this.bindAll(st, p, t?.n === "tuple" ? t.a[i] : undefined);
      });
      return;
    }
    const t = this.type(st, x);
    const fields = this.w.fieldsOf(t, this.ns);
    if (pat.p === "variant") pat.parts.forEach((p, i) => this.bindAll(st, p, fields?.get(`${kind}.${i}`) ?? firstOf(fields, kind)));
    if (pat.p === "record") for (const [f, p] of pat.fields) this.bindAll(st, p, fields?.get(`${kind}.${f}`) ?? fields?.get(f));
  }
  found(st, x) {
    // `v.get_view(i) is .Some(_)` puts `i` inside.
    if (x.e === "call" && x.f.e === "field" && ["get_view", "get_cloned", "get", "try_remove"].includes(x.f.v) && x.args.length === 1) {
      const t = short(this.type(st, x.f.x));
      if (t === "Vec" || t === "buf") this.learn(st, plus(plus(this.len(st, x.f.x), this.sum(st, x.args[0]), -1), K(-1)));
    }
    if (x.e === "call" && x.f.e === "field" && x.f.v === "ok") this.found(st, this.bare(x.f.x));
  }
  miss() {}
  /** Binds `name` to the value of `x`. */
  name(st, name, x, type) {
    x = this.bare(x);
    this.found(st, x);
    const p = this.position(st, x);
    if (p) {
      const at = A(this.bind(st, name, T("u64")));
      const n = this.len(st, p.s);
      this.learn(st, plus(plus(n, at, -1), p.needle ?? K(0), -1));
      if (p.from) {
        const from = this.sum(st, p.from);
        if (this.prove(st, plus(n, from, -1), 2) || p.some) this.learn(st, plus(at, from, -1));
      }
      if (!p.vec) {
        const k = this.key(st, p.s);
        if (p.some) this.cutAt(st, k, at);
        if (p.some && p.needle) this.cutAt(st, k, plus(at, p.needle));
      }
      return;
    }
    const s = short(type);
    if (UNSIGNED.has(s) || SIGNED.has(s) || (type === undefined && ["bin", "num", "path", "field"].includes(x.e))) {
      const v = this.sum(st, x);
      const v2 = this.bind(st, name, type, v);
      const at = this.byteAt(st, x);
      if (at) st.vars.get(name).byteOf = at;
      const made = this.summary(st, x);
      if (made) this.promise(st, x, made, v);
      void v2;
      return;
    }
    const made = this.summary(st, x);
    const id = this.bind(st, name, type);
    const v = st.vars.get(name);
    if (type === undefined || isText(type) || isBytes(type)) {
      const simple = x.e === "str" || x.e === "list" || (x.e === "index" && x.i.e === "range") || (x.e === "listfor") || (x.e === "call" && x.f.e === "field" && (SAME_TEXT.has(x.f.v) || /of_str|_lower_str|filled|zeroed_u8/.test(x.f.v)));
      if (simple) {
        const n = this.len(st, x);
        const own = A(`len(${id})`);
        this.mins.set(`len(${id})`, 0);
        this.tops.set(`len(${id})`, 2 ** 40);
        this.learn(st, plus(n, own, -1));
        this.learn(st, plus(own, n, -1));
        // The same text under another name keeps its places.
        const from = x.e === "call" && x.args.length === 0 ? this.bare(x.f.x) : x;
        if (x.e === "call" && x.args.length === 0) for (const [k, c] of st.cuts.slice()) if (k === this.key(st, from)) this.cutAt(st, id, c);
      }
      if (x.e === "call" && x.f.e === "field" && ["split", "splitn", "split_views"].includes(x.f.v)) this.learn(st, plus(A(`len(${id})`), K(-1)));
      this.mins.set(`len(${id})`, 0);
      this.tops.set(`len(${id})`, 2 ** 40);
    }
    if (type?.n === "bool" && ["bin", "not", "call", "is"].includes(x.e)) {
      const yes = st.copy();
      yes.facts = [];
      yes.cuts = [];
      const no = yes.copy();
      this.assume(yes, x, true);
      this.assume(no, x, false);
      v.test = [[yes.facts, yes.cuts], [no.facts, no.cuts]];
    }
    if (made) this.promise(st, x, made, A(id));
  }
  bindAll(st, pat, type) {
    if (pat.p === "bind") {
      if (pat.name !== "_") this.bind(st, pat.name, type);
      return;
    }
    if (pat.p === "tuple") return pat.parts.forEach((p, i) => this.bindAll(st, p, type?.n === "tuple" ? type.a[i] : undefined));
    if (pat.p === "variant") {
      const kind = pat.name.split(".").pop();
      const fields = this.w.fieldsOf(type, this.ns);
      return pat.parts.forEach((p, i) => this.bindAll(st, p, ["Some", "Ok"].includes(kind) ? type?.a?.[0] : fields?.get(`${kind}.${i}`) ?? firstOf(fields, kind)));
    }
    if (pat.p === "record") {
      const kind = pat.name.split(".").pop();
      const fields = this.w.fieldsOf(type, this.ns);
      return pat.fields.forEach(([f, p]) => this.bindAll(st, p, fields?.get(`${kind}.${f}`) ?? fields?.get(f)));
    }
    if (pat.p === "or") for (const p of pat.any) this.bindAll(st, p, type);
  }

  // What functions promise ---------------------------------------------------------------------
  summary(st, x) {
    x = this.bare(x);
    if (x.e === "call" && x.f.e === "field" && x.f.v === "ok") return this.summary(st, x.f.x);
    if (x.e === "bin" && x.op === "??") return undefined;
    if (x.e !== "call") return undefined;
    const f = this.callee(st, x);
    return f && this.w.summaries.get(f.id);
  }
  args(f, x) {
    return x.f.e === "field" && f.params.length === x.args.length + 1 ? [x.f.x, ...x.args] : x.args;
  }
  promise(st, x, made, value) {
    x = this.bare(x);
    while (x.e === "call" && x.f.e === "field" && x.f.v === "ok") x = this.bare(x.f.x);
    const f = this.callee(st, x);
    const args = this.args(f, x);
    for (const p of made.list ?? []) {
      let arg = args[p.of];
      if (!arg) continue;
      if (p.path) arg = { e: "field", x: arg, v: p.path, line: x.line, at: x.at };
      if (p.when !== undefined) {
        if (!args[p.when] || !this.prove(st, plus(this.len(st, arg), this.sum(st, args[p.when]), -1), 3)) continue;
        if (p.kind === "cut" && !this.isCut(st, arg, this.sum(st, args[p.when]))) continue;
      }
      if (p.kind === "len") this.learn(st, plus(plus(this.len(st, arg), value, -1), K(-(p.less ?? 0))));
      if (p.kind === "min") this.learn(st, plus(value, this.sum(st, arg), -1));
      if (p.kind === "cut") this.cutAt(st, this.key(st, arg), value);
    }
  }

  // Joining paths ------------------------------------------------------------------------------
  /** The state after one of `states`, all of which began as `base`. */
  join(base, states) {
    const live = states.filter((s) => !s.gone);
    if (live.length === 0) {
      const out = base.copy();
      out.gone = true;
      return out;
    }
    if (live.length === 1) {
      const out = live[0].copy();
      for (const k of out.vars.keys()) if (!base.vars.has(k)) out.vars.delete(k);
      for (const [k, v] of base.vars) if (!out.vars.has(k)) out.vars.set(k, v);
      return out;
    }
    const out = base.copy();
    const merged = [];
    for (const [name, v] of base.vars) {
      const seen = live.map((s) => s.vars.get(name) ?? v);
      if (seen.every((s) => s === seen[0])) {
        out.vars.set(name, seen[0]);
        continue;
      }
      if (seen.every((s) => s.v === seen[0].v && show(s.value ?? K(0)) === show(seen[0].value ?? K(0)))) {
        // Only something inside changed: give each path that did a new version.
        const paths = new Map();
        for (const s of seen) for (const [k, n] of s.paths ?? []) if (!seen.every((o) => o.paths?.get(k) === n)) paths.set(k, ++this.fresh);
          else paths.set(k, n);
        out.vars.set(name, { ...seen[0], deep: ++this.fresh, paths });
        continue;
      }
      const id = this.bind(out, name, v.type);
      merged.push([name, id, seen]);
    }
    const before = base.facts.length;
    const known = new Set(base.facts.map(show));
    const everywhere = (fact) => live.every((s) => this.prove(s, fact, 3));
    const seenFacts = new Set();
    for (const s of live)
      for (const f of s.facts.slice(Math.max(0, before - 4))) {
        const k = show(f);
        if (known.has(k) || seenFacts.has(k)) continue;
        seenFacts.add(k);
        if (everywhere(f)) out.facts.push(f);
      }
    for (const [name, id, seen] of merged) {
      const values = seen.map((s) => s.value ?? A(`${name}#${s.v}`));
      if (this.types && !this.numeric(seen[0].type) && seen[0].type !== undefined) {
        // Text or a list: a bound of its length that every path has.
        const lens = seen.map((s) => A(`len(${name}#${s.v})`));
        this.mins.set(`len(${id})`, 0);
        this.tops.set(`len(${id})`, 2 ** 40);
        for (const low of [1, 2]) if (live.every((s, i) => this.prove(s, plus(lens[i], K(-low)), 2))) this.learn(out, plus(A(`len(${id})`), K(-low)));
        continue;
      }
      for (const c of this.candidates(live, values, name)) {
        if (live.every((s, i) => this.prove(s, plus(c.rest, values[i], c.sign), 3))) this.learn(out, plus(c.rest, A(id), c.sign));
      }
      const keys = new Set(live.flatMap((s) => s.cuts.map(([k]) => k)));
      for (const k of keys) if (live.every((s, i) => this.cutBy(s, k, values[i]))) this.cutAt(out, k, A(id));
    }
    out.cuts.push(...live[0].cuts.filter(([k, at]) => live.every((s) => this.cutBy(s, k, at)) && !base.cuts.some(([k2, a2]) => k2 === k && show(a2) === show(at))));
    return out;
  }
  numeric(t) {
    const s = short(t);
    return UNSIGNED.has(s) || SIGNED.has(s);
  }
  cutBy(st, key, at) {
    if (constant(at) === 0) return true;
    if (show(at) === `len(${key})`) return true;
    return st.cuts.some(([k, c]) => k === key && constant(plus(at, c, -1)) === 0);
  }
  /** Bounds worth trying for a variable: whatever a fact of some path puts beside its value there. */
  candidates(states, values, name) {
    const out = new Map();
    const add = (rest, sign) => {
      const k = `${show(rest)} ${sign}`;
      if (!out.has(k)) out.set(k, { rest, sign });
    };
    states.forEach((s, i) => {
      const v = values[i];
      const own = [...v.keys()].filter((k) => k !== "");
      const atom = own.length === 1 && v.get(own[0]) === 1 ? own[0] : undefined;
      if (atom)
        for (const f of s.facts) {
          const n = f.get(atom);
          if (n !== 1 && n !== -1) continue;
          // n * atom + rest >= 0, and atom = value - c.
          const rest = plus(f, A(atom), -n);
          const shifted = plus(rest, K(v.get("") ?? 0), -n);
          if (![...shifted.keys()].some((k) => k.startsWith(`${name}#`))) {
            add(shifted, n);
            if (n === -1) add(plus(shifted, K(1)), n);
          }
        }
      if (/^len\(/.test(atom ?? "")) add(A(atom), -1);
      if (![...v.keys()].some((k) => k.startsWith(`${name}#`))) {
        add(v, -1);
        add(times(v, -1), 1);
      }
    });
    return [...out.values()].slice(0, 40);
  }

  // Statements ---------------------------------------------------------------------------------
  block(st, body) {
    for (const s of body) this.go(st, s);
  }
  scoped(st, body) {
    const inner = st.copy();
    this.block(inner, body);
    return inner;
  }
  site(st, x, kind, goals, text, origin, fix) {
    if (st.gone) return;
    origin ??= { file: this.fn.file, at: x.at, end: x.end, kind, fix };
    let open = goals.filter((g) => g !== undefined && !(g.cut ? this.isCut(st, g.cut, g.at) : this.prove(st, g)));
    if (open.length && this.quiet === 0) open = this.pass(st, open, x, origin);
    if (this.quiet === 0) this.report({ line: x.line, at: x.at, kind, proved: open.length === 0, origin, open: open.map((g) => (g.cut ? `${show(g.at)} is a cut of ${this.key(st, g.cut)}` : `${show(g)} >= 0`)), text });
    // Past it, it held.
    for (const g of goals) if (g && !g.cut) this.learn(st, g);
      else if (g?.cut) this.cutAt(st, this.key(st, g.cut), g.at);
  }
  /** Hands what speaks only of parameters to the callers. */
  pass(st, open, x, origin) {
    if (!this.w.pass || this.fn.owner || this.fn.name === "main") return open;
    const left = [];
    for (const g of open) {
      const at = g.cut ? g.at : g;
      const terms = [];
      let ok = true;
      for (const [k, n] of at) {
        if (k === "") {
          terms.push({ n, k: "one" });
          continue;
        }
        const i = this.params.findIndex((p) => k === p.id);
        const l = this.params.findIndex((p) => k === `len(${p.id})`);
        const f = this.params.findIndex((p) => k.startsWith(`${p.id}.`) && /^[.\w]+$/.test(k.slice(p.id.length)));
        const lf = this.params.findIndex((p) => k.startsWith(`len(${p.id}.`) && /^[.\w]+\)$/.test(k.slice(p.id.length + 4)));
        if (i >= 0) terms.push({ n, k: "arg", i });
        else if (l >= 0) terms.push({ n, k: "len", i: l });
        else if (f >= 0) terms.push({ n, k: "arg", i: f, path: k.slice(this.params[f].id.length + 1).split(".") });
        else if (lf >= 0) terms.push({ n, k: "len", i: lf, path: k.slice(this.params[lf].id.length + 5, -1).split(".") });
        else ok = false;
      }
      let cut;
      if (g.cut) {
        const key = this.key(st, this.bare(g.cut));
        cut = this.params.findIndex((p) => key === p.id);
        if (cut < 0) ok = false;
      }
      if (!ok || terms.every((t) => t.k === "one")) left.push(g);
      else this.asked.push({ terms, cut, line: x.line, origin });
    }
    return left;
  }
  demands(st, x) {
    const f = this.callee(st, x);
    if (!f) return;
    this.w.called.add(f.id);
    const list = this.w.demands.get(f.id);
    if (!list) return;
    const args = this.args(f, x);
    for (const d of list) {
      if (d.most !== undefined) {
        if (!args[d.i]) continue;
        const v = this.sum(st, args[d.i]);
        const size = [...v].reduce((n, [k, m]) => n + (k === "" ? Math.abs(m) : Math.abs(m) * this.reach(st, k)), 0);
        if (this.outside(v) && size > d.most) this.site(st, x, "wide", [plus(K(-1), new Map())], `${f.plain} line ${d.line} takes ${d.most.toExponential(1)}, this reaches ${size.toExponential(1)}`);
        else this.asks(v, d.most, x);
        continue;
      }
      const goal = d.terms.reduce((sum, t) => {
        if (t.k === "one") return plus(sum, K(t.n));
        let a = args[t.i];
        if (!a) return plus(sum, A(`missing#${++this.fresh}`), t.n);
        for (const p of t.path ?? []) a = { e: "field", x: a, v: p, line: x.line, at: x.at };
        return plus(sum, t.k === "arg" ? this.sum(st, a) : this.len(st, a), t.n);
      }, K(0));
      this.site(st, x, "call", [d.cut === undefined ? goal : args[d.cut] ? { cut: args[d.cut], at: goal } : undefined], `${f.plain} line ${d.line}`, d.origin);
    }
  }

  go(st, x) {
    if (!x || st.gone) return;
    switch (x.e) {
      case "let": {
        this.value(st, x.x);
        const x2 = this.bare(x.x);
        if (x.pat.p === "bind") {
          if (x.pat.name === "_") return;
          const type = x.type ?? this.type(st, x2);
          if (this.shaped(st, x.pat.name, x2, type)) return;
          this.name(st, x.pat.name, x2, type);
        } else {
          if (x.other) {
            const no = st.copy();
            this.block(no, x.other.body);
          }
          this.match(st, x2, x.pat);
        }
        return;
      }
      case "assign":
        return this.assign(st, x);
      case "assert": {
        this.value(st, x.x);
        const goal = this.asGoal(st, x.x);
        this.site(st, x, "assert", goal ?? [plus(K(-1), new Map())]);
        this.assume(st, x.x, true);
        st.gone = this.bare(x.x).v === "false";
        return;
      }
      default:
        this.value(st, x);
    }
  }
  asGoal(st, x) {
    x = this.bare(x);
    if (x.e === "bin" && x.op === "&&") {
      const a = this.asGoal(st, x.a);
      const b = this.asGoal(st, x.b);
      return a && b && [...a, ...b];
    }
    if (x.e === "bin" && ["<", "<=", ">", ">="].includes(x.op)) {
      const l = this.sum(st, x.a);
      const r = this.sum(st, x.b);
      if (x.op === "<") return [plus(plus(r, l, -1), K(-1))];
      if (x.op === "<=") return [plus(r, l, -1)];
      if (x.op === ">") return [plus(plus(l, r, -1), K(-1))];
      return [plus(l, r, -1)];
    }
    if (x.e === "not" && x.x.e === "call" && x.x.f.v === "is_empty") return [plus(this.len(st, x.x.f.x), K(-1))];
    return undefined;
  }
  /** `let n = if ... { a } else { b }` and `x ?? y`: the bounds both sides have. */
  shaped(st, name, x, type) {
    if (type !== undefined && !this.numeric(type)) return false;
    let sides;
    if (x.e === "bin" && x.op === "??") {
      const a = st.copy();
      const b = st.copy();
      this.name(a, name, x.a, this.numeric(type) ? type : T("u64"));
      this.name(b, name, x.b, type);
      if (b.gone || ["return", "break", "continue", "fail"].includes(this.bare(x.b).e)) {
        Object.assign(st, a);
        return true;
      }
      sides = [a, b];
    } else if (x.e === "if" && x.other) {
      const a = st.copy();
      this.assume(a, x.test, true);
      const b = st.copy();
      this.assume(b, x.test, false);
      this.quiet++;
      this.tail(a, x.then.body, name, type);
      this.tail(b, x.other.body, name, type);
      this.quiet--;
      sides = [a, b];
    } else if (x.e === "catch") {
      const a = st.copy();
      this.name(a, name, x.x.e === "try" && x.x.x.e === "block" ? x.x.x.body.at(-1) : x.x, type);
      sides = [a, ...x.arms.map((arm) => {
        const s = st.copy();
        this.bindAll(s, arm.pat);
        this.quiet++;
        this.tail(s, arm.x.e === "block" ? arm.x.body : [arm.x], name, type);
        this.quiet--;
        return s;
      })];
    } else if (x.e === "match") {
      this.quiet++;
      sides = x.arms.map((arm) => {
        const s = st.copy();
        this.match(s, x.x, arm.pat);
        if (arm.guard) this.assume(s, arm.guard, true);
        this.tail(s, arm.x.e === "block" ? arm.x.body : [arm.x], name, type);
        return s;
      });
      this.quiet--;
    } else return false;
    const base = st.copy();
    base.vars.set(name, { v: -1, type });
    const out = this.join(base, sides);
    if (!out.vars.get(name) || out.vars.get(name).v === -1) this.bind(out, name, type);
    Object.assign(st, out);
    return true;
  }
  tail(st, body, name, type) {
    for (const s of body.slice(0, -1)) this.go(st, s);
    const last = body.at(-1);
    if (!last || st.gone) return;
    if (["return", "break", "continue", "fail"].includes(last.e)) {
      this.value(st, last);
      st.gone = true;
      return;
    }
    if (["let", "assign", "while", "for"].includes(last.e)) return this.go(st, last);
    const x = this.bare(last);
    this.value(st, x);
    if (!this.shaped(st, name, x, type)) this.name(st, name, x, type ?? this.type(st, x));
  }
  assign(st, x) {
    this.value(st, x.x);
    if (x.to.e === "path" && x.to.v === "_") return;
    this.value(st, x.to, true);
    const type = this.type(st, x.to);
    if (x.op !== "=") {
      const op = x.op.slice(0, -1);
      const both = { e: "bin", op, a: x.to, b: x.x, line: x.line, at: x.at };
      this.arithmetic(st, both);
      const v = this.sum(st, both);
      this.change(st, x.to);
      this.put(st, x.to, v, type);
      return;
    }
    const value = this.bare(x.x);
    if (x.to.e === "path" && st.vars.has(x.to.v)) {
      const old = st.vars.get(x.to.v);
      if (this.shaped(st, x.to.v, value, old.type ?? type)) return;
      this.name(st, x.to.v, value, old.type ?? this.type(st, value));
      return;
    }
    if (this.numeric(type)) {
      const v = this.sum(st, value);
      this.change(st, x.to);
      this.put(st, x.to, v, type);
      return;
    }
    const n = type && (isText(type) || isBytes(type)) && ["str", "list", "path", "field"].includes(value.e) ? this.len(st, value) : undefined;
    this.change(st, x.to, x.to.e === "index");
    if (n && x.to.e !== "index") {
      const own = this.len(st, x.to);
      this.learn(st, plus(n, own, -1));
      this.learn(st, plus(own, n, -1));
    }
  }
  /** Gives a place its new number. */
  put(st, to, v, type) {
    if (to.e === "path" && st.vars.has(to.v)) {
      const cur = st.vars.get(to.v);
      // A value in terms of too much is not worth carrying.
      if (v.size <= 6) st.vars.set(to.v, { ...cur, value: v });
      return;
    }
    if (to.e !== "field") return;
    const a = this.key(st, to);
    if (type) this.typed(a, type);
    this.learn(st, plus(A(a), v, -1));
    this.learn(st, plus(v, A(a), -1));
  }

  // Expressions --------------------------------------------------------------------------------
  arithmetic(st, x) {
    if (this.wraps && ["+", "-", "*", "<<", ">>"].includes(x.op)) return;
    const type = this.type(st, x);
    const s = short(type);
    if (s === "f64" || s === "f32" || s === "str") return;
    if (x.op === "/" || x.op === "%") {
      const b = this.sum(st, x.b);
      const c = constant(b);
      if (c !== undefined && c !== 0) return;
      this.site(st, x, "division", [plus(b, K(-1))]);
      return;
    }
    if (x.op === "<<" || x.op === ">>") {
      const c = constant(this.sum(st, x.b));
      const bits = { u8: 8, u16: 16, u32: 32, i32: 32 }[s] ?? 64;
      if (c !== undefined && c < bits) return;
      this.site(st, x, "shift", [plus(K(bits - 1), this.sum(st, x.b), -1)]);
      return;
    }
    if (!["+", "-", "*"].includes(x.op)) return;
    const a = this.sum(st, x.a);
    const b = this.sum(st, x.b);
    if (x.op === "-" && constant(a) !== undefined && constant(b) !== undefined && constant(a) >= constant(b)) return;
    if (x.op === "-" && !SIGNED.has(s)) {
      // Typed by nothing here and never tied to a length: take it for a signed number only when something says so.
      this.site(st, x, "minus", [plus(a, b, -1)], s ? undefined : "type not known", undefined, s === "u64" || s === "u32" ? `less ${s}` : s ? undefined : "less ?");
      return;
    }
    const bits = { u8: 255, u16: 65535, u32: 2 ** 32 - 1, i32: 2 ** 31 - 1, i16: 32767, i8: 127 }[s];
    if (bits) {
      const whole = x.op === "*" ? undefined : plus(a, b, x.op === "+" ? 1 : -1);
      const r = whole ?? this.sum(st, x);
      this.site(st, x, "narrow", [plus(K(bits), r, -1)]);
      return;
    }
    // Wide numbers overflow only when one of them came from outside.
    const reach = (l) => [...l].reduce((sum, [k, n]) => (k === "" ? sum + Math.abs(n) : sum + Math.abs(n) * this.reach(st, k)), 0);
    const [ra, rb] = [reach(a), reach(b)];
    const size = x.op === "*" ? ra * rb : ra + rb;
    const factor = x.op === "*" ? (constant(b) ?? constant(a)) : undefined;
    const other = factor === undefined ? undefined : constant(b) === undefined ? b : a;
    if (factor !== undefined && Math.abs(factor) >= 1000 && size < WILD && this.asks(other, WILD / Math.abs(factor), x)) return;
    if (size < WILD || !(this.outside(a) || this.outside(b))) return;
    this.site(st, x, "wide", [plus(K(-1), new Map())], `reaches ${size.toExponential(1)}`);
  }
  /** A parameter that is multiplied by a lot: how large it is, is for callers to answer. */
  asks(l, most, x) {
    if (!this.w.pass || this.fn.owner || this.quiet) return false;
    const terms = [...l].filter(([k]) => k !== "");
    if (terms.length !== 1) return false;
    const i = this.params.findIndex((p) => p.id === terms[0][0]);
    if (i < 0) return false;
    this.asked.push({ most: most / Math.abs(terms[0][1]), i, line: x.line, terms: [] });
    return true;
  }
  /** The largest an atom can be, as far as it matters here. */
  reach(st, k) {
    const top = this.tops.get(k);
    if (top !== undefined) return top;
    if (this.isWild(k)) {
      for (const f of st.facts) {
        // n - k >= 0 with nothing else in it.
        if (f.get(k) === -1 && f.size <= 2 && (f.size === 1 || f.has(""))) return f.get("") ?? 0;
      }
      return WILD;
    }
    return 2 ** 41;
  }
  outside(l) {
    return [...l.keys()].some((k) => k !== "" && (this.isWild(k) || this.tops.get(k) === SAFE));
  }
  isWild(k) {
    if (this.wild.has(k)) return true;
    return /^(\.|std\.num\.)?parse_[iu]64|^\.as_[iu]64\(|^\.(opt_)?int\(/.test(k);
  }

  value(st, x, place = false) {
    if (!x || st.gone) return;
    switch (x.e) {
      case "num":
      case "path":
      case "again":
        return;
      case "str":
        for (const p of x.parts) if (typeof p !== "string") this.value(st, p);
        return;
      case "field":
        return this.value(st, x.x, place);
      case "mut":
        return this.value(st, x.x, true);
      case "move":
      case "ask":
      case "not":
      case "neg":
      case "inv":
        return this.value(st, x.x);
      case "try":
        if (x.x.e === "block") {
          const before = st.copy();
          const inner = this.scoped(st, x.x.body);
          Object.assign(st, this.join(before, [inner, this.shaken(before, x.x)]));
          return;
        }
        return this.value(st, x.x);
      case "catch": {
        const before = st.copy();
        this.value(st, x.x);
        const states = [st.copy()];
        for (const arm of x.arms) {
          const s = this.shaken(before, x.x);
          this.bindAll(s, arm.pat);
          this.value(s, arm.x);
          states.push(s);
        }
        Object.assign(st, this.join(before, states));
        return;
      }
      case "is":
        this.value(st, x.x);
        return;
      case "tuple":
        for (const i of x.items) this.value(st, i);
        return;
      case "list":
        for (const i of x.items) this.value(st, i);
        return;
      case "listfor": {
        this.value(st, x.over);
        const s = st.copy();
        this.each(s, x.pat, x.over);
        if (x.test) {
          this.value(s, x.test);
          this.assume(s, x.test, true);
        }
        this.value(s, x.x);
        return;
      }
      case "struct":
        for (const [, v] of x.fields) this.value(st, v);
        this.value(st, x.rest);
        return;
      case "range":
        this.value(st, x.a);
        this.value(st, x.b);
        return;
      case "bin":
        if (x.op === "&&" || x.op === "||") {
          this.value(st, x.a);
          const s = st.copy();
          this.assume(s, x.a, x.op === "&&");
          this.value(s, x.b);
          this.kept(st, s);
          return;
        }
        if (x.op === "??") {
          this.value(st, x.a);
          const s = st.copy();
          this.value(s, x.b);
          this.kept(st, s);
          return;
        }
        this.value(st, x.a);
        this.value(st, x.b);
        this.arithmetic(st, x);
        return;
      case "index":
        return this.index(st, x, place);
      case "call":
        return this.call(st, x);
      case "closure": {
        const s = st.copy();
        this.changed(s, x.body);
        for (const p of x.params) {
          if (p.name) {
            const at = A(this.bind(s, p.name, p.type));
            if (p.under) this.learn(s, plus(plus(this.sum(s, p.under), at, -1), K(-1)));
          } else if (p.pat) this.bindAll(s, p.pat);
        }
        this.loops.push(undefined);
        this.block(s, x.body);
        this.loops.pop();
        this.changed(st, x.body);
        return;
      }
      case "scope": {
        const inner = this.scoped(st, x.body.body);
        if (x.late || x.job) this.changed(st, x.body.body);
        else Object.assign(st, this.join(st.copy(), [inner]));
        return;
      }
      case "block": {
        const inner = this.scoped(st, x.body);
        Object.assign(st, this.join(st.copy(), [inner]));
        return;
      }
      case "if": {
        this.value(st, x.test);
        const yes = st.copy();
        this.assume(yes, x.test, true);
        this.block(yes, x.then.body);
        const no = st.copy();
        this.assume(no, x.test, false);
        if (x.other) this.block(no, x.other.body);
        Object.assign(st, this.join(st.copy(), [yes, no]));
        return;
      }
      case "match": {
        this.value(st, x.x);
        const states = [];
        const rest = st.copy();
        for (const arm of x.arms) {
          const s = rest.copy();
          this.match(s, x.x, arm.pat);
          if (arm.guard) {
            this.value(s, arm.guard);
            this.assume(s, arm.guard, true);
          }
          this.go(s, arm.x);
          states.push(s);
          if (arm.pat.p === "lit" && !arm.guard) this.assume(rest, { e: "bin", op: "==", a: x.x, b: typeof arm.pat.v === "number" ? { e: "num", v: arm.pat.v } : { e: "str", v: arm.pat.v, parts: [arm.pat.v] } }, false);
          if (arm.pat.p === "bind" && arm.pat.name === "_" && arm.guard) this.assume(rest, arm.guard, false);
        }
        Object.assign(st, this.join(st.copy(), states));
        return;
      }
      case "return":
      case "fail":
        this.value(st, x.x);
        if (x.e === "return") this.returns.push([st.copy(), x.x]);
        st.gone = true;
        return;
      case "break":
        this.value(st, x.x);
        this.loops.at(-1)?.breaks.push(st.copy());
        st.gone = true;
        return;
      case "continue":
        for (const a of x.args) this.value(st, a);
        this.loops.at(-1)?.backs.push([st.copy(), x.args]);
        st.gone = true;
        return;
      case "while":
      case "for":
      case "loop":
        return this.loop(st, x);
      case "let":
      case "assign":
      case "assert":
        return this.go(st, x);
    }
  }
  /** Changes made while evaluating a side that may not have run. */
  kept(st, s) {
    for (const [name, v] of st.vars) {
      const other = s.vars.get(name);
      if (!other || other === v) continue;
      if (other.v !== v.v) this.bind(st, name, v.type);
      else st.vars.set(name, { ...other, deep: ++this.fresh });
    }
  }
  /** `before`, with everything `x` might have changed unknown. */
  shaken(before, x) {
    const s = before.copy();
    this.changed(s, x.e === "block" ? x.body : [x]);
    return s;
  }

  /** `c.turns[t]`: records of a table nothing is ever taken out of, at a place that is a name or a field. */
  handle(st, x) {
    const base = this.bare(x.x);
    if (base.e !== "field" || !this.w.grows(this.fn.file, base.v)) return false;
    const of = this.type(st, base)?.a?.[0];
    if (!of || this.numeric(of) || isText(of) || short(of) === "bool") return false;
    const i = this.bare(x.i);
    if (i.e !== "path" && i.e !== "field" && !(i.e === "call" && this.callee(st, i))) return false;
    return !this.outside(this.sum(st, i));
  }
  index(st, x, place) {
    this.value(st, x.x, place);
    const t = this.type(st, x.x);
    const n = this.len(st, x.x);
    if (x.i.e === "range") {
      this.value(st, x.i.a);
      this.value(st, x.i.b);
      const from = x.i.a ? this.sum(st, x.i.a) : K(0);
      const to = x.i.b ? plus(this.sum(st, x.i.b), K(x.i.incl ? 1 : 0)) : n;
      const goals = [plus(n, to, -1), plus(to, from, -1)];
      if (!isBytes(t)) goals.push({ cut: x.x, at: from }, { cut: x.x, at: to });
      this.site(st, x, isBytes(t) ? "part" : "cut", goals, t ? undefined : "type not known", undefined, place ? undefined : t ? (isBytes(t) ? (short(t) === "Vec" ? "part" : undefined) : "cut") : "cut ?");
      return;
    }
    this.value(st, x.i);
    if (["Map", "OrderedMap"].includes(short(t))) {
      this.site(st, x, "index", [plus(K(-1), new Map())], "a map");
      return;
    }
    const of = this.type(st, x);
    const u8 = short(of) === "u8";
    const other = !place && short(t) === "Vec" && !u8 ? (isText(of) ? "word" : this.numeric(of) || ["bool", "f32", "f64"].includes(short(of)) ? "nth" : undefined) : undefined;
    if (this.handle(st, x)) {
      const goal = plus(plus(n, this.sum(st, x.i), -1), K(-1));
      if (!this.prove(st, goal)) {
        if (this.quiet === 0) this.report({ line: x.line, at: x.at, kind: "handle", proved: true, open: [] });
        this.learn(st, goal);
        return;
      }
    }
    this.site(st, x, "index", [plus(plus(n, this.sum(st, x.i), -1), K(-1))], undefined, undefined, u8 && !place && (short(t) === "Vec" || isText(t)) ? (isText(t) ? "byte" : "octet") : other);
  }

  call(st, x) {
    const method = x.f.e === "field" ? x.f.v : undefined;
    const full = dotted(x.f);
    const isPath = full !== undefined && !st.vars.has(full.split(".")[0]) && /^[a-z]/.test(full);
    if (x.f.e === "field" && !(isPath || /^[A-Z]/.test(full ?? ""))) this.value(st, x.f.x);
    const closures = [];
    for (const a of x.args) if (a.e === "closure") closures.push(a);
      else this.value(st, a);
    const on = x.f.e === "field" ? x.f.x : undefined;
    const text = (s, at, to) => {
      const n = this.len(st, s);
      return [plus(n, to, -1), plus(to, at, -1)];
    };
    if (method === "byte" && x.args.length === 1) this.site(st, x, "index", [plus(plus(this.len(st, on), this.sum(st, x.args[0]), -1), K(-1))], undefined, undefined, isText(this.type(st, on)) ? "byte" : short(this.type(st, on)) === "Vec" ? "octet" : undefined);
    else if ((method === "slice" || method === "slice_mut" || method === "view_range") && x.args.length === 2 && !(full ?? "").startsWith("std.")) this.site(st, x, "part", text(on, this.sum(st, x.args[0]), this.sum(st, x.args[1])));
    else if (full === "std.text.decode_char" || (method === "decode_char" && x.args.length === 1)) {
      const [s, at] = x.args.length === 2 ? x.args : [on, x.args[0]];
      const i = this.sum(st, at);
      this.site(st, x, "cut", [plus(plus(this.len(st, s), i, -1), K(-1)), { cut: s, at: i }]);
    } else if (full === "std.text.push_byte" || full === "std.text.push_char" || full === "std.text.Char" || full === "std.text.next_grapheme" || full === "std.text.prev_grapheme" || full === "std.text.char_start_before") {
      let c = x.args.at(-1);
      while (c?.e === "call" && c.args.length === 1 && /(Char|lower_char|upper_char|fold_char)$/.test(c.f.v)) c = c.args[0];
      const known = c && (c.e === "num" || ["scalar", "Char"].includes(short(this.type(st, c))) || c.e === "call");
      if (full === "std.text.push_byte") this.site(st, x, "std", [plus(K(127), this.sum(st, c), -1)]);
      else if (!(known && /push_char|Char$/.test(full))) this.site(st, x, "std", [plus(K(-1), new Map())]);
    } else if (full === "std.text.find_byte_in" || full === "std.text.find_sub_in") this.site(st, x, "std", text(x.args[0], this.sum(st, x.args[1]), this.sum(st, x.args[2])));
    else if (method === "swap" && x.args.length === 2) this.site(st, x, "index", x.args.map((a) => plus(plus(this.len(st, on), this.sum(st, a), -1), K(-1))));
    if (full === "std.time.millis" || full === "std.time.seconds" || full === "std.time.minutes" || full === "std.time.secs") {
      const f = full.endsWith("millis") ? 1e6 : full.endsWith("minutes") ? 6e10 : 1e9;
      const v = this.sum(st, x.args[0]);
      const size = [...v].reduce((n, [k, m]) => n + (k === "" ? Math.abs(m) : Math.abs(m) * Math.max(this.reach(st, k) === 2 ** 41 ? 0 : this.reach(st, k), 0)), 0);
      if (size * f >= WILD) this.site(st, x, "wide", [plus(K(-1), new Map())], `reaches ${(size * f).toExponential(1)}`);
    }
    this.demands(st, x);
    for (const c of closures) this.value(st, this.typedClosure(st, x, c));
    // What the call may have changed.
    const f = this.callee(st, x);
    for (const a of x.args) if (a.e === "mut") this.change(st, a.x);
    if (on && !isPath && this.place(on)) {
      const t = short(this.type(st, on));
      const lists = ["Vec", "buf"].includes(t) || this.type(st, on)?.n === "std.bytes.Bytes" || t === "str";
      if (f) {
        if (f.params[0]?.mut) this.change(st, on);
      } else if (method === "push" && x.args.length === 1 && lists && t !== "str") {
        const n = this.len(st, on);
        this.change(st, on);
        const now = this.len(st, on);
        this.learn(st, plus(now, plus(n, K(1)), -1));
        this.learn(st, plus(plus(n, K(1)), now, -1));
      } else if (["push", "push_str", "push_bytes", "append_move", "append_copy", "append_cloned", "push_byte", "insert"].includes(method) && lists) {
        const n = this.len(st, on);
        const cuts = st.cuts.filter(([k]) => k === this.key(st, on));
        this.change(st, on);
        this.learn(st, plus(this.len(st, on), n, -1));
        for (const [, at] of cuts) this.cutAt(st, this.key(st, on), at);
      } else if (["sort", "sort_by", "reverse", "sort_unstable", "sort_by_key", "swap"].includes(method) && lists) this.change(st, on, true);
      else if (method === "resize_u8" && x.args[0]) {
        const n = this.sum(st, x.args[0]);
        this.change(st, on);
        this.learn(st, plus(this.len(st, on), n, -1));
        this.learn(st, plus(n, this.len(st, on), -1));
      } else if (["pop", "remove", "swap_remove", "try_pop"].includes(method) && lists) {
        const n = this.len(st, on);
        this.change(st, on);
        this.learn(st, plus(n, this.len(st, on), -1));
        this.learn(st, plus(plus(this.len(st, on), n, -1), K(1)));
      } else if (method === "truncate" && lists && x.args[0]) {
        const n = this.len(st, on);
        const to = this.sum(st, x.args[0]);
        const shorter = this.prove(st, plus(n, to, -1), 2);
        this.change(st, on);
        this.learn(st, plus(shorter ? to : n, this.len(st, on), -1));
        if (shorter) this.learn(st, plus(this.len(st, on), to, -1));
      } else if (!NO_CHANGE.has(method)) this.change(st, on);
    }
    if (full === "std.mem.take" || full === "std.mem.replace" || full === "std.mem.swap") for (const a of x.args) if (a.e === "mut") this.change(st, a.x);
  }
  typedClosure(st, x, c) {
    const counted = /^(std\.tasks\.(for_n_\w+|map_n\w*|par_for\w*)|(std\.)?Vec\.from_fn)$/.test(dotted(x.f) ?? "") && c.params[0]?.name;
    if (counted) return { ...c, params: [{ ...c.params[0], type: T("u64"), under: x.args[0] }, ...c.params.slice(1)] };
    if (x.f.e !== "field" || c.params.length !== 1 || c.params[0].type || !c.params[0].name) {
      // `Shared.with_mutex(state) { mut s => }` lends what it holds.
      const lent = x.args[0] && this.type(st, x.args[0]);
      if (/with/.test(x.f.v ?? "") && lent && c.params[0]?.name && !c.params[0].type) return { ...c, params: [{ ...c.params[0], type: inner(lent) }, ...c.params.slice(1)] };
      return c;
    }
    const t = this.type(st, x.f.x);
    const s = short(t);
    let type;
    if (["Vec", "buf"].includes(s)) type = t.a[0];
    else if (s === "Option") type = t.a[0];
    else if (isText(t)) type = T("u8");
    else if (/with/.test(x.f.v) && x.args[0]) type = inner(this.type(st, x.args[0]));
    return type ? { ...c, params: [{ ...c.params[0], type }] } : c;
  }

  // Loops --------------------------------------------------------------------------------------
  /** Forgets every variable `body` may change. */
  changed(st, body) {
    for (const c of changes(body)) this.change(st, c.x, c.inner);
  }
  each(st, pat, over) {
    over = this.bare(over);
    if (over.e === "range") {
      if (pat.p !== "bind") return;
      const from = this.sum(st, over.a);
      const to = over.b ? plus(this.sum(st, over.b), K(over.incl ? 1 : 0)) : undefined;
      const type = this.type(st, over.a) ?? (over.b && this.type(st, over.b)) ?? T("u64");
      const at = A(this.bind(st, pat.name === "_" ? "_i" : pat.name, type));
      this.learn(st, plus(at, from, -1));
      if (to) this.learn(st, plus(plus(to, at, -1), K(-1)));
      return;
    }
    const t = this.type(st, over);
    this.learn(st, plus(this.len(st, over), K(-1)));
    if (over.e === "call" && over.f.v === "chars" && pat.p === "bind") {
      this.bind(st, pat.name, T("scalar"));
      return;
    }
    this.bindAll(st, pat, ["Vec", "buf"].includes(short(t)) ? t.a[0] : isText(t) ? T("u8") : undefined);
  }
  loop(st, x) {
    let body = x.body.body;
    if (x.e === "for") this.value(st, x.over);
    const entry = st.copy();
    if (x.e === "loop") for (const s of x.state) {
      this.value(entry, s.x);
      this.name(entry, s.name, s.x, s.type ?? this.type(entry, s.x));
    }
    const names = new Set(x.e === "loop" ? x.state.map((s) => s.name) : []);
    const touched = changes(x.e === "while" ? [x.test, ...body] : body);
    // The state at the head, on any pass.
    const head = entry.copy();
    const vars = [];
    const roots = new Set([...names, ...touched.map((c) => (c.x.e === "path" && !c.inner ? c.x.v : undefined)).filter(Boolean)]);
    for (const c of touched) if (!(c.x.e === "path" && !c.inner)) this.change(head, c.x, c.inner);
    const grows = [];
    for (const c of touched) if (c.grows && c.x.e !== "path") grows.push([this.len(entry, c.x), this.len(head, c.x)]);
    for (const name of roots) {
      const was = entry.vars.get(name);
      if (!was) continue;
      const id = this.bind(head, name, was.type);
      vars.push({ name, id, was: was.value ?? A(`${name}#${was.v}`), type: was.type, len: A(`len(${name}#${was.v})`) });
      const only = touched.filter((c) => c.x.e === "path" && c.x.v === name && !c.inner);
      if (only.length && only.every((c) => c.grows)) grows.push([this.len(entry, { e: "path", v: name }), this.len(head, { e: "path", v: name })]);
    }
    for (const [was, now] of grows) this.learn(head, plus(now, was, -1));
    // Bounds to try, dropped until every pass keeps the rest.
    let tries = [];
    const nums = vars.filter((v) => this.numeric(v.type) || v.type === undefined);
    for (const v of nums) {
      for (const c of this.candidates([entry], [v.was], v.name)) tries.push({ v, rest: c.rest, sign: c.sign });
      const bounds = this.bounds(head, x, v, nums);
      for (const b of bounds) tries.push({ v, rest: b, sign: -1 });
      tries.push({ v, rest: times(v.was, -1), sign: 1 });
      tries.push({ v, rest: v.was, sign: -1 });
      if (UNSIGNED.has(short(v.type)) === false) tries.push({ v, rest: K(0), sign: 1 });
      const keys = new Set(entry.cuts.map(([k]) => k).concat([...entry.vars].filter(([, t]) => isText(t.type)).map(([n, t]) => `${n}#${t.v}`)));
      for (const k of keys) tries.push({ v, cut: k });
    }
    // Pairs that move together.
    for (const a of nums) for (const b of nums) if (a !== b) tries.push({ v: a, other: b });
    const at = (t, st2, values) => {
      const value = values.get(t.v.name);
      if (t.cut) return this.cutBy(st2, t.cut, value);
      if (t.other) return this.prove(st2, plus(values.get(t.other.name), value, -1), 3);
      let rest = t.rest;
      if (t.live) rest = t.live(st2, values);
      return this.prove(st2, plus(rest, value, t.sign), 4);
    };
    const now = (s) => new Map(vars.map((v) => {
      const cur = s.vars.get(v.name);
      return [v.name, cur ? cur.value ?? A(`${v.name}#${cur.v}`) : v.was];
    }));
    const first = new Map(vars.map((v) => [v.name, v.was]));
    tries = tries.filter((t) => at(t, entry, first)).slice(0, 60);
    const begin = () => {
      const s = head.copy();
      for (const t of tries) {
        if (t.cut) this.cutAt(s, t.cut, A(t.v.id));
        else if (t.other) this.learn(s, plus(A(t.other.id), A(t.v.id), -1));
        else this.learn(s, plus(t.rest, A(t.v.id), t.sign));
      }
      return s;
    };
    const pass = () => {
      const frame = { breaks: [], backs: [] };
      const s = begin();
      if (x.e === "while") {
        this.value(s, x.test);
      }
      const exit = s.copy();
      if (x.e === "while") {
        this.assume(s, x.test, true);
        this.assume(exit, x.test, false);
      }
      if (x.e === "for") this.each(s, x.pat, x.over);
      this.loops.push(frame);
      this.block(s, body);
      this.loops.pop();
      return { frame, s, exit };
    };
    if (vars.length && tries.length) {
      this.quiet++;
      for (let round = 0; round < 6; round++) {
        const { frame, s } = pass();
        const ends = [[s, []], ...frame.backs].filter(([e]) => !e.gone);
        const keep = tries.filter((t) =>
          ends.every(([e, args]) => {
            const values = now(e);
            if (x.e === "loop" && args.length) x.state.forEach((v, i) => args[i] && values.set(v.name, this.sum(e, args[i])));
            return at(t, e, values);
          }),
        );
        if (keep.length === tries.length) break;
        tries = keep;
        if (round === 5) tries = [];
      }
      this.quiet--;
    }
    const { frame, exit } = pass();
    const outs = [...frame.breaks];
    if (x.e !== "loop") outs.push(exit);
    const done = this.join(this.without(head, names), outs);
    for (const [k] of [...done.vars]) if (!st.vars.has(k)) done.vars.delete(k);
    Object.assign(st, done);
    if (x.other) this.kept(st, this.scoped(st, x.other.body));
  }
  without(st, names) {
    const s = st.copy();
    void names;
    return s;
  }
  /** `i < n` at the head, and inside, suggests `i <= n`. */
  bounds(head, x, v, nums) {
    const out = [];
    const mine = `${v.name}#`;
    const loose = new Set(nums.map((n) => n.id));
    const look = (c) => {
      c = this.bare(c);
      if (!c) return;
      if (c.e === "not") return look(c.x);
      if (c.e === "bin" && (c.op === "&&" || c.op === "||")) return look(c.a), look(c.b);
      if (c.e !== "bin" || !["<", "<=", ">", ">=", "==", "!="].includes(c.op)) return;
      for (const [l, r] of [[c.a, c.b], [c.b, c.a]]) {
        const a = this.sum(head, l);
        if (a.get(v.id) !== 1) continue;
        const b = this.sum(head, r);
        const rest = plus(b, plus(a, A(v.id), -1), -1);
        if ([...rest.keys()].some((k) => k.startsWith(mine) || loose.has(k))) continue;
        out.push(rest, plus(rest, K(1)), plus(b, K(0)));
      }
    };
    if (x.e === "while") look(x.test);
    visit(x.body.body, (n) => {
      if (n.e === "if" || n.e === "while") look(n.test);
      if (n.e === "index" && n.i.e !== "range") {
        const p = this.place(n.x);
        if (p && head.vars.has(p.root) && !p.part) out.push(this.len(head, n.x));
      }
      if (n.e === "call" && n.f.e === "field" && n.f.v === "byte" && n.args.length === 1) {
        const p = this.place(n.f.x);
        if (p && head.vars.has(p.root) && !p.part) out.push(this.len(head, n.f.x));
      }
      return n.e !== "closure";
    });
    const seen = new Set();
    return out.filter((b) => !seen.has(show(b)) && seen.add(show(b))).slice(0, 14);
  }

  // A function --------------------------------------------------------------------------------
  run() {
    const { fn } = this;
    if (!fn.body) return;
    const st = new State();
    this.pairs = new Map();
    this.below = new Map();
    this.chosen = new Map();
    this.wild = new Set();
    this.asked = [];
    for (const p of fn.outer?.params ?? []) this.bind(st, p.name, p.type);
    for (const s of fn.outer?.state ?? []) if (s.e === "let" && s.pat.p === "bind") this.bind(st, s.pat.name, s.type ?? this.type(st, s.x));
    this.params = fn.params.map((p) => ({ name: p.name, id: this.bind(st, p.name, p.type), type: p.type }));
    for (const r of fn.requires ?? []) this.assume(st, r, true);
    if (fn.attrs?.some((a) => /overflow.*wrap/.test(a))) this.wraps = true;
    this.first = st.copy();
    this.block(st, fn.body.body);
    const last = fn.body.body.at(-1);
    if (!st.gone && last) this.returns.push([st, last]);
    this.summarize();
  }
  /** What the results have in common that callers can use. */
  summarize() {
    const { fn } = this;
    const ret = short(fn.ret) === "Option" ? fn.ret.a[0] : fn.ret;
    if (!ret) return;
    const outs = [];
    const gather = (st, x) => {
      x = this.bare(x);
      if (st.gone) return;
      if (x.e === "if") {
        const a = st.copy();
        this.quiet++;
        this.assume(a, x.test, true);
        this.gatherBlock(a, x.then.body, gather);
        const b = st.copy();
        this.assume(b, x.test, false);
        if (x.other) this.gatherBlock(b, x.other.body, gather);
        this.quiet--;
        return;
      }
      if (x.e === "match") {
        this.quiet++;
        for (const arm of x.arms) {
          const s = st.copy();
          this.match(s, x.x, arm.pat);
          if (arm.guard) this.assume(s, arm.guard, true);
          this.gatherBlock(s, arm.x.e === "block" ? arm.x.body : [arm.x], gather);
        }
        this.quiet--;
        return;
      }
      if (x.e === "block" || x.e === "scope") return this.gatherBlock(st.copy(), x.e === "block" ? x.body : x.body.body, gather);
      if (["return", "fail", "break", "continue"].includes(x.e)) return;
      if (x.e === "path" && x.v === ".None") return;
      if (x.e === "field" && dotted(x) === "Option.None") return;
      if (x.e === "call" && x.f.v === ".Some" && x.args.length === 1) x = this.bare(x.args[0]);
      if (x.e === "call" && x.f.e === "field" && dotted(x.f) === "Option.Some") x = this.bare(x.args[0]);
      if (x.e === "bin" && x.op === "??") {
        gather(st, x.a);
        gather(st, x.b);
        return;
      }
      outs.push([st, x]);
    };
    for (const [st, x] of this.returns) if (x) gather(st, x);
    if (outs.length === 0 || outs.length > 40) return;
    const texts = this.params.map((p, i) => ({ ...p, i })).filter((p) => isText(p.type) || isBytes(p.type));
    const nums = this.params.map((p, i) => ({ ...p, i })).filter((p) => UNSIGNED.has(short(p.type)));
    // Lists in a parameter's fields that the function reads.
    const used = new Set();
    visit(fn.body, (n) => {
      if (n.e === "field" && n.x.e === "path") used.add(`${n.x.v}.${n.v}`);
      return true;
    });
    this.params.forEach((p, i) => {
      if (isText(p.type) || isBytes(p.type) || !p.type) return;
      for (const [f, t] of this.w.fieldsOf(inner(p.type), this.ns) ?? []) if (used.has(`${p.name}.${f}`) && isBytes(t)) texts.push({ id: `${p.id}.${f}`, i, path: f, type: t });
    });
    if (texts.length === 0) return;
    const about = (pick, type) => {
      if (!UNSIGNED.has(short(type))) return undefined;
      const values = [];
      for (const [st, x] of outs) {
        const y = pick(x);
        if (!y) return undefined;
        const s = st.copy();
        this.name(s, "result ", y, T("u64"));
        values.push([s, s.vars.get("result ").value ?? A(`result #${s.vars.get("result ").v}`)]);
      }
      const list = [];
      for (const t of texts) {
        const n = A(`len(${t.id})`);
        const below = (less, st2, v, extra) => {
          const s = st2.copy();
          if (extra) this.learn(s, extra);
          return this.prove(s, plus(plus(n, v, -1), K(-less)), 4);
        };
        if (values.every(([s, v]) => below(1, s, v))) list.push({ kind: "len", of: t.i, path: t.path, less: 1 });
        else if (t.path) continue;
        else if (values.every(([s, v]) => below(0, s, v))) list.push({ kind: "len", of: t.i });
        else for (const from of nums) if (values.every(([s, v]) => below(0, s, v, plus(n, A(from.id), -1)))) list.push({ kind: "len", of: t.i, when: from.i });
        if (isText(t.type)) {
          if (values.every(([s, v]) => this.cutBy(s, t.id, v))) list.push({ kind: "cut", of: t.i });
          else for (const from of nums) if (values.every(([s, v]) => {
            const s2 = s.copy();
            this.cutAt(s2, t.id, A(from.id));
            return this.cutBy(s2, t.id, v);
          })) list.push({ kind: "cut", of: t.i, when: from.i });
        }
      }
      for (const from of nums) if (values.every(([s, v]) => this.prove(s, plus(v, A(from.id), -1), 4))) list.push({ kind: "min", of: from.i });
      return list.length ? { list } : undefined;
    };
    if (ret.n === "tuple") {
      const parts = ret.a.map((t, i) => about((x) => (x.e === "tuple" ? this.bare(x.items[i]) : undefined), t));
      if (parts.some(Boolean)) this.w.summaries.set(fn.id, { parts });
      return;
    }
    const made = about((x) => x, ret);
    if (made) this.w.summaries.set(fn.id, made);
  }
  gatherBlock(st, body, gather) {
    for (const s of body.slice(0, -1)) this.go(st, s);
    const last = body.at(-1);
    if (last && !st.gone && !["let", "assign"].includes(last.e)) gather(st, last);
  }
}

const firstOf = (fields, kind) => {
  if (!fields) return undefined;
  const own = [...fields].filter(([k]) => k.startsWith(`${kind}.`));
  return own.length === 1 ? own[0][1] : undefined;
};
const inner = (t) => {
  while (t && ["Shared", "Mutex"].includes(short(t))) t = t.a[0];
  return t;
};
export function names(pat) {
  if (pat.p === "bind") return pat.name === "_" ? [] : [pat.name];
  if (pat.p === "or") return pat.any.flatMap(names);
  if (pat.p === "record") return pat.fields.flatMap(([, p]) => names(p));
  return (pat.parts ?? []).flatMap(names);
}
/** `x` with names replaced by expressions. */
function swap(x, by) {
  if (Array.isArray(x)) return x.map((y) => swap(y, by));
  if (!x || typeof x !== "object") return x;
  if (x.e === "path" && by.has(x.v)) return by.get(x.v);
  const out = {};
  for (const [k, v] of Object.entries(x)) out[k] = k === "pat" ? v : swap(v, by);
  return out;
}
/** Calls `see` on every node; `false` skips what is inside. */
export function visit(x, see) {
  if (Array.isArray(x)) {
    for (const y of x) visit(y, see);
    return;
  }
  if (!x || typeof x !== "object") return;
  if (x.e && see(x) === false) return;
  for (const [k, v] of Object.entries(x)) if (k !== "pat" && v && typeof v === "object") visit(v, see);
}
const memo = new WeakMap();
/** The places statements may change. */
export function changes(body) {
  const known = memo.get(body);
  if (known) return known;
  const out = [];
  visit(body, (n) => {
    if (n.e === "assign") {
      const inner = n.to.e === "index";
      out.push({ x: n.to, inner });
    }
    if (n.e === "mut") out.push({ x: n.x });
    if (n.e === "for" && n.over.e === "mut") out.push({ x: n.over.x, inner: true });
    if (n.e === "call" && n.f.e === "field" && !NO_CHANGE.has(n.f.v)) {
      const grows = ["push", "push_str", "push_bytes", "append_move", "append_copy", "append_cloned", "push_byte", "insert"].includes(n.f.v);
      const inner = ["sort", "sort_by", "reverse", "sort_unstable", "sort_by_key", "swap"].includes(n.f.v);
      out.push({ x: n.f.x, grows, inner });
    }
    return true;
  });
  memo.set(body, out);
  return out;
}
