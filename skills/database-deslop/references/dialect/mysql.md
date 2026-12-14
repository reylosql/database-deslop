# MySQL dialect pack

*Verified: 2026-12-14 (MySQL 8.0.16 and later, and 8.4)*

Load this pack when the repository runs on MySQL. It holds the MySQL forms of rules whose core examples are Postgres.

## 1. Modeling (#3, #4, #6, #10, #11)

MySQL's default collation, `utf8mb4_0900_ai_ci`, ignores case and accents, so `UNIQUE (token)` treats `'AbC123'` and `'abc123'` as the same value. Declare `COLLATE utf8mb4_0900_as_cs` or `utf8mb4_bin` on case-sensitive tokens and slugs.

### Partial uniqueness

MySQL has no partial indexes. Instead, project the key into a stored generated column that is `NULL` for inactive rows, since a `UNIQUE` index allows any number of `NULL`s:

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

For soft-deleted tables that need uniqueness only among active rows, use `active_email VARCHAR(255) GENERATED ALWAYS AS (CASE WHEN archived_at IS NULL THEN email END) STORED, UNIQUE (active_email)`.

### JSON Schema variants

MySQL's `JSON_SCHEMA_VALID` `[MySQL 8.0.17+]` implements JSON Schema Draft 4, so write a variant's tag as `"enum": ["email"]` rather than `"const"`:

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

### Exclusive-arc foreign keys

MySQL rejects any foreign-key referential action that modifies a column read by a `CHECK` constraint. Attempting `ON DELETE SET NULL`, `ON DELETE SET DEFAULT`, `ON UPDATE CASCADE`, `ON UPDATE SET NULL`, or `ON UPDATE SET DEFAULT` fails with error `3823`, though `ON DELETE CASCADE` and `ON DELETE RESTRICT` are allowed.

Where `SET NULL` is needed, or many parent tables share the association, invert the design into a shared parent table such as `comment_threads`, or declare the exclusive-arc foreign keys with `ON DELETE RESTRICT` and update or delete the rows explicitly in a transaction:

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

### Types and triggers

Store instants as UTC `DATETIME(6)` with `DEFAULT (UTC_TIMESTAMP(6))`; `TIMESTAMP` ends in 2038. A column declared `updated_at datetime(6) not null default current_timestamp(6) on update current_timestamp(6)` needs no trigger unless an ORM writes `updated_at` back on save, because MySQL keeps whatever value the statement sends and a stale one moves the column backwards ([modeling-and-primitives.md](../modeling-and-primitives.md#8-database-primitives-10)).

MySQL triggers don't fire for rows removed by `ON DELETE CASCADE`, so archive cascaded children explicitly in a transaction.

Check driver options and `information_schema` for overrides that undo MySQL 8's safe defaults: `sql_mode=''` turns invalid dates into `'0000-00-00'`, a `utf8mb3` column cannot store 4-byte characters such as emoji, and a MyISAM table ignores foreign keys and transactions.

## 2. Migrations (#13, #14)

MySQL runs `ALTER TABLE` under the `INSTANT`, `INPLACE`, or `COPY` algorithm: `INSTANT` changes only metadata, `INPLACE` works inside the storage engine and usually lets writes continue, and `COPY` copies the table and blocks writes until it finishes. Appending a column with `ADD COLUMN` can use `ALGORITHM=INSTANT` from 8.0.12, while `ADD COLUMN` anywhere and `DROP COLUMN` support it from 8.0.29. Adding a foreign key to an existing table, changing a column's type or collation incompatibly, and removing an `ENUM` member still copy the table or block writes.

Pin the algorithm on production statements (for example, `ALTER TABLE orders ADD INDEX ..., ALGORITHM=INPLACE`) so MySQL fails instead of quietly falling back to `COPY`, and check migration helpers for a `COPY` default. Add `LOCK=NONE` only when no supported server is Galera-based. Percona XtraDB Cluster and MariaDB Galera refuse `LOCK=NONE` on every in-place `ALTER` (Ghost ran into this in TryGhost/Ghost#33689), and MySQL takes the weakest lock the algorithm allows when `LOCK` is omitted anyway. Never turn off `foreign_key_checks` just to get `INPLACE`, because doing so skips foreign-key validation.

MySQL commits the open transaction before and after every DDL statement. If a migration fails on its second statement, the first remains applied for good, so keep risky DDL in its own migration file. Even one ORM column definition can compile to multiple `ALTER`s; for example, Knex emits separate `ALTER` statements for a column and its unique index or foreign key, each committing on its own. A rerun guard that checks only for the column then skips the index after a failure between them, so put those clauses in a single `ALTER`.

Statements like `INSERT ... RETURNING`, `CREATE INDEX IF NOT EXISTS`, and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` are MariaDB syntax and fail with error `1064` on MySQL 8.0 and 8.4.

## 3. Concurrency (#24, #26)

InnoDB defaults to `REPEATABLE READ` and locks more than people expect. An `UPDATE` or `DELETE` whose predicate has no index locks every row it scans along with the gaps between index entries. Both `SELECT ... FOR UPDATE` on rows that don't exist and `INSERT ... ON DUPLICATE KEY UPDATE` take gap locks too, and those often deadlock. Index the predicates of writes, retry the whole transaction on `1213`, and watch lock waits under concurrent load.

A deadlock (`1213`) rolls back the whole transaction, whereas a lock-wait timeout (`1205`) rolls back only the statement unless `innodb_rollback_on_timeout` is on. Code that catches a deadlock inside a transaction and carries on runs every later statement in autocommit, outside its locks, and its `COMMIT` commits nothing. Rethrow database errors caught inside a transaction.

Under `REPEATABLE READ`, running `SELECT COUNT(*)` after your own insert doesn't see another transaction's uncommitted insert, so inserting and then counting doesn't hold a cap. Lock the parent row first (`SELECT ... FROM workspaces WHERE id = ? FOR UPDATE`).

Append to a JSON array column in SQL with `JSON_ARRAY_APPEND(COALESCE(col, JSON_ARRAY()), '$', CAST(? AS JSON))` rather than reading it, changing it in JavaScript, and writing it back.

MySQL's `GET_LOCK()` is a session lock. Release it in `finally`, and don't rely on it behind a pooler that hands sessions between requests, because the lock stays tied to the session.

## 4. Queries (#32, #34)

MySQL differs from Postgres on several common query constructs:

- Write null-safe inequality as `NOT (status <=> 'archived')`.
- Because MySQL has no `FILTER` clause, write conditional counts with `COALESCE(SUM(cond), 0)`.
- Don't rely on `JSON_ARRAYAGG(...)` preserving order, because MySQL doesn't guarantee it.
- Use `max_execution_time` to cap `SELECT` duration.

For keyset pagination, the row-value form `(created_at, id) < (?, ?)` walks the whole ordered index (`type: index`). Expand it into an `OR` so InnoDB uses a range scan (`type: range`):

```sql
-- MySQL 8+: index range scan backed by (created_at desc, id desc)
select id, title, created_at
from posts
where created_at < ?
   or (created_at = ? and id < ?)
order by created_at desc, id desc
limit 20;
```

## 5. Diagnostics

These read-only queries inspect a `SELECT` plan, the session mode and client character set, and any tables or columns not using `InnoDB` and `utf8mb4`, which can differ from the database's defaults:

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
