# MySQL dialect pack

*Verified: 2026-12-09 (MySQL 8.0.16+ / 8.4)*

Load this pack when the repository runs on MySQL. It holds the MySQL forms of rules whose core examples are Postgres.

## 1. Modeling (#3, #4, #6, #10, #11)

- **Collation uniqueness (#3):** the default `utf8mb4_0900_ai_ci` is case- and accent-insensitive, so `UNIQUE (token)` treats `'AbC123'` and `'abc123'` as one value. Declare `COLLATE utf8mb4_0900_as_cs` or `utf8mb4_bin` on case-sensitive tokens and slugs.
- **Partial uniqueness (#6, #10):** MySQL has no partial indexes. Project the active key through a generated column that is `NULL` when inactive, since `UNIQUE` allows many `NULL`s.

On MySQL 8+, use a stored generated column that evaluates to `NULL` when inactive (since MySQL allows multiple `NULL`s in a `UNIQUE` index):

```sql
-- MySQL 8+
create table payment_methods (
  id bigint auto_increment primary key,
  user_id bigint not null,
  is_default boolean not null default false,
  default_user_id bigint generated always as (case when is_default then user_id end) stored,
  unique key payment_methods_one_default_uidx (default_user_id)
);
```

The same pattern gives active-only uniqueness on soft-deleted tables: `active_email VARCHAR(255) GENERATED ALWAYS AS (CASE WHEN archived_at IS NULL THEN email END) STORED, UNIQUE (active_email)`.

- **JSON Schema variants (#4):**

MySQL `[MySQL 8.0.17+]` uses Draft 4 (`"enum": ["email"]` instead of `"const"`):

```sql
create table notifications (
  id bigint auto_increment primary key,
  user_id bigint not null,
  config json not null,
  foreign key (user_id) references users (id),
  check (json_schema_valid('{
    "type": "object",
    "oneOf": [
      {
        "properties": {
          "channel": { "enum": ["email"] },
          "address": { "type": "string", "minLength": 3 }
        },
        "required": ["channel", "address"],
        "additionalProperties": false
      },
      {
        "properties": {
          "channel": { "enum": ["webhook"] },
          "url": { "type": "string", "minLength": 1 },
          "secret_id": { "type": "string", "minLength": 1 }
        },
        "required": ["channel", "url", "secret_id"],
        "additionalProperties": false
      }
    ]
  }', config))
);
```

- **Exclusive-arc FKs (#4):**

On MySQL `[MySQL 8.0.16+]`, columns referenced in a `CHECK` constraint **cannot** use referential actions that modify the column (`ON DELETE SET NULL`, `ON DELETE SET DEFAULT`, `ON UPDATE CASCADE`, `ON UPDATE SET NULL`, `ON UPDATE SET DEFAULT` — error `3823`; `ON DELETE CASCADE` and `ON DELETE RESTRICT` are allowed). When you need `SET NULL` semantics or many parent tables share the association, use `ON DELETE RESTRICT` and update/delete explicitly in a transaction, or invert into a shared parent (`comment_threads`):

```sql
-- MySQL 8.0.16+: exclusive-arc FKs without cascading referential actions on CHECK columns
create table comments (
  id bigint auto_increment primary key,
  post_id bigint null,
  issue_id bigint null,
  body text not null,
  foreign key (post_id) references posts (id) on delete restrict,
  foreign key (issue_id) references issues (id) on delete restrict,
  check (((post_id is not null) + (issue_id is not null)) = 1)
);
```

- **Types (#11):** store instants as UTC `DATETIME(6)` with `DEFAULT (UTC_TIMESTAMP(6))`; `TIMESTAMP` caps at 2038. Keep `VARCHAR(n)`. Declare `updated_at datetime(6) not null default current_timestamp(6) on update current_timestamp(6)` natively instead of a trigger.
- **Triggers do not fire on `ON DELETE CASCADE`.** Archive cascaded children explicitly in a transaction.
- **Legacy overrides:** explicit `sql_mode=''`, `utf8mb3` columns, and MyISAM tables lose 4-byte UTF-8, coerce invalid dates to `'0000-00-00'`, and ignore FKs and transactions. MySQL 8 defaults are strict, `utf8mb4`, and InnoDB, so audit driver options and `information_schema` for overrides.

## 2. Migrations (#13, #14)

- **Online DDL spectrum (`INSTANT` vs. `INPLACE` vs. `COPY`).** Trailing `ADD COLUMN` supports `ALGORITHM=INSTANT` from MySQL 8.0.12+; any-position `ADD COLUMN` and `DROP COLUMN` support `INSTANT` from MySQL 8.0.29+. Adding a `FOREIGN KEY` to an existing table, changing incompatible column types/collations, or removing an `ENUM` member still requires copying or blocking writes.
- **Pin `ALGORITHM` on the production statement** (`ALTER TABLE orders ADD INDEX ..., ALGORITHM=INPLACE`) so MySQL fails loudly instead of silently falling back to a table-locking `COPY`. Add `LOCK=NONE` only when no supported server is Galera-based: Percona XtraDB Cluster and MariaDB Galera reject `LOCK=NONE` on every in-place `ALTER` (TryGhost/Ghost#33689). Without a `LOCK` clause MySQL takes the weakest lock the algorithm allows. Never disable `foreign_key_checks` merely to force `INPLACE`.
- **`ALGORITHM=COPY` rebuilds the table and blocks writes throughout.** Check migration helpers for a `COPY` default; a nullable or defaulted `ADD COLUMN` can be `INSTANT` on 8.0.29+.
- **One ORM column definition can compile to several `ALTER`s** (a column plus its unique index or FK in Knex), each committed separately. A rerun guard that checks only for the column skips the index after a failure between them; put the clauses in one `ALTER`.
- **Implicit DDL commits.** MySQL commits the active transaction implicitly before and after every DDL statement. A multi-statement migration file that fails on statement 2 leaves statement 1 permanently applied — keep risky DDL statements isolated in separate migrations.
- **MariaDB syntax hallucinations.** `INSERT ... RETURNING`, `CREATE INDEX IF NOT EXISTS`, and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` are syntax errors (`1064`) on MySQL 8.0 / 8.4.

## 3. Concurrency (#24, #26)

MySQL InnoDB defaults to `REPEATABLE READ`. An unindexed `UPDATE` or `DELETE` scans and locks every examined row plus index gaps, and `SELECT ... FOR UPDATE` on missing rows or `INSERT ... ON DUPLICATE KEY UPDATE` take gap locks that frequently deadlock. Index write predicates, retry `1213` around the whole transaction, and inspect lock waits under concurrency.

A deadlock (`1213`) rolls back the **whole** transaction, while a lock-wait timeout (`1205`) rolls back only the statement unless `innodb_rollback_on_timeout` is on. Code that catches a deadlock inside a transaction and continues runs every later statement in autocommit, outside its locks, and its `COMMIT` commits nothing; rethrow database errors from `try/catch` blocks inside transactions.

Under `REPEATABLE READ`, a plain `SELECT COUNT(*)` after your own insert does not see a concurrent uncommitted insert, so insert-then-count does not enforce a cap. Lock the parent row first (`SELECT ... FROM workspaces WHERE id = ? FOR UPDATE`). Append to a JSON array column in SQL (`JSON_ARRAY_APPEND(COALESCE(col, JSON_ARRAY()), '$', CAST(? AS JSON))`) rather than reading and rewriting it in JS. `GET_LOCK()` is a session lock: release it in `finally`, and never rely on it behind a pooler that reassigns sessions.

## 4. Queries (#32, #34)

- **Null-safe inequality:** `NOT (status <=> 'archived')`.
- **Keyset pagination:** the row-value form `(created_at, id) < (?, ?)` degrades to a full ordered index walk (`type: index`). Write the expanded `OR` so InnoDB performs a `type: range` scan:

```sql
-- MySQL 8+: index range scan backed by (created_at desc, id desc)
select id, title, created_at
from posts
where created_at < ?
   or (created_at = ? and id < ?)
order by created_at desc, id desc
limit 20;
```

- **Aggregates:** `JSON_ARRAYAGG(...)` does not guarantee order, and MySQL lacks `FILTER`; use `COALESCE(SUM(cond), 0)`.
- **Timeouts:** `max_execution_time` caps `SELECT`s.

## 5. Diagnostics (read-only)

On MySQL, inspect actual table engines and column charsets (not only database defaults) alongside the active session mode:

```sql
explain <select_query>;
select @@session.sql_mode, @@session.character_set_client;
select table_name, engine, table_collation
from information_schema.tables
where table_schema = database()
  and (engine <> 'InnoDB' or table_collation not like 'utf8mb4%');
select table_name, column_name, character_set_name
from information_schema.columns
where table_schema = database()
  and character_set_name is not null
  and character_set_name <> 'utf8mb4';
```
