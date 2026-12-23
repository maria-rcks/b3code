// NODE_OPTIONS=--require keep.cjs, with T3_KEEP_DIR set: keeps a copy of every database a test closes
// that holds a thread, so the proofs can read what the TypeScript server really writes.
const path = require("node:path");
const { threadId } = require("node:worker_threads");
const dir = process.env.T3_KEEP_DIR;
if (dir) {
  const { DatabaseSync } = require("node:sqlite");
  const { close } = DatabaseSync.prototype;
  let next = 0;
  DatabaseSync.prototype.close = function () {
    try {
      const n = this.prepare("SELECT count(*) AS n FROM orchestration_v2_projection_threads").get().n;
      if (n > 0) this.exec(`VACUUM INTO '${path.join(dir, `${process.pid}-${threadId}-${next++}.sqlite`)}'`);
    } catch {}
    return close.call(this);
  };
}
