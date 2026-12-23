// Preload: copies every test database that holds threads to T3_DBDUMP_DIR when it closes.
const fs = require("node:fs"), path = require("node:path");
const { threadId } = require("node:worker_threads");
const dir = process.env.T3_DBDUMP_DIR;
if (dir) {
  const { DatabaseSync } = require("node:sqlite");
  const { close, exec, prepare } = DatabaseSync.prototype;
  let n = 0;
  DatabaseSync.prototype.close = function () {
    try {
      const has = prepare.call(this, "SELECT count(*) AS n FROM sqlite_schema WHERE name = 'orchestration_v2_projection_threads'").get();
      if (has.n > 0 && prepare.call(this, "SELECT count(*) AS n FROM orchestration_v2_projection_threads").get().n > 0) {
        const file = path.join(dir, `${process.pid}-${threadId}-${n++}.sqlite`);
        exec.call(this, `VACUUM INTO '${file}'`);
      }
    } catch (e) { fs.appendFileSync(path.join(dir, "errors.txt"), String(e) + "\n"); }
    return close.call(this);
  };
}
