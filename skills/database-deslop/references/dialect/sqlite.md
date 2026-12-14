# SQLite dialect pack

*Verified: 2026-12-09 (SQLite 3.37+ / 3.38+; `better-sqlite3`, `node:sqlite`, libSQL)*

Load this pack when the repository runs on SQLite, D1, or libSQL. It holds the SQLite forms of rules whose core examples are Postgres.

## 1. Modeling (#4, #10, #11)

- **`STRICT` tables (#11):** dynamic affinity lets `'abc'` into an `INTEGER` column. Hand-written tables should be `STRICT`, which allows only `INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, and `ANY` (it rejects the `BOOLEAN`, `DATETIME`, `VARCHAR`, and `NUMERIC` that Prisma emits). Model booleans as `INTEGER NOT NULL CHECK (active IN (0, 1))`.
- **Instants (#11):** ISO-8601 UTC `TEXT`, or epochs whose unit is in the name (`*_s`, `*_ms`): unitless seconds passed to `new Date(sec)` silently land in 1970.
- **Partial indexes** work as on Postgres (`WHERE archived_at IS NULL`).
- **Case folding is ASCII-only (#2, #3).** Without ICU (`better-sqlite3`, `node:sqlite`, and D1 ship none), `lower()`, `upper()`, `LIKE`, and `COLLATE NOCASE` fold only A–Z. A JS `toLowerCase()` compared with a SQL `lower()` diverges on `É`, `Ü`, and Cyrillic, so a lookup misses and a case-insensitive unique admits near-duplicates. Normalize on one side only.
- **JSON variant `CHECK` (#4)** must be null-safe, because a missing key reads as `NULL` and passes. A `CHECK` can require keys and reject cross-variant keys; rejecting arbitrary extra keys needs a trigger or boundary validation:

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

- **`updated_at` triggers (#10):**

On SQLite, do **not** guard `AFTER UPDATE` with `WHEN new.updated_at = old.updated_at` — a full-row save sending a stale `updated_at` skips the trigger and moves `updated_at` backwards, and under `PRAGMA recursive_triggers = ON` rapid same-millisecond updates hit `triggers nested too deep`. Scope the trigger explicitly to business columns (`AFTER UPDATE OF ...`) so updating `updated_at` itself cannot recurse:

```sql
-- SQLite: resists stale full-row writes and stays safe under PRAGMA recursive_triggers = ON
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

- **Table rebuilds and `PRAGMA foreign_keys`.** Altering column types, adding `STRICT`, or modifying constraints generally requires a 12-step table rebuild. Remember `PRAGMA foreign_keys = OFF` is a **no-op inside an active transaction** — set it *before* `BEGIN`, recreate every index, trigger, and view tied to the table, run `PRAGMA foreign_key_check;` before committing, and **abort/rollback if any row returns** (if `foreign_keys` stayed `ON` during a drop, `ON DELETE CASCADE` deletes child rows silently and `foreign_key_check` will not catch them).

When the migration runner opens the transaction itself (Drizzle, any batch runner), `PRAGMA foreign_keys = OFF` must be set on the runner's connection before it starts, never in the migration file: inside the transaction it is a no-op, and a rebuild's `DROP TABLE` on a referenced parent fires `ON DELETE CASCADE` on its children.

## 3. Transactions and connections (#23, #24, #27, #31)

- **`BEGIN IMMEDIATE` for writes:** under `WAL`, a deferred `BEGIN` that reads first and later writes fails with `SQLITE_BUSY` when another connection commits a write in between, regardless of `busy_timeout`. Start write transactions with `BEGIN IMMEDIATE` (`db.transaction(fn).immediate()` in `better-sqlite3`).
- **Synchronous transactions:** `better-sqlite3` and `node:sqlite` transactions are synchronous; an `async` callback commits post-`await` writes outside the transaction.
- **`INSERT OR REPLACE` deletes then inserts**, firing `ON DELETE CASCADE` on children and resetting omitted columns. It also resolves a conflict on **any** unique index by deleting the other row, so a check-then-insert retried on a unique violation never sees one, and a concurrent writer's row vanishes. Use a plain `INSERT`, or `INSERT ... ON CONFLICT DO UPDATE`.
- **Pragmas:** `journal_mode = WAL` persists on the file; `foreign_keys` and `busy_timeout` are per connection. `better-sqlite3` 13+ and `node:sqlite` enable `foreign_keys = 1` by default.
- **Over HTTP:** D1 has no interactive transactions; use `batch()`. libSQL over HTTP has them, but each holds a server-side stream across round trips, so prefer one `batch([...], "write")` when no JS branching sits between statements.
- **App-owned queues:** with one writer, `UPDATE jobs SET status = 'processing', claimed_at = ? WHERE status = 'pending' AND id IN (...) RETURNING` is an atomic claim. Fence every later write and the stale-lease reset on the same predicate (`WHERE id = ? AND status = 'processing' AND claimed_at = ?`), and never key a lease on a column an FK action can null.

## 4. Queries (#32)

- **Null-safe inequality:** `status IS NOT 'archived'` `[SQLite 3.37+]`.
- **JSON aggregation:** `json_group_array(json_object(...))` over a `LEFT JOIN` yields `[{"id":null}]` for zero children unless filtered (`FILTER (WHERE p.id IS NOT NULL)`) or moved into a correlated subquery.

## 5. Diagnostics (read-only)

On SQLite, run `EXPLAIN QUERY PLAN`, check persisted `journal_mode`, and scan for orphaned foreign keys (`PRAGMA foreign_keys` and `PRAGMA busy_timeout` are **per-connection** and read `0` on a fresh CLI connection — verify those in the application's connection code instead, noting `better-sqlite3` 13+ and `node:sqlite` already enable `foreign_keys = 1` by default):

```sql
explain query plan <select_query>;
pragma journal_mode;
pragma foreign_key_check;
```
