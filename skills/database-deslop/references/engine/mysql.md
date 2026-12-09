# MySQL (8.0 / 8.4)

Verified: 2026-12-09 (live-tested on MySQL 8.4.11).

## Online DDL & migration traps

- **Implicit DDL commits:** MySQL commits the active transaction implicitly before and after every DDL statement. A multi-statement migration that fails on statement 2 leaves statement 1 permanently applied — isolate risky DDL statements into separate migrations.
- **Online DDL spectrum (`INSTANT` / `INPLACE` / `COPY`):** Trailing `ADD COLUMN` has supported `ALGORITHM=INSTANT` since MySQL 8.0.12; any-position `ADD COLUMN` and `DROP COLUMN` support `INSTANT` from MySQL 8.0.29+. Adding a foreign key to an existing table, changing incompatible types/collations, or removing an `ENUM` member still requires `COPY` or blocks writes.
- **Pin `ALGORITHM` and `LOCK` on live migrations** (e.g., `ALTER TABLE orders ADD INDEX ..., ALGORITHM=INPLACE, LOCK=NONE;`) so MySQL fails loudly instead of silently falling back to a blocking `COPY`. Never disable `foreign_key_checks` merely to force `INPLACE`.
- **MariaDB syntax hallucinations *(verified MySQL 8.4.11)*:** `INSERT ... RETURNING`, `CREATE INDEX IF NOT EXISTS`, and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` are **syntax errors** on MySQL 8.4 (models learn them from MariaDB).

## Schema & semantics traps

- **`CHECK` constraints + mutating FK actions:** Enforced from MySQL 8.0.16+, but columns referenced in a `CHECK` constraint **cannot** use referential actions that modify the column (`ON DELETE SET NULL`, `ON UPDATE CASCADE`, `ON UPDATE SET NULL` — error `3823`). `ON DELETE CASCADE` and `ON DELETE RESTRICT` are allowed.
- **Triggers do not fire on `ON DELETE CASCADE`:** Documented InnoDB behavior — never rely on `AFTER DELETE` triggers for auditing or archiving cascaded child deletes.
- **Default case- and accent-insensitive collation *(verified MySQL 8.4.11)*:** Under default `utf8mb4_0900_ai_ci`, `'AbC123' = 'abc123'` and `'resume' = 'résumé'` both evaluate to true. For API keys, tokens, or case-sensitive slugs, declare `COLLATE utf8mb4_0900_as_cs` or `utf8mb4_bin`.
- **`REPLACE INTO` destroys children and resets columns *(verified MySQL 8.4.11)*:** `REPLACE INTO` executes `DELETE` + `INSERT`, firing `ON DELETE CASCADE` on child tables and resetting omitted columns to defaults. Use `INSERT ... ON DUPLICATE KEY UPDATE`.
- **No partial indexes:** To enforce conditional uniqueness (e.g., one active email or one default payment method per user), project the active key through a `STORED` generated column that evaluates to `NULL` when inactive, then add a `UNIQUE KEY` on that generated column.
- **No `FILTER (WHERE ...)` or `IS DISTINCT FROM`:** Use `COALESCE(SUM(cond), 0)` for filtered counts and `NOT (a <=> b)` for null-safe inequality.
- **Legacy overrides:** MySQL 8 defaults to `InnoDB`, `utf8mb4`, and strict `sql_mode`, so audit connection configs and `information_schema` (`tables.engine <> 'InnoDB'`, `columns.character_set_name <> 'utf8mb4'`, and `@@sql_mode`) for explicit `sql_mode=''`, `utf8mb3`, or `MyISAM` overrides rather than assuming defaults are wrong.

## Concurrency & indexing

- **InnoDB `REPEATABLE READ` gap locks:** Unlike Postgres `READ COMMITTED`, InnoDB defaults to `REPEATABLE READ`. Unindexed `UPDATE`/`DELETE` statements scan and lock every examined row and index gap; concurrent `SELECT ... FOR UPDATE` on missing keys or `INSERT ... ON DUPLICATE KEY UPDATE` place gap locks that frequently deadlock (`1213`). Index write predicates and retry error `1213` around the whole transaction.
- **Keyset pagination *(verified MySQL 8.4.11)*:** Row-value comparisons `(created_at, id) < (?, ?)` degrade to an ordered full index walk (`type: index`) with filtering rather than an index range seek. Write the expanded `OR` predicate backed by `(created_at desc, id desc)` to get `type: range`:
  ```sql
  select id, title, created_at
  from posts
  where created_at < ?
     or (created_at = ? and id < ?)
  order by created_at desc, id desc
  limit 20;
  ```
- **Set-based list membership:** Unpack a single JSON array parameter via `WHERE id IN (SELECT ids.id FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT PATH '$')) AS ids)` so duplicate inputs never duplicate output rows and `.execute()` prepared statements don't churn.
- **Timestamps:** Prefer UTC `DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6))` over `TIMESTAMP` (2038 limit); use native `ON UPDATE CURRENT_TIMESTAMP(6)` for `updated_at`.
