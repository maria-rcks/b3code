# What the server asks of SQLite

Source: every statement `node:sqlite` ran while 184 test files of `apps/server` executed, recorded by
`tools/sqltrace/hook.cjs` (parameters, rows and errors included), collapsed by `tools/sqltrace/harvest.py`.
About 1.2 million executions, 5,252 distinct texts, 1,283 shapes after folding literals.

Final schema at migration 130: 71 tables, 206 indexes, 13 triggers, one FTS5 table.

## What stock pkg/bsqlite does with it

- On the real file: 445 of the 445 read shapes that stock sqlite3 accepts are refused. The file has `auto_vacuum=INCREMENTAL`
  and expression indexes, and either one alone is a refusal.
- On a copy with auto-vacuum off, expression indexes dropped and the search table removed: 63 of 435 still refused.
  They are the shell read, turn-item windows, retention sweeps and workflow lists, so the hot reads.

## Missing features the list proves are needed

| Feature | Where |
| --- | --- |
| Pointer-map pages (`auto_vacuum=INCREMENTAL`), `incremental_vacuum(1)`, root-page relocation | every fresh database |
| Expression indexes: maintenance, seeks, index-only reads of `json_extract` keys | 13 indexes |
| Partial-index implication from the query's WHERE terms | about 40 indexes |
| General correlated subqueries (EXISTS, scalar, IN) at any depth | 251 shapes use EXISTS |
| `WITH RECURSIVE`, `NOT MATERIALIZED`, CTE in UPDATE | 11 recursive shapes |
| `INDEXED BY`, `CROSS JOIN` order | 83 and 39 shapes |
| `GLOB` in queries and index predicates | 7 shapes, 2 indexes |
| `UPDATE ... FROM`, upsert, `RETURNING` | 22, 56, 54 shapes |
| Window `row_number`, `lag`, running `sum` | 12 shapes |
| FTS5 `trigram remove_diacritics 1`, contentless, `contentless_delete=1`, `delete-all`, rowid deletes | message search |
| Triggers that run upserts, `INSERT ... SELECT`, FTS writes and nested triggers | 13 triggers |
| `pragma_table_info()` table function, `wal_checkpoint(NOOP)`, `VACUUM INTO`, `ALTER TABLE DROP COLUMN` | migrations, maintenance |

`PRAGMA foreign_keys=ON` matters for two `ON DELETE CASCADE` references to `scheduled_tasks`.
`@effect` cluster tables (`cluster_*`) live in the same file and use `ON CONFLICT`, `RETURNING` and `CURRENT_TIMESTAMP`.

## Approach

`vendor/bsqlite` keeps its pager, WAL, locking, recovery and B-tree editor. `vendor/bsqlite/engine` adds one general SQL
engine on top of them. The older specialised SQL layer stays untouched for upstream merges and is not used by `db`.
