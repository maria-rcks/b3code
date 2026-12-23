// Preload (NODE_OPTIONS=--require) that records every statement node:sqlite runs, one JSONL file per
// thread, with parameters, rows and errors. T3_SQLTRACE_DIR names the output directory.
const fs = require("node:fs");
const path = require("node:path");
const { threadId } = require("node:worker_threads");
const dir = process.env.T3_SQLTRACE_DIR;
if (dir) {
  const { DatabaseSync, StatementSync } = require("node:sqlite");
  let fd;
  const enc = (v) => {
    if (typeof v === "bigint") return { i: v.toString() };
    if (typeof v === "number") return Number.isInteger(v) && !Object.is(v, -0) ? v : { r: v === v ? String(v) : "nan" };
    if (ArrayBuffer.isView(v)) return { b: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("hex") };
    if (v === undefined) return { u: 1 };
    if (v !== null && typeof v === "object") return { o: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) };
    return v;
  };
  const row = (r) => (Array.isArray(r) ? r.map(enc) : r === undefined ? null : Object.values(r).map(enc));
  const emit = (o) => {
    fd ??= fs.openSync(path.join(dir, `${process.pid}-${threadId}.jsonl`), "a");
    fs.writeSync(fd, JSON.stringify(o) + "\n");
  };
  let next = 0;
  const ids = new WeakMap();
  const id = (db) => {
    let n = ids.get(db);
    if (n === undefined) {
      ids.set(db, (n = next++));
      let file = null;
      try { file = db.location(); } catch {}
      emit({ d: n, op: "open", file });
    }
    return n;
  };
  const err = (e) => ({ m: String(e && e.message), c: e && e.errcode });
  const { prepare, exec, close } = DatabaseSync.prototype;
  const meta = new WeakMap();
  DatabaseSync.prototype.exec = function (sql) {
    const d = id(this);
    try { const r = exec.call(this, sql); emit({ d, op: "exec", sql }); return r; }
    catch (e) { emit({ d, op: "exec", sql, err: err(e) }); throw e; }
  };
  DatabaseSync.prototype.prepare = function (sql, ...rest) {
    const d = id(this);
    try { const s = prepare.call(this, sql, ...rest); meta.set(s, { d, sql }); return s; }
    catch (e) { emit({ d, op: "prepare", sql, err: err(e) }); throw e; }
  };
  DatabaseSync.prototype.close = function () { const d = id(this); emit({ d, op: "close" }); return close.call(this); };
  for (const op of ["run", "all", "get"]) {
    const real = StatementSync.prototype[op];
    StatementSync.prototype[op] = function (...p) {
      const m = meta.get(this) ?? { d: -1, sql: this.sourceSQL };
      try {
        const r = real.apply(this, p);
        emit({ ...m, op, p: p.map(enc), ...(op === "run" ? { ch: Number(r.changes) } : { rows: op === "all" ? r.map(row) : r === undefined ? [] : [row(r)] }) });
        return r;
      } catch (e) { emit({ ...m, op, p: p.map(enc), err: err(e) }); throw e; }
    };
  }
  const iterate = StatementSync.prototype.iterate;
  StatementSync.prototype.iterate = function (...p) {
    const m = meta.get(this) ?? { d: -1, sql: this.sourceSQL };
    const rows = [];
    let done = false;
    const finish = (extra) => { if (!done) { done = true; emit({ ...m, op: "all", p: p.map(enc), rows, ...extra }); } };
    let it;
    try { it = iterate.apply(this, p); } catch (e) { finish({ err: err(e) }); throw e; }
    return {
      [Symbol.iterator]() { return this; },
      next() {
        try { const n = it.next(); if (n.done) finish({}); else rows.push(row(n.value)); return n; }
        catch (e) { finish({ err: err(e) }); throw e; }
      },
      return(v) { finish({ part: 1 }); return it.return ? it.return(v) : { done: true, value: v }; },
    };
  };
}
