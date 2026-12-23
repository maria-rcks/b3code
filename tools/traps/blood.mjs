// Enough of a Blood parser for `check.mjs`: functions with their parameters, and bodies as expression trees.
// It reads what `blood check` accepted, so it does not explain mistakes; it throws where it is lost.

const WORD = /[A-Za-z_]/;
const PART = /[A-Za-z0-9_]/;
const OPS = ["..=", "<<=", ">>=", "...", "->", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "..", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "<<", ">>"];

export function lex(src, from = 0, line = 1, stopAtBrace = false) {
  const out = [];
  let i = from;
  let nl = true;
  let depth = 0;
  const push = (t, v, at, extra) => {
    out.push({ t, v, at, line, nl, end: i, ...extra });
    nl = false;
  };
  const string = (at) => {
    const parts = [];
    let text = "";
    const triple = src.startsWith('"""', i);
    i += triple ? 3 : 1;
    while (i < src.length) {
      if (triple ? src.startsWith('"""', i) : src[i] === '"') {
        i += triple ? 3 : 1;
        break;
      }
      const c = src[i];
      if (c === "\\" && !triple) {
        const u = /^\\u\{([0-9a-fA-F]+)\}/.exec(src.slice(i, i + 12));
        if (u) {
          text += String.fromCodePoint(Math.min(parseInt(u[1], 16), 0x10ffff));
          i += u[0].length;
          continue;
        }
        const x = /^\\x([0-9a-fA-F]{2})/.exec(src.slice(i, i + 4));
        text += x ? String.fromCharCode(parseInt(x[1], 16)) : ({ n: "\n", t: "\t", r: "\r", 0: "\0" }[src[i + 1]] ?? src[i + 1]);
        i += x ? 4 : 2;
        continue;
      }
      if (c === "$" && src[i + 1] === "$") {
        text += "$";
        i += 2;
        continue;
      }
      if (c === "$" && src[i + 1] === "{") {
        parts.push(text);
        text = "";
        const inner = lex(src, i + 2, line, true);
        parts.push(inner.tokens);
        line = inner.line;
        i = inner.at;
        continue;
      }
      if (c === "$" && WORD.test(src[i + 1] ?? "")) {
        parts.push(text);
        text = "";
        const s = i + 1;
        i++;
        while (PART.test(src[i] ?? "")) i++;
        parts.push([{ t: "id", v: src.slice(s, i), at: s, line, end: i }]);
        continue;
      }
      if (c === "\n") line++;
      text += c;
      i++;
    }
    parts.push(text);
    push("str", parts.length === 1 ? parts[0] : undefined, at, { parts });
  };
  while (i < src.length) {
    const c = src[i];
    const at = i;
    if (c === "\n") {
      line++;
      nl = true;
      i++;
    } else if (/\s/.test(c)) i++;
    else if (src.startsWith("//", i)) while (i < src.length && src[i] !== "\n") i++;
    else if (/^r#*"/.test(src.slice(i, i + 6))) {
      const hashes = /^r(#*)"/.exec(src.slice(i, i + 8))[1];
      const open = i + 2 + hashes.length;
      const end = src.indexOf(`"${hashes}`, open);
      const v = src.slice(open, end);
      i = end + 1 + hashes.length;
      push("str", v, at, { parts: [v] });
      line += v.split("\n").length - 1;
    } else if (c === "b" && src[i + 1] === '"') {
      i++;
      string(at);
    } else if (src.startsWith("r#", i) && WORD.test(src[i + 2] ?? "")) {
      i += 2;
      while (PART.test(src[i] ?? "")) i++;
      push("id", src.slice(at, i), at);
    } else if (WORD.test(c)) {
      while (PART.test(src[i] ?? "")) i++;
      push("id", src.slice(at, i), at);
    } else if (/[0-9]/.test(c)) {
      const m = /^(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9]+)?)([ui](8|16|32|64)|f32|f64)?/.exec(src.slice(i, i + 80));
      i += m[0].length;
      push("num", Number(m[1].replaceAll("_", "")), at, { suffix: m[4] });
    } else if (c === '"') string(at);
    else if (c === "'") {
      const m = /^'(\\u\{[0-9a-fA-F]+\}|\\x..|\\.|[^'])'/u.exec(src.slice(i, i + 14));
      if (!m) throw new Error(`character at ${line}`);
      i += m[0].length;
      const e = m[1];
      const code = e[0] !== "\\" ? e.codePointAt(0) : e[1] === "u" ? parseInt(e.slice(3), 16) : e[1] === "x" ? parseInt(e.slice(2), 16) : { n: 10, t: 9, r: 13, 0: 0 }[e[1]] ?? e.codePointAt(1);
      push("num", code, at, { char: true });
    } else {
      const op = OPS.find((o) => src.startsWith(o, i)) ?? c;
      if (op === "{") depth++;
      if (op === "}") {
        if (depth === 0 && stopAtBrace) return { tokens: out, at: i + 1, line };
        depth--;
      }
      i += op.length;
      push(op, op, at);
    }
  }
  return { tokens: out, at: i, line };
}

