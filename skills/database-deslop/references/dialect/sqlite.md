# SQLite dialect pack

*Verified: 2026-12-14 (SQLite 3.37 and later; `better-sqlite3`, `node:sqlite`, libSQL)*

Load this pack when the repository runs on SQLite, D1 or libSQL. It holds the SQLite forms of rules whose core examples are Postgres.

## 1. Modeling (#2, #3, #4, #10, #11)

SQLite's type affinity lets `'abc'` into an `INTEGER` column. Declare hand-written tables `STRICT` to enforce column types, though `STRICT` allows only `INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, and `ANY`, so it refuses the `BOOLEAN`, `DATETIME`, `VARCHAR`, and `NUMERIC` types Prisma emits. Model a boolean as `INTEGER NOT NULL CHECK (active IN (0, 1))`.

Store instants as ISO-8601 UTC `TEXT`, or as epochs whose unit is in the column name (`*_s`, `*_ms`). Because `new Date(...)` expects milliseconds, seconds passed to `new Date(sec)` land in 1970.

Partial indexes work as they do on Postgres, such as `WHERE archived_at IS NULL`.

Without ICU, which `better-sqlite3`, `node:sqlite`, and D1 all lack, `lower()`, `upper()`, `LIKE`, and `COLLATE NOCASE` fold only A to Z. Comparing JavaScript's `toLowerCase()` against SQLite's `lower()` disagrees on `É`, `Ü`, and Cyrillic, so lookups miss and case-insensitive unique indexes admit near-duplicates. Normalize text in one place, either in JavaScript before the write or in SQL, but not both.

### JSON variants

In SQLite JSON expressions, a missing key reads as `NULL`, and a `CHECK` that evaluates to `NULL` passes, so a variant `CHECK` must be null-safe. Refusing arbitrary extra keys requires a trigger or validation where the data enters, though a `CHECK` constraint can require each variant's keys and reject the other variants' keys:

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

Don't guard an `AFTER UPDATE` trigger with `WHEN new.updated_at = old.updated_at`. A full-row save that sends a stale `updated_at` skips the trigger and moves `updated_at` backwards; with `PRAGMA recursive_triggers = ON`, quick updates within the same millisecond also fail with `triggers nested too deep`. Name the columns that should touch `updated_at` in `AFTER UPDATE OF ...`, so the trigger's own update cannot fire it again:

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

Changing a column's type, adding `STRICT`, or changing a constraint usually means rebuilding the table: create the new table, copy the rows, drop the old table, and rename the new one. Leaving `foreign_keys` on during the drop fires `ON DELETE CASCADE` on child rows, and `PRAGMA foreign_key_check` cannot see rows that are already gone. Because `PRAGMA foreign_keys = OFF` does nothing inside an open transaction, set it before `BEGIN`. Recreate every index, trigger, and view tied to the table, then run `PRAGMA foreign_key_check` before committing and roll back if it returns any rows.

When the migration runner opens the transaction itself, as Drizzle and batch runners do, set `PRAGMA foreign_keys = OFF` on the runner's connection before it starts rather than in the migration file, where the transaction is already open.

## 3. Transactions and connections (#23, #24, #27, #31)

Under `WAL`, a deferred `BEGIN` that reads first and writes later fails with `SQLITE_BUSY` at the write if another connection committed a write in between, and `busy_timeout` doesn't retry it. Start any transaction that writes with `BEGIN IMMEDIATE`, or use `db.transaction(fn).immediate()` in `better-sqlite3`.

Transactions in `better-sqlite3` and `node:sqlite` are synchronous. Passing an `async` callback lets writes after the first `await` run outside the transaction.

Avoid `INSERT OR REPLACE`, which deletes the conflicting row and then inserts a new one. That delete fires `ON DELETE CASCADE` on the old row's children and resets every column omitted from the statement. Because it resolves a conflict on any unique index by deleting the other row, a check-then-insert that retries on a unique violation never sees one, and a concurrent writer's row disappears. Use a plain `INSERT` or `INSERT ... ON CONFLICT DO UPDATE` instead.

SQLite stores `journal_mode = WAL` in the database file, whereas `foreign_keys` and `busy_timeout` are set per connection. Both `better-sqlite3` 13 and later and `node:sqlite` open connections with `foreign_keys = 1`.

D1 has no interactive transactions, so use `batch()`. Although libSQL over HTTP supports interactive transactions, each one holds a stream open on the server across round trips, so prefer a single `batch([...], "write")` when no JavaScript decision sits between the statements.

With a single writer, `UPDATE jobs SET status = 'processing', claimed_at = ? WHERE status = 'pending' AND id IN (...) RETURNING` claims jobs atomically. Fence every later write and stale-lease reset on the same predicate (`WHERE id = ? AND status = 'processing' AND claimed_at = ?`), and never key a lease on a column a foreign-key action can set to `NULL`, because the action can clear the column out from under the lease.

## 4. Queries (#32)

The null-safe inequality is `status IS NOT 'archived'`.

Aggregating a `LEFT JOIN` with `json_group_array(json_object(...))` returns `[{"id":null}]` for a parent with no children. Filter the aggregate with `FILTER (WHERE p.id IS NOT NULL)` or move it into a correlated subquery.

## 5. Diagnostics

These read-only statements inspect a query plan, check the stored `journal_mode`, and look for orphaned foreign keys:

```sql
explain query plan <select_query>;
pragma journal_mode;
pragma foreign_key_check;
```

On a fresh CLI connection, `PRAGMA foreign_keys` and `PRAGMA busy_timeout` read `0` whatever the application sets, so check those in the application's connection code instead.
