# `db`: the interface other packages code against

One `Db` is one connection: linear, single-owner, blocking. Keep it off the reactor thread.

```blood
let d: db.Db = db.open(path, db.OpenOptions { read_only: false })?      // applies the server's pragmas
defer db.close(move d)

let rows = db.query(mut d, "SELECT thread_id, ordinal FROM t WHERE thread_id = ?", [db.text(id)])?
for i in 0..rows.len() { let id = rows.text(i, 0); let n = rows.int(i, 1) }
let done = db.run(mut d, "DELETE FROM t WHERE thread_id = ?", [db.text(id)])?   // done.changes, done.last_rowid
db.begin(mut d)?  db.commit(mut d)?  db.rollback(mut d)?                       // BEGIN IMMEDIATE
db.savepoint(mut d)?  db.release(mut d)?  db.rollback_savepoint(mut d)?        // nested withTransaction
db.migrate(mut d)?                                                            // -> Vec<(id, name)> that ran
db.checkpoint(mut d)?  db.set_autocheckpoint(mut d, pages)?                    // move WAL checkpoints off the writer
db.import_v1(path, pid)?                                                      // before open: copy state.sqlite in once, as initializeV2Database does
db.run(mut d, "VACUUM INTO ?", [db.text(copy)])?  db.run(mut d, "VACUUM", [])?     // neither inside a transaction
db.readable_search_text(text)                                                // what a message's search_text column holds
```

- Values: `Value.Null | Int(i64) | Real(f64) | Text(str) | Blob(Vec<u8>)`; helpers `db.text`, `db.opt_text`, `db.int`, `db.opt_int`, `db.bool`, `db.null`.
- Cells: `rows.text(r, c)`, `rows.opt_text(r, c)`, `rows.int(r, c)`, `rows.opt_int(r, c)`, `rows.real(r, c)`, `rows.is_null(r, c)`, `rows.text_view(r, c)` (no copy); `rows.col("name")` gives the index, if any.
- Failures: `db.SqlError { code, message }`. `code` is SQLite's extended result code (5 busy, 11 corrupt, 26 not a database,
  2067 unique, 1555 primary key, 787 foreign key, 1 SQL error) and `message` is SQLite's text.
- A message row must be written with `search_text = readable_search_text(text)`; the search triggers index it.
- `db.OpenOptions { exclusive: true }` fails with code 5 while any other connection has the file open, even an idle one. It
  stands in for `PRAGMA locking_mode = EXCLUSIVE`, for repairs that must not run beside a server.
- Statements are compiled once per text and kept in an LRU of 200, as in the TypeScript client. Always bind, never interpolate.