const BINARY = [["??"], ["||"], ["&&"], ["==", "!=", "<", "<=", ">", ">="], ["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
const LEVEL = new Map(BINARY.flatMap((ops, n) => ops.map((o) => [o, n + 2])));
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "<<=", ">>="]);
const EOF = { t: "eof", v: "", nl: true, line: 0 };

export class Parser {
  constructor(tokens) {
    this.k = tokens;
    this.i = 0;
  }
  get p() {
    return this.k[this.i] ?? EOF;
  }
  at(n) {
    return this.k[this.i + n] ?? EOF;
  }
  is(v) {
    return this.p.t !== "str" && this.p.t !== "num" && this.p.v === v;
  }
  eat(v) {
    if (!this.is(v)) return false;
    this.i++;
    return true;
  }
  want(v) {
    if (!this.eat(v)) throw new Error(`line ${this.p.line}: wanted ${v}, got ${this.p.v ?? this.p.t}`);
  }
  id() {
    if (this.p.t !== "id") throw new Error(`line ${this.p.line}: wanted a name, got ${this.p.v ?? this.p.t}`);
    return this.k[this.i++].v;
  }
  /** `@name.part(...)`, after the `@`. */
  attribute() {
    let text = this.id();
    while (this.is(".") && this.p.at === this.k[this.i - 1].end) {
      this.i++;
      text += `.${this.id()}`;
    }
    if (this.is("(") && !this.p.nl) {
      const end = this.close(this.i);
      text += this.k.slice(this.i, end + 1).map((k) => k.v).join(" ");
      this.i = end + 1;
    }
    return text;
  }
  /** Index of the token closing the bracket at `i`. */
  close(i) {
    let depth = 0;
    for (let j = i; j < this.k.length; j++) {
      const v = this.k[j].t === "str" || this.k[j].t === "num" ? "" : this.k[j].v;
      if (v === "(" || v === "[" || v === "{") depth++;
      if ((v === ")" || v === "]" || v === "}") && --depth === 0) return j;
    }
    throw new Error(`line ${this.k[i].line}: bracket not closed`);
  }

  // Types -------------------------------------------------------------------------------------
  type() {
    let left = this.typeAtom();
    while (this.is("from") && this.at(1).v === "{") this.clause();
    if (this.is("->")) {
      this.i++;
      const to = this.type();
      left = { n: "fn", a: [left, to] };
      while (this.is("from") || this.is("fails") || this.is("needs")) this.clause();
    }
    return left;
  }
  clause() {
    this.i++;
    if (this.is("{")) this.i = this.close(this.i) + 1;
    else this.type();
  }
  typeAtom() {
    for (const w of ["view", "mut", "move", "linear", "dyn"]) if (this.is(w)) (this.i++, 0);
    if (this.eat("@")) {
      this.attribute();
      return this.typeAtom();
    }
    if (this.eat("[")) {
      const of = this.type();
      const size = this.eat(";") ? this.expr() : undefined;
      this.want("]");
      return { n: "Vec", a: [of], slice: true, size };
    }
    if (this.eat("(")) {
      const parts = [];
      while (!this.eat(")")) {
        if (this.p.t === "id" && this.at(1).v === ":" ) this.i += 2;
        parts.push(this.type());
        this.eat(",");
      }
      return parts.length === 1 ? parts[0] : { n: "tuple", a: parts };
    }
    if (this.is("||")) this.i++, (this.p.v === "->" || 0);
    if (this.at(-1).v === "||") return this.after("->"), { n: "fn", a: [{ n: "tuple", a: [] }, this.type()] };
    if (this.eat("|")) {
      while (!this.eat("|")) {
        this.type();
        this.eat(",");
      }
      this.after("->");
      return { n: "fn", a: [{ n: "tuple", a: [] }, this.type()] };
    }
    if (this.p.t === "num") return { n: String(this.k[this.i++].v), a: [] };
    let n = this.id();
    if (n === "fn" && this.is("(")) {
      const a = this.typeAtom();
      return this.eat("->") ? { n: "fn", a: [a, this.type()] } : { n: "fn", a: [a] };
    }
    while (this.is(".") ) {
      this.i++;
      n += `.${this.id()}`;
    }
    const a = [];
    if (this.is("<")) {
      this.i++;
      while (!this.angle()) {
        if (this.eat("?")) continue;
        a.push(this.type());
        while (this.eat(",") || this.eat(":") || this.eat("+") || this.eat("?")) ;
      }
    }
    return { n, a };
  }
  after(v) {
    this.want(v);
  }
  /** Takes one `>`, also out of `>>`. */
  angle() {
    if (this.eat(">")) return true;
    for (const [op, rest] of [[">>", ">"], [">=", "="], [">>=", ">="]])
      if (this.is(op)) {
        this.k[this.i] = { ...this.p, t: rest, v: rest };
        return true;
      }
    return false;
  }

