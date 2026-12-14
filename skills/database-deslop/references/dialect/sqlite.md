# SQLite dialect pack

*Verified: 2026-12-14 (SQLite 3.37 and later; `better-sqlite3`, `node:sqlite`, libSQL)*

Load this pack when the repository runs on SQLite, D1 or libSQL. It holds the SQLite forms of rules whose core examples are Postgres.

## 1. Modeling (#2, #3, #4, #10, #11)

SQLite's type affinity lets `'abc'` into an `INTEGER` column. Declare hand-written tables `STRICT`, which allows only `INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB` and `ANY`, and so refuses the `BOOLEAN`, `DATETIME`, `VARCHAR` and `NUMERIC` that Prisma emits. Model a boolean as `INTEGER NOT NULL CHECK (active IN (0, 1))`.

Store instants as ISO-8601 UTC `TEXT`, or as epochs whose unit is in the column's name (`*_s`, `*_ms`): seconds passed to `new Date(sec)`, which expects milliseconds, land in 1970. Partial indexes work as they do on Postgres (`WHERE archived_at IS NULL`).

Without ICU, which `better-sqlite3`, `node:sqlite` and D1 all lack, `lower()`, `upper()`, `LIKE` and `COLLATE NOCASE` fold only A to Z. A JavaScript `toLowerCase()` compared with a SQL `lower()` disagrees on `É`, `Ü` and Cyrillic, so a lookup misses, and a case-insensitive unique index admits near-duplicates. Normalize in one place: in JavaScript before the write, or in SQL, but not both.

### JSON variants

A missing key reads as `NULL`, and a `CHECK` that evaluates to `NULL` passes, so a variant `CHECK` has to be null-safe. A `CHECK` can require each variant's keys and refuse the other variants' keys; refusing arbitrary extra keys needs a trigger, or validation where the data comes in:

```sql
-- SQLite: null-safe required-fields + cross-variant exclusion check
create table notifications (
  id integer primary key,
  user_id integer not null references users (id),
  config text not null check (
    case
      when json_valid(config) and json_type(config) is 'object' then
        (
          json_extract(config, '$.channel') is 'email'
          and json_type(config, '$.address') is 'text'
          and json_type(config, '$.url') is null
          and json_type(config, '$.secret_id') is null
        )
        or (
          json_extract(config, '$.channel') is 'webhook'
          and json_type(config, '$.url') is 'text'
          and json_type(config, '$.secret_id') is 'text'
          and json_type(config, '$.address') is null
        )
      else 0
    end
  )
) strict;
```

### `updated_at` triggers

Don't guard an `AFTER UPDATE` trigger with `WHEN new.updated_at = old.updated_at`. A full-row save that sends a stale `updated_at` skips the trigger and moves `updated_at` backwards, and with `PRAGMA recursive_triggers = ON`, quick updates in the same millisecond fail with `triggers nested too deep`. Name the columns that should touch `updated_at` in the trigger (`AFTER UPDATE OF ...`), so the trigger's own update can't fire it again:

```sql
-- SQLite: fires only for the listed columns, so its own UPDATE can't fire it again
create trigger users_set_updated_at
  after update of email, name on users
  for each row
begin
  update users
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = old.id;
end;
```

## 2. Migrations (#13)

Changing a column's type, adding `STRICT` or changing a constraint usually means rebuilding the table: create a new one, copy the rows, drop the old one and rename the new one. `PRAGMA foreign_keys = OFF` does nothing inside an open transaction, so set it before `BEGIN`, recreate every index, trigger and view tied to the table, and run `PRAGMA foreign_key_check` before committing, rolling back if it returns any row. If `foreign_keys` stays on during the drop, `ON DELETE CASCADE` deletes the child rows, and `foreign_key_check` can't see what's gone.

When the migration runner opens the transaction itself, as Drizzle's and any batch runner's do, set `PRAGMA foreign_keys = OFF` on the runner's connection before it starts, never in the migration file.

## 3. Transactions and connections (#23, #24, #27, #31)

Under `WAL`, a deferred `BEGIN` that reads first and writes later fails with `SQLITE_BUSY` at the write when another connection has committed a write in between, and `busy_timeout` doesn't retry it. Start a transaction that writes with `BEGIN IMMEDIATE`, or `db.transaction(fn).immediate()` in `better-sqlite3`. Transactions in `better-sqlite3` and `node:sqlite` are synchronous, and an `async` callback lets the writes after its first `await` run outside the transaction.

`INSERT OR REPLACE` deletes and then inserts, which fires `ON DELETE CASCADE` on the old row's children and resets every column the statement leaves out. It resolves a conflict on any unique index by deleting the other row, so a check-then-insert that retries on a unique violation never sees one, and a concurrent writer's row disappears. Use a plain `INSERT`, or `INSERT ... ON CONFLICT DO UPDATE`.

`journal_mode = WAL` is stored in the database file, while `foreign_keys` and `busy_timeout` are set per connection; `better-sqlite3` 13 and later and `node:sqlite` open connections with `foreign_keys = 1`.

D1 has no interactive transactions, so use `batch()`. libSQL over HTTP has them, but each holds a stream open on the server across round trips, so prefer one `batch([...], "write")` when no JavaScript decision sits between the statements.

With a single writer, `UPDATE jobs SET status = 'processing', claimed_at = ? WHERE status = 'pending' AND id IN (...) RETURNING` claims jobs atomically. Fence every later write and the reset for stale leases on the same predicate (`WHERE id = ? AND status = 'processing' AND claimed_at = ?`), and never key a lease on a column a foreign-key action can set to `NULL`.

## 4. Queries (#32)

The null-safe inequality is `status IS NOT 'archived'`. `json_group_array(json_object(...))` over a `LEFT JOIN` gives `[{"id":null}]` for a parent with no children, unless the aggregate is filtered (`FILTER (WHERE p.id IS NOT NULL)`) or moved into a correlated subquery.

## 5. Diagnostics

Run `EXPLAIN QUERY PLAN`, check the stored `journal_mode`, and look for orphaned foreign keys. `PRAGMA foreign_keys` and `PRAGMA busy_timeout` read `0` on a fresh CLI connection, whatever the application sets, so check those in the application's connection code instead.

```sql
explain query plan <select_query>;
pragma journal_mode;
pragma foreign_key_check;
```
