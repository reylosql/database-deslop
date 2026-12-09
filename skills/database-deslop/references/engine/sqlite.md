# SQLite (3.37+ / 3.54)

Verified: 2026-12-09 (live-tested on SQLite 3.54.1).

## Transactions & locking under WAL

- **Deferred `BEGIN` under write contention *(verified SQLite 3.54.1)*:** An uncontended deferred `BEGIN` that reads then writes succeeds, **but** if another writer holds the lock or committed since the read began, upgrading a deferred transaction to a write fails immediately with `SQLITE_BUSY` regardless of `busy_timeout`. Start write transactions with `BEGIN IMMEDIATE` (e.g., `db.transaction(fn).immediate()` in `better-sqlite3`).
- **Per-connection vs. persistent pragmas:** `PRAGMA journal_mode = WAL` persists on the database file; `PRAGMA foreign_keys` and `PRAGMA busy_timeout` are per-connection. Note that **`better-sqlite3` 13+ and Node's `node:sqlite` already enable `foreign_keys = 1` by default** — check the actual driver/connection rather than flagging missing bootstrap pragmas blindly (see [../driver/sqlite-drivers.md](../driver/sqlite-drivers.md)).

## Schema & migration traps

- **`INSERT OR REPLACE` cascades child rows and resets columns *(verified SQLite 3.54.1)*:** `INSERT OR REPLACE` deletes the existing row before inserting, silently firing `ON DELETE CASCADE` on child tables and resetting omitted columns to defaults. Use `INSERT ... ON CONFLICT (...) DO UPDATE SET ...`.
- **12-step table rebuilds:** Altering column types, adding `STRICT`, or changing constraints generally requires recreating the table (SQLite 3.53+ supports `ALTER COLUMN ... SET/DROP NOT NULL`). Set `PRAGMA foreign_keys = OFF` **before** `BEGIN` (it is a no-op inside an active transaction!), recreate all indexes, triggers, and views, run `PRAGMA foreign_key_check;` before `COMMIT`, and abort if any row returns.
- **Safe `updated_at` trigger without recursion or stale-write rollbacks *(verified SQLite 3.54.1)*:** Do **not** guard an `AFTER UPDATE` trigger with `WHEN new.updated_at = old.updated_at` — a full-row save sending a stale `updated_at` skips the trigger and moves `updated_at` backwards, and under `PRAGMA recursive_triggers = ON` rapid same-millisecond updates hit `triggers nested too deep`. Trigger explicitly on business columns (`AFTER UPDATE OF ...`) so updating `updated_at` itself cannot re-fire the trigger:
  ```sql
  create trigger users_set_updated_at
    after update of email, name on users
    for each row
  begin
    update users
    set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where id = old.id;
  end;
  ```
- **`STRICT` tables (`[design]`):** In hand-written SQLite schemas, `STRICT` prevents `'abc'` from entering an `INTEGER` column, allowing only `INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, `ANY` (use `INTEGER NOT NULL CHECK (active IN (0, 1))` for booleans). Do not flag non-`STRICT` tables in Prisma schemas, since Prisma emits `DATETIME`/`BOOLEAN`/`DECIMAL` types that `STRICT` rejects.
- **Null-safe JSON `CHECK`s:** Missing keys from `json_extract()` evaluate to `NULL`, which passes `CHECK` silently unless checked with `IS` or wrapped in `CASE ... ELSE 0 END`. Always pair a JSON `CHECK` with negative tests (`{}`, missing fields, cross-variant keys).
- **Duplicate-safe list membership & null-safe inequality:** Unpack a single JSON array parameter with `WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?1))` (never bare `JOIN json_each(...)`, which duplicates rows on `[7, 7]`). Use `a IS NOT b` for null-safe inequality and `FILTER (WHERE child.id IS NOT NULL)` around `json_group_array(json_object(...))` over a `LEFT JOIN`.
- **Foreign-key indexes & health checks:** SQLite does not auto-index FK columns; index FKs used in joins or parent deletes. When invited to inspect a live file, check `PRAGMA journal_mode;` and `PRAGMA foreign_key_check;` (remembering `foreign_keys` and `busy_timeout` must be checked in application connection setup, not a separate CLI session).