  // Patterns ----------------------------------------------------------------------------------
  pattern(cond = false) {
    const first = this.patternOne(cond);
    if (!this.is("|")) return first;
    const any = [first];
    while (this.eat("|")) any.push(this.patternOne(cond));
    return { p: "or", any };
  }
  patternOne(cond) {
    if (["move", "mut", "view"].includes(this.p.v) && this.p.t === "id" && (this.at(1).t === "id" || this.at(1).v === "(" || this.at(1).v === ".") && this.at(1).v !== "in") this.i++;
    if (this.p.t === "num" || this.p.t === "str" || this.is("-")) {
      this.eat("-");
      const v = this.k[this.i++];
      if (this.is("..") || this.is("..=")) {
        this.i++;
        this.i++;
      }
      return { p: "lit", v: v.v };
    }
    if (this.eat("(")) {
      const parts = [];
      while (!this.eat(")")) {
        parts.push(this.pattern());
        this.eat(",");
      }
      return { p: "tuple", parts };
    }
    let name = this.eat(".") ? "." : "";
    name += this.id();
    while (this.is(".") && !this.p.nl) {
      this.i++;
      name += `.${this.id()}`;
    }
    if (this.is("<")) {
      this.i++;
      while (!this.angle()) {
        this.type();
        this.eat(",");
      }
      while (this.eat(".")) name += `.${this.id()}`;
    }
    if (this.is("(") && !this.p.nl) {
      this.i++;
      const parts = [];
      while (!this.eat(")")) {
        parts.push(this.pattern());
        this.eat(",");
      }
      return { p: "variant", name, parts };
    }
    if (this.is("{") && !this.p.nl && this.patternBrace(cond)) {
      this.i++;
      const fields = [];
      while (!this.eat("}")) {
        if (this.eat("..")) continue;
        this.eat("mut") || this.eat("move");
        const f = this.id();
        fields.push([f, this.eat(":") ? this.pattern() : { p: "bind", name: f }]);
        this.eat(",");
      }
      return { p: "record", name, fields };
    }
    if (/^[a-z_][A-Za-z0-9_]*$/.test(name)) return { p: "bind", name };
    return { p: "variant", name, parts: [] };
  }
  patternBrace(cond) {
    const end = this.close(this.i);
    let j = this.i + 1;
    if (j === end) return !cond || this.k[end + 1]?.v === "{";
    if (this.k[j].v !== ".." && !(this.k[j].t === "id" && [",", ":", "}", ".."].includes(this.k[j + 1].v)) && !["mut", "move"].includes(this.k[j].v)) return false;
    if (!cond) return true;
    const next = this.k[end + 1] ?? EOF;
    return ["{", "&&", "||", ")", "=>", "=", "|", "??", ","].includes(next.v) || this.k[j].v === "..";
  }

