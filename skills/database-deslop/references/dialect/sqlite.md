# SQLite dialect pack

*Verified: 2026-12-14 (SQLite 3.37 and later; `better-sqlite3`, `node:sqlite`, and libSQL)*

SQLite, D1, and libSQL equivalents for the core schema, migration, concurrency, and query rules.

## Modeling (#2, #3, #4, #10, #11)

SQLite's permissive defaults need explicit table options, null-safe JSON checks, and column-scoped triggers.

### Tables, types, and case folding

Declare strict types, explicit instant units, and one normalization path:

- **`STRICT` tables and booleans:** Type affinity lets `'abc'` into an `INTEGER` column. Declare hand-written tables `STRICT` (`INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, and `ANY` only — incompatible with Prisma's `BOOLEAN`, `DATETIME`, `VARCHAR`, and `NUMERIC`). Model booleans as `INTEGER NOT NULL CHECK (active IN (0, 1))`.
- **Instants:** Store ISO-8601 UTC `TEXT`, or integer epochs with the unit in the column name (`*_s`, `*_ms`) so seconds aren't passed to `new Date()` and shifted to 1970.
- **Partial indexes:** Work as on Postgres (`WHERE archived_at IS NULL`).
- **Case folding:** Without ICU (absent in `better-sqlite3`, `node:sqlite`, and D1), `lower()`, `upper()`, `LIKE`, and `COLLATE NOCASE` fold only A–Z and disagree with JS `toLowerCase()` on accented or Cyrillic text. Normalize in one place only.

### JSON variants

Missing keys in SQLite JSON expressions evaluate to `NULL`, which lets a `CHECK` pass. Write null-safe checks that require each variant's keys and reject other variants' keys (forbidding arbitrary extra keys requires a trigger or app-layer validation):

```sql
-- SQLite: null-safe required fields and cross-variant exclusion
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

### Triggers for `updated_at`

Avoid guarding an `AFTER UPDATE` trigger with `WHEN new.updated_at = old.updated_at`: stale full-row saves move the timestamp backwards, and same-millisecond writes under recursive triggers fail with a nesting error. List the domain columns in `AFTER UPDATE OF ...` so the trigger can't refire itself:

```sql
-- Fires only for listed columns, never on its own UPDATE
create trigger users_set_updated_at
  after update of email, name on users
  for each row
begin
  update users
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = old.id;
end;
```

## Migrations (#13)

Altering column types, adding `STRICT`, or modifying constraints usually requires rebuilding the table:

1. Run `PRAGMA foreign_keys = OFF` **before** `BEGIN` — it does nothing inside an open transaction, and leaving it on fires `ON DELETE CASCADE` when dropping the old table (if the runner opens the transaction, like Drizzle, set it on the runner connection beforehand).
2. Create the new table, copy the rows, drop the old table, and rename the new one.
3. Recreate every index, trigger, and view tied to the table.
4. Run `PRAGMA foreign_key_check` before committing and roll back if it returns any rows.

## Transactions and connections (#23, #24, #27, #31)

Account for SQLite's single-writer locking and connection-scoped pragmas:

- **`BEGIN IMMEDIATE`:** Under `WAL`, a deferred `BEGIN` that reads before writing fails immediately with `SQLITE_BUSY` if another writer committed meanwhile (`busy_timeout` does not retry it). Start write transactions with `BEGIN IMMEDIATE` (or `.immediate()` in `better-sqlite3`).
- **Synchronous callbacks:** Transactions in `better-sqlite3` and `node:sqlite` are synchronous; an `async` callback leaves writes after the first `await` running outside the transaction.
- **Avoid `INSERT OR REPLACE`:** It deletes the conflicting row first (firing `ON DELETE CASCADE`, resetting omitted columns, and hiding unique violations from retry loops). Use plain `INSERT` or `INSERT ... ON CONFLICT DO UPDATE`.
- **File vs. connection pragmas:** SQLite stores `journal_mode = WAL` in the database file; `foreign_keys` and `busy_timeout` are per connection (`better-sqlite3` 13+ and `node:sqlite` enable `foreign_keys = 1` automatically).
- **Hosted SQLite:** D1 has no interactive transactions (use `batch()`); libSQL supports HTTP transactions but prefers `batch([...], "write")` when no JS logic sits between statements.
- **Job queues:** Claim atomically with `UPDATE jobs SET status = 'processing', claimed_at = ? WHERE status = 'pending' AND id IN (...) RETURNING`, fence completions and stale-lease resets on `(id, status, claimed_at)`, and never key a lease on a column an `ON DELETE SET NULL` foreign key can clear.

## Queries (#32)

Key SQLite query differences:

- Write null-safe inequality as `status IS NOT 'archived'`.
- Aggregating a `LEFT JOIN` with `json_group_array(json_object(...))` returns `[{"id":null}]` when a parent has no children; add `FILTER (WHERE p.id IS NOT NULL)` or move it into a correlated subquery.

## Diagnostics

Run these read-only commands to inspect a query plan, journal mode, and foreign-key integrity:

```sql
explain query plan <select_query>;
pragma journal_mode;
pragma foreign_key_check;
```

On a fresh CLI session, `PRAGMA foreign_keys` and `PRAGMA busy_timeout` report `0` regardless of what the app configures, so verify those in the app's connection setup.
