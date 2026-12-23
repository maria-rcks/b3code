// A database with only the migration ledger this release leaves, then changed by some SQL.
// Usage: node seed-history.mjs <apps/server/src> <database> [sql]
import { DatabaseSync } from "node:sqlite";
const [, , source, file, sql] = process.argv;
const { migrationManifest } = await import(`${source}/persistence/Migrations.ts`);
const db = new DatabaseSync(file);
db.exec("CREATE TABLE effect_sql_migrations (migration_id integer PRIMARY KEY NOT NULL, created_at datetime NOT NULL DEFAULT current_timestamp, name VARCHAR(255) NOT NULL)");
const add = db.prepare("INSERT INTO effect_sql_migrations(migration_id, name) VALUES (?, ?)");
for (const [id, name] of migrationManifest) add.run(id, name);
if (sql) db.exec(sql);
db.close();