  // Expressions -------------------------------------------------------------------------------
  /** `cond`: a `{` belongs to the statement around it. */
  expr(level = 0, cond = false) {
    let left = this.unary(cond);
    for (;;) {
      const t = this.p;
      if (t.t === "str" || t.t === "num" || t.t === "eof") break;
      if (t.v === "is" && !t.nl) {
        if (level > 9) break;
        this.i++;
        left = { e: "is", x: left, pat: this.pattern(cond), line: t.line, at: left.at };
        continue;
      }
      if (t.v === "catch" && this.at(1).v === "{" && level <= 1) {
        this.i++;
        left = { e: "catch", x: left, arms: this.arms(), line: t.line, at: left.at };
        continue;
      }
      if (t.v === ".." || t.v === "..=") {
        if (level > 1 || (t.nl && level === 0)) break;
        this.i++;
        const n = this.p;
        const open = ["]", ")", ",", "{"].includes(n.v) && n.t !== "str";
        left = { e: "range", a: left, b: open ? undefined : this.expr(2, cond), line: t.line, at: left.at, incl: t.v === "..=" };
        continue;
      }
      const at = LEVEL.get(t.v);
      if (at === undefined || at < level) break;
      // On a new line these begin a statement.
      if (t.nl && (t.v === "-" || t.v === "*" || t.v === "&" || (t.v === "|" && this.at(1).v !== "("))) break;
      this.i++;
      const right = this.expr(at + 1, cond);
      left = { e: "bin", op: t.v, a: left, b: right, line: t.line, at: left.at, opAt: t.at, end: this.k[this.i - 1].end };
    }
    return left;
  }
  unary(cond) {
    const t = this.p;
    const node = (o) => ({ line: t.line, at: t.at, ...o });
    if (t.t === "id" && !(this.at(1).v === ":" )) {
      if ((t.v === "move" || t.v === "mut" || t.v === "view") && !this.at(1).nl && (["id", "num", "str"].includes(this.at(1).t) || (["(", "[", "."].includes(this.at(1).v) && this.at(1).at > t.end))) {
        this.i++;
        return node({ e: t.v === "mut" ? "mut" : "move", x: this.expr(20, cond) });
      }
      if (t.v === "try") {
        this.i++;
        if (this.is("{")) return this.postfix(node({ e: "try", x: this.block() }), cond);
        return node({ e: "try", x: this.expr(12, cond) });
      }
      if (t.v === "fail") {
        this.i++;
        return node({ e: "fail", x: this.expr(0, cond) });
      }
      if (t.v === "return" || t.v === "break") {
        this.i++;
        const n = this.p;
        const bare = n.nl || n.t === "eof" || (["}", ",", ")", ";", "]"].includes(n.v) && n.t !== "str");
        return node({ e: t.v, x: bare ? undefined : this.expr(0, cond) });
      }
      if (t.v === "continue") {
        this.i++;
        const args = this.is("(") && !this.p.nl ? this.args() : [];
        return node({ e: "continue", args });
      }
    }
    if (t.t !== "str" && t.t !== "num") {
      if (t.v === "!" || t.v === "-" || t.v === "~") {
        this.i++;
        return node({ e: t.v === "!" ? "not" : t.v === "-" ? "neg" : "inv", x: this.expr(12, cond) });
      }
      if (t.v === "..") {
        this.i++;
        const n = this.p;
        const open = ["]", ")", ",", "}"].includes(n.v) && n.t !== "str";
        return node({ e: "range", a: undefined, b: open ? undefined : this.expr(2, cond) });
      }
      if (t.v === "?") {
        this.i++;
        return node({ e: "again" });
      }
    }
    return this.postfix(this.primary(cond), cond);
  }
  args() {
    this.want("(");
    const out = [];
    while (!this.eat(")")) {
      if (this.p.t === "id" && [":", "="].includes(this.at(1).v) && this.at(1).t !== "str") this.i += 2;
      out.push(this.expr());
      this.eat(",");
    }
    return out;
  }
  closureAhead() {
    const end = this.close(this.i);
    let j = this.i + 1;
    if (this.k[j].v === "=>" && this.k[j].t !== "str") return true;
    if (this.k[j].v === "(" && this.k[j].t !== "str") {
      const c = this.close(j);
      const n = this.k[c + 1]?.v;
      return n === "=>" || n === "->";
    }
    while (j < end) {
      while (["mut", "move", "view"].includes(this.k[j].v)) j++;
      if (this.k[j].t !== "id") return false;
      j++;
      if (this.k[j].v === "=>") return true;
      if (this.k[j].v === ",") {
        j++;
        continue;
      }
      if (this.k[j].v === ":" || this.k[j].v === "->") {
        const save = this.i;
        const copy = this.k.slice();
        this.i = j + 1;
        try {
          this.type();
          while (this.is("from") || this.is("fails")) this.clause();
          j = this.i;
        } catch {
          return false;
        } finally {
          this.i = save;
          this.k = copy;
        }
        if (this.k[j].v === "=>") return true;
        if (this.k[j].v === ",") {
          j++;
          continue;
        }
      }
      return false;
    }
    return false;
  }
  closure() {
    const t = this.p;
    this.want("{");
    const params = [];
    if (!this.eat("=>")) {
      const paren = this.eat("(");
      while (!this.is("=>") && !this.is("->") && !(paren && this.is(")"))) {
        const mut = this.eat("mut");
        this.eat("move");
        if (this.is("(")) {
          params.push({ pat: this.patternOne(false) });
        } else {
          const name = this.id();
          params.push({ name, mut, type: this.eat(":") ? this.type() : undefined });
        }
        this.eat(",");
      }
      if (paren) this.want(")");
      if (this.eat("->")) {
        this.type();
        while (this.is("from") || this.is("fails")) this.clause();
      }
      this.want("=>");
    }
    const body = this.statements("}");
    return { e: "closure", params, body, line: t.line, at: t.at };
  }
  primary(cond) {
    const t = this.p;
    const node = (o) => ({ line: t.line, at: t.at, end: this.k[this.i - 1]?.end, ...o });
    if (t.t === "num") {
      this.i++;
      return node({ e: "num", v: t.v, char: t.char, suffix: t.suffix });
    }
    if (t.t === "str") {
      this.i++;
      const parts = t.parts.map((p) => {
        if (typeof p === "string") return p;
        const inner = new Parser(p);
        const x = inner.expr();
        if (inner.p !== EOF) throw new Error(`line ${t.line}: text left in a hole`);
        return x;
      });
      return node({ e: "str", v: t.v, parts });
    }
    if (this.is("(")) {
      this.i++;
      const items = [];
      while (!this.eat(")")) {
        items.push(this.expr());
        this.eat(",");
      }
      return node(items.length === 1 ? { ...items[0], line: t.line, at: t.at, end: this.k[this.i - 1].end, paren: true, inner: [items[0].at, items[0].end] } : { e: "tuple", items });
    }
    if (this.is("[")) {
      this.i++;
      const items = [];
      while (!this.eat("]")) {
        const x = this.expr();
        if (this.is("for")) {
          this.i++;
          const pat = this.pattern();
          this.want("in");
          const over = this.expr(0, true);
          const test = this.eat("if") ? this.expr() : undefined;
          this.want("]");
          return node({ e: "listfor", x, pat, over, test });
        }
        items.push(x);
        if (this.eat(";")) items.push(this.expr());
        this.eat(",");
      }
      return node({ e: "list", items });
    }
    if (this.is("{")) {
      if (this.closureAhead()) return this.closure();
      return this.block();
    }
    if (this.is("||")) {
      this.i++;
      if (this.eat("->")) this.type();
      const body = this.is("{") ? this.block() : { e: "block", body: [this.expr()], line: t.line };
      return node({ e: "closure", params: [], body: body.body });
    }
    if (this.is("|")) {
      this.i++;
      const params = [];
      while (!this.eat("|")) {
        const mut = this.eat("mut");
        this.eat("move");
        const name = this.id();
        params.push({ name, mut, type: this.eat(":") ? this.type() : undefined });
        this.eat(",");
      }
      if (this.eat("->")) {
        this.type();
        while (this.is("from") || this.is("fails")) this.clause();
      }
      const body = this.is("{") ? this.block() : { e: "block", body: [this.expr()], line: t.line };
      return node({ e: "closure", params, body: body.body });
    }
    if (this.is(".")) {
      this.i++;
      const name = `.${this.id()}`;
      return this.construct(node({ e: "path", v: name }), cond);
    }
    if (t.t !== "id") throw new Error(`line ${t.line}: did not expect ${t.v}`);
    switch (t.v) {
      case "if": {
        this.i++;
        const test = this.expr(0, true);
        const then = this.block();
        let other;
        if (this.is("else")) {
          this.i++;
          other = this.is("if") ? { e: "block", body: [this.primary(false)], line: this.p.line } : this.block();
        }
        return node({ e: "if", test, then, other });
      }
      case "match": {
        this.i++;
        const x = this.expr(0, true);
        return node({ e: "match", x, arms: this.arms() });
      }
      case "while": {
        this.i++;
        const test = this.expr(0, true);
        const body = this.block();
        const other = this.eat("else") ? this.block() : undefined;
        return node({ e: "while", test, body, other });
      }
      case "for": {
        this.i++;
        const pat = this.pattern();
        if (this.eat(":")) this.type();
        this.want("in");
        const over = this.expr(0, true);
        const body = this.block();
        const other = this.eat("else") ? this.block() : undefined;
        return node({ e: "for", pat, over, body, other });
      }
      case "loop": {
        this.i++;
        const state = [];
        if (this.eat("("))
          while (!this.eat(")")) {
            const name = this.id();
            const type = this.eat(":") ? this.type() : undefined;
            this.want("=");
            state.push({ name, type, x: this.expr() });
            this.eat(",");
          }
        if (this.eat("->")) this.type();
        return node({ e: "loop", state, body: this.block() });
      }
      case "provide": {
        this.i++;
        const end = this.close(this.i);
        this.i = end + 1;
        return node({ e: "scope", body: this.block() });
      }
      case "scope":
      case "fork":
      case "all":
      case "race":
      case "defer":
      case "errdefer":
        if ((this.at(1).v === "{" && !cond) || t.v === "defer" || t.v === "errdefer" || (this.at(1).v === "(" && t.v !== "all" && t.v !== "race")) {
          this.i++;
          if (this.is("(") && t.v !== "defer" && t.v !== "errdefer") this.args();
          if (!this.is("{")) return node({ e: "scope", late: t.v.endsWith("defer"), body: { e: "block", body: [this.expr()], line: t.line } });
          if (t.v === "all" || t.v === "race") {
            this.want("{");
            const items = [];
            while (!this.eat("}")) {
              items.push(this.expr());
              this.eat(",");
            }
            return node({ e: "tuple", items });
          }
          return node({ e: "scope", late: t.v.endsWith("defer"), job: t.v === "fork", body: this.block() });
        }
    }
    this.i++;
    return this.construct(node({ e: "path", v: t.v }), cond);
  }
  /** Generic arguments after a name, and a struct's fields. */
  construct(node, cond) {
    if (this.is("<") && !this.p.nl && this.p.at === this.k[this.i - 1].end) {
      const save = this.i;
      const copy = this.k.slice();
      try {
        this.i++;
        const a = [];
        while (!this.angle()) {
          a.push(this.type());
          if (!this.eat(",") && !["  >", ">", ">>", ">=", ">>="].includes(this.p.v)) throw new Error("not type arguments");
        }
        node = { ...node, targs: a };
      } catch {
        this.i = save;
        this.k = copy;
      }
    }
    return node;
  }
  structAhead() {
    const a = this.at(1);
    const b = this.at(2);
    if (a.v === "}" && a.t !== "str") return true;
    if (a.v === ".." && a.t !== "str") return true;
    if (a.v === "move" || a.v === "mut") return false || (b.t === "id" && [",", "}", ":"].includes(this.at(3).v));
    return a.t === "id" && (b.t !== "str" && [":", ",", "}"].includes(b.v) || (b.t === "id" && b.nl && ([":", ",", "}"].includes(this.at(3).v) || this.at(3).nl)));
  }
  structBody(node) {
    this.want("{");
    const fields = [];
    let rest;
    while (!this.eat("}")) {
      if (this.eat("..")) rest = this.expr();
      else {
        this.eat("move") || this.eat("mut");
        const line = this.p.line;
        const at = this.p.at;
        const f = this.id();
        fields.push([f, this.eat(":") ? this.expr() : { e: "path", v: f, line, at }]);
      }
      this.eat(",");
    }
    return { ...node, e: "struct", name: dotted(node), fields, rest };
  }
  postfix(x, cond) {
    for (;;) {
      const t = this.p;
      if (t.t === "str" || t.t === "num" || t.t === "eof") return x;
      const end = () => this.k[this.i - 1].end;
      if (t.v === ".") {
        // On a new line a capital is the next arm of a `match`.
        if (t.nl && /^[A-Z]/.test(this.at(1).v ?? "")) return x;
        this.i++;
        const n = this.k[this.i++];
        x = this.construct({ e: "field", x, v: n.t === "num" ? String(n.v) : n.v, line: n.line, at: x.at, dot: t.at, end: end() }, cond);
        // `x.0.1` reads as one number.
        if (n.t === "num" && !Number.isInteger(n.v)) {
          const [a, b] = String(n.v).split(".");
          x = { ...x, v: b, x: { ...x, v: a } };
        }
        continue;
      }
      if (t.nl && t.v !== "?") return x;
      if (t.v === "(" && !["num", "str", "list", "if", "match", "closure", "block", "scope", "while", "for"].includes(x.e)) {
        const args = this.args();
        x = { e: "call", f: x, args, line: x.line, at: x.at, end: end() };
        continue;
      }
      if (t.v === "[") {
        this.i++;
        const i = this.expr();
        this.want("]");
        x = { e: "index", x, i, line: t.line, at: x.at, open: t.at, end: end() };
        continue;
      }
      if (t.v === "?") {
        this.i++;
        x = { e: "ask", x, line: x.line, at: x.at, end: end() };
        continue;
      }
      if (t.v === "{" && !["if", "match", "block", "scope", "while", "for", "loop", "num", "str", "list", "closure", "tuple", "try", "struct", "ask", "index"].includes(x.e)) {
        if (!cond && this.closureAhead()) {
          const c = this.closure();
          x = x.e === "call" ? { ...x, args: [...x.args, c], end: end() } : { e: "call", f: x, args: [c], line: x.line, at: x.at, end: end() };
          continue;
        }
        if (cond) return x;
        if (x.e !== "call" && this.structAhead()) {
          x = this.structBody(x);
          continue;
        }
        if (x.e === "call" || x.e === "path" || x.e === "field") {
          const b = this.block();
          const c = { e: "closure", params: [], body: b.body, line: b.line };
          x = x.e === "call" ? { ...x, args: [...x.args, c], end: end() } : { e: "call", f: x, args: [c], line: x.line, at: x.at, end: end() };
          continue;
        }
      }
      return x;
    }
  }
  arms() {
    this.want("{");
    const out = [];
    while (!this.eat("}")) {
      const line = this.p.line;
      const pat = this.pattern();
      const guard = this.eat("if") ? this.expr() : undefined;
      this.want("=>");
      const x = this.is("{") && !this.closureAhead() ? this.postfix(this.block(), false) : this.statement();
      out.push({ pat, guard, x, line });
      this.eat(",");
    }
    return out;
  }
  block() {
    const t = this.p;
    this.want("{");
    return { e: "block", body: this.statements("}"), line: t.line, at: t.at };
  }
  statements(stop) {
    const out = [];
    while (!this.eat(stop)) {
      if (this.eat(";") || this.eat(",")) continue;
      if (this.p.t === "eof") throw new Error("body not closed");
      out.push(this.statement());
    }
    return out;
  }
  statement() {
    const t = this.p;
    if (t.t === "id" && t.v === "let") {
      this.i++;
      const pat = this.pattern();
      const type = this.eat(":") ? this.type() : undefined;
      this.want("=");
      const x = this.expr();
      const other = this.eat("else") ? this.block() : undefined;
      return { e: "let", pat, type, x, other, line: t.line, at: t.at };
    }
    if (t.t === "id" && t.v === "assert" && this.at(1).v !== "(") {
      this.i++;
      return { e: "assert", x: this.expr(), line: t.line, at: t.at };
    }
    if (t.t === "id" && t.v === "assert") {
      this.i++;
      return { e: "assert", x: this.expr(), line: t.line, at: t.at };
    }
    const x = this.expr();
    if (ASSIGN.has(this.p.v) && this.p.t !== "str") {
      const op = this.k[this.i++].v;
      const value = this.expr();
      return { e: "assign", op, to: x, x: value, line: t.line, at: t.at, end: this.k[this.i - 1].end };
    }
    return x;
  }

