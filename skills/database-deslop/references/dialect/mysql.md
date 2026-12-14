# MySQL dialect pack

*Verified: 2026-12-14 (MySQL 8.0.16 and later, and 8.4)*

Load this pack when the repository runs on MySQL. It holds the MySQL forms of rules whose core examples are Postgres.

## 1. Modeling (#3, #4, #6, #10, #11)

The default collation, `utf8mb4_0900_ai_ci`, ignores case and accents, so `UNIQUE (token)` treats `'AbC123'` and `'abc123'` as one value. Declare `COLLATE utf8mb4_0900_as_cs` or `utf8mb4_bin` on case-sensitive tokens and slugs.

### Partial uniqueness

MySQL has no partial indexes. A stored generated column that is `NULL` for inactive rows does the same job, because a `UNIQUE` index allows any number of `NULL`s:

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

The same pattern gives active-only uniqueness on a table with soft deletes: `active_email VARCHAR(255) GENERATED ALWAYS AS (CASE WHEN archived_at IS NULL THEN email END) STORED, UNIQUE (active_email)`.

### JSON Schema variants

`JSON_SCHEMA_VALID` `[MySQL 8.0.17+]` implements JSON Schema Draft 4, so a variant's tag is `"enum": ["email"]` rather than `"const"`:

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

A column that a `CHECK` constraint reads can't take a referential action that changes it: `ON DELETE SET NULL`, `ON DELETE SET DEFAULT`, `ON UPDATE CASCADE`, `ON UPDATE SET NULL` and `ON UPDATE SET DEFAULT` all fail with error `3823`, while `ON DELETE CASCADE` and `ON DELETE RESTRICT` are allowed. Where `SET NULL` is needed, or many parent tables share the association, use `ON DELETE RESTRICT` and update or delete explicitly in a transaction, or invert the design into a shared parent such as `comment_threads`:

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

Store instants as UTC `DATETIME(6)` with `DEFAULT (UTC_TIMESTAMP(6))`; `TIMESTAMP` ends in 2038. `updated_at datetime(6) not null default current_timestamp(6) on update current_timestamp(6)` needs no trigger, unless an ORM writes `updated_at` back on save: MySQL keeps a value the statement sets, so a stale one moves the column backwards ([modeling-and-primitives.md](../modeling-and-primitives.md#8-database-primitives-10)).

Triggers don't fire for rows that `ON DELETE CASCADE` deletes, so archive cascaded children explicitly in a transaction.

Three overrides undo MySQL 8's safe defaults: `sql_mode=''` turns invalid dates into `'0000-00-00'`, a `utf8mb3` column can't store 4-byte characters such as emoji, and a MyISAM table ignores foreign keys and transactions. Look for them in the driver options and in `information_schema`.

## 2. Migrations (#13, #14)

MySQL runs an `ALTER TABLE` with one of three algorithms: `INSTANT` changes only metadata, `INPLACE` works inside the storage engine and usually lets writes continue, and `COPY` copies the table and blocks writes until it's done. `ADD COLUMN` at the end of the table can be `ALGORITHM=INSTANT` from 8.0.12, and `ADD COLUMN` anywhere and `DROP COLUMN` from 8.0.29. Adding a foreign key to an existing table, changing a column's type or collation incompatibly, and removing an `ENUM` member still copy the table or block writes.

Pin the algorithm on the production statement, as in `ALTER TABLE orders ADD INDEX ..., ALGORITHM=INPLACE`, so MySQL fails instead of quietly falling back to `COPY`. Add `LOCK=NONE` only when no supported server is Galera-based: Percona XtraDB Cluster and MariaDB Galera refuse `LOCK=NONE` on every in-place `ALTER` (Ghost ran into this in TryGhost/Ghost#33689), and without a `LOCK` clause MySQL takes the weakest lock the algorithm allows anyway. Never turn off `foreign_key_checks` just to get `INPLACE`. Check migration helpers for a `COPY` default.

MySQL commits the open transaction before and after every DDL statement, so a migration file that fails on its second statement leaves the first applied for good; keep risky DDL in migrations of its own. One ORM column definition can compile to several `ALTER`s, such as a column and then its unique index or foreign key in Knex, each committed separately. A rerun guard that checks only for the column then skips the index after a failure between them; put the clauses in one `ALTER`.

`INSERT ... RETURNING`, `CREATE INDEX IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` are MariaDB syntax, and fail with `1064` on MySQL 8.0 and 8.4.

## 3. Concurrency (#24, #26)

InnoDB defaults to `REPEATABLE READ`, and locks more than people expect. An `UPDATE` or `DELETE` whose predicate has no index locks every row it scans, and the gaps between index entries. `SELECT ... FOR UPDATE` on rows that don't exist, and `INSERT ... ON DUPLICATE KEY UPDATE`, take gap locks too, and those often deadlock. Index the predicates of writes, retry the whole transaction on `1213`, and watch lock waits under concurrent load.

A deadlock (`1213`) rolls back the whole transaction, while a lock-wait timeout (`1205`) rolls back only the statement, unless `innodb_rollback_on_timeout` is on. Code that catches a deadlock inside a transaction and carries on runs every later statement in autocommit, outside its locks, and its `COMMIT` commits nothing; rethrow database errors caught inside a transaction.

Under `REPEATABLE READ`, a `SELECT COUNT(*)` after your own insert doesn't see another transaction's uncommitted insert, so inserting and then counting doesn't hold a cap. Lock the parent row first (`SELECT ... FROM workspaces WHERE id = ? FOR UPDATE`).

Append to a JSON array column in SQL, with `JSON_ARRAY_APPEND(COALESCE(col, JSON_ARRAY()), '$', CAST(? AS JSON))`, rather than reading it, changing it in JavaScript and writing it back.

`GET_LOCK()` is a session lock: release it in `finally`, and never rely on it behind a pooler that hands sessions around.

## 4. Queries (#32, #34)

The null-safe inequality is `NOT (status <=> 'archived')`. MySQL has no `FILTER`, so count with `COALESCE(SUM(cond), 0)`, and `JSON_ARRAYAGG(...)` doesn't guarantee its order. `max_execution_time` caps `SELECT`s.

For keyset pagination, the row-value form `(created_at, id) < (?, ?)` walks the whole ordered index (`type: index`). Write out the `OR`, so InnoDB does a range scan (`type: range`):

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

These read-only queries show the table engines and column character sets actually in use, which can differ from the database's defaults, and the session's mode:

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