  // Items -------------------------------------------------------------------------------------
  /** Every function, constant and type of a file. */
  file() {
    const out = { fns: [], consts: [], types: [], lost: [] };
    let ns = "";
    let attrs = [];
    while (this.p !== EOF) {
      const from = this.i;
      try {
        if (this.eat("@")) {
          attrs.push(this.attribute());
          continue;
        }
        if (this.is("namespace")) {
          this.i++;
          ns = this.id();
          while (this.eat(".")) ns += `.${this.id()}`;
          this.eat(";");
          continue;
        }
        const w = this.p.v;
        if (["pub", "priv", "linear", "shareable", "extern", "sealed", "default", "impl", "for"].includes(w) && w !== "impl") {
          this.i++;
          continue;
        }
        if (w === "fn") {
          this.i++;
          out.fns.push({ ...this.fn(), ns, attrs });
        } else if (w === "const") {
          this.i++;
          const line = this.p.line;
          let name = this.id();
          while (this.eat(".")) name += `.${this.id()}`;
          const type = this.eat(":") ? this.type() : undefined;
          this.want("=");
          out.consts.push({ name, type, x: this.expr(), ns, line });
          this.eat(";");
        } else if (w === "struct" || w === "enum" || w === "union") {
          this.i++;
          const line = this.p.line;
          const type = this.typeAtom();
          const fields = [];
          while (!this.is("{") && !this.is("(")) this.i++;
          if (this.is("(")) this.i = this.close(this.i) + 1;
          else {
            this.want("{");
            while (!this.eat("}")) {
              if (this.eat("@")) {
                this.attribute();
                continue;
              }
              if (this.eat("pub") || this.eat("priv") || this.eat(",") || this.eat(";")) continue;
              const name = this.id();
              if (w === "enum") {
                if (this.is("{")) {
                  this.i++;
                  while (!this.eat("}")) {
                    if (this.eat("@")) {
                      this.attribute();
                      continue;
                    }
                    if (this.eat(",") || this.eat(";") || this.eat("pub") || this.eat("priv")) continue;
                    const f = this.id();
                    this.want(":");
                    fields.push([`${name}.${f}`, this.type()]);
                    if (this.eat("=")) this.expr();
                  }
                } else if (this.is("(")) {
                  this.i++;
                  let n = 0;
                  while (!this.eat(")")) {
                    if (this.p.t === "id" && this.at(1).v === ":") this.i += 2;
                    fields.push([`${name}.${n++}`, this.type()]);
                    this.eat(",");
                  }
                }
                if (this.eat("=")) this.expr();
              } else {
                this.want(":");
                fields.push([name, this.type()]);
                if (this.eat("=")) this.expr();
              }
            }
          }
          out.types.push({ name: type.n, kind: w, fields, ns, attrs, line });
        } else if (w === "type") {
          this.i++;
          const name = this.id();
          this.want("=");
          out.types.push({ name, kind: "alias", to: this.type(), fields: [], ns, attrs });
          if (this.eat("where")) this.expr();
        } else if (w === "service" || w === "trait" || w === "layer" || w === "impl" || w === "bundle") {
          this.i++;
          if (w === "bundle") {
            while (!this.is("{")) this.i++;
            this.i = this.close(this.i) + 1;
          } else this.members(out, ns, w, attrs);
        } else if (w === "test" || w === "bench") {
          while (!this.is("{")) this.i++;
          this.i = this.close(this.i) + 1;
        } else throw new Error(`line ${this.p.line}: did not expect ${w}`);
        attrs = [];
      } catch (error) {
        out.lost.push(`${error.message}`);
        // The next line that begins an item.
        this.i = Math.max(from + 1, this.i);
        while (this.p !== EOF && !(this.p.nl && this.p.at === this.lineStart(this.p) && ["pub", "priv", "fn", "@", "struct", "enum", "layer", "service", "shareable", "const", "test", "namespace", "impl"].includes(this.p.v))) this.i++;
        attrs = [];
      }
    }
    return out;
  }
  lineStart(token) {
    return this.starts?.has(token.at) ? token.at : -1;
  }
  members(out, ns, kind, attrs) {
    const line = this.p.line;
    let owner = "";
    while (!this.is("{")) {
      if (kind === "layer" && this.is("(") && owner !== "") {
        const params = this.params();
        out.layerParams = params;
        owner = owner.trim();
        (out.layers ??= new Map()).set(`${ns}:${line}`, params);
        continue;
      }
      if (this.is("needs") || this.is("fails")) {
        this.clause();
        continue;
      }
      owner += this.p.v;
      this.i++;
    }
    const params = out.layers?.get(`${ns}:${line}`) ?? [];
    this.want("{");
    const state = [];
    let inner = [];
    while (!this.eat("}")) {
      if (this.eat("@")) {
        inner.push(this.attribute());
        continue;
      }
      if (this.eat("pub") || this.eat("priv") || this.eat(";") || this.eat("default")) continue;
      if (this.eat("fn")) {
        out.fns.push({ ...this.fn(), ns, attrs: [...attrs, ...inner], owner, outer: { params, state } });
        inner = [];
      } else if (this.is("type") || this.is("const")) {
        this.i++;
        this.id();
        if (this.eat(":")) this.type();
        if (this.eat("=")) this.is("[") || kind !== "impl" ? this.expr() : this.type();
      } else state.push(this.statement());
    }
    if (state.length) out.fns.push({ name: `${owner} opening`, params, body: { e: "block", body: state, line }, line, ns, attrs });
  }
  params() {
    this.want("(");
    const out = [];
    while (!this.eat(")")) {
      while (this.eat("@")) {
        this.attribute();
      }
      this.eat("...");
      const mut = this.eat("mut");
      this.eat("move");
      const name = this.id();
      const type = this.eat(":") ? this.type() : undefined;
      if (this.eat("=")) this.expr();
      out.push({ name, type, mut });
      this.eat(",");
    }
    return out;
  }
  fn() {
    const line = this.p.line;
    let name = this.id();
    while (this.eat(".")) name += `.${this.id()}`;
    if (this.is("<")) {
      this.i++;
      while (!this.angle()) {
        if (this.eat("?") || this.eat(",") || this.eat(":") || this.eat("+")) continue;
        this.type();
      }
      while (this.eat(".")) name += `.${this.id()}`;
    }
    const params = this.params();
    let ret;
    if (this.eat("->")) ret = this.type();
    const requires = [];
    for (;;) {
      if (this.is("needs") || this.is("fails") || this.is("from")) this.clause();
      else if (this.eat("requires")) requires.push(this.expr(0, true));
      else if (this.eat("ensures")) {
        if (this.is("{")) this.i = this.close(this.i) + 1;
        else {
          this.want("|");
          this.id();
          this.want("|");
          this.expr(0, true);
        }
      } else break;
    }
    let body;
    if (this.is("{")) body = this.block();
    else if (this.eat("=")) {
      this.eat("@");
      this.expr();
    }
    this.eat(";");
    return { name, params, ret, requires, body, line };
  }
}

export function dotted(x) {
  if (x.e === "path") return x.v;
  if (x.e === "field") {
    const left = dotted(x.x);
    return left === undefined ? undefined : `${left}.${x.v}`;
  }
  return undefined;
}

export function parseFile(src) {
  const { tokens } = lex(src);
  const p = new Parser(tokens);
  p.starts = new Set([0, ...[...src.matchAll(/\n/g)].map((m) => m.index + 1)]);
  return p.file();
}
