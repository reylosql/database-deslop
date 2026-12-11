# `postgres.js` stack pack

*Verified: 2026-12-09 (`postgres` 3.x)*

Load this pack only when the repository uses `postgres` (`postgres.js`).

## 1. Raw SQL and transactions (`raw-sql-injection`, `tx-escape`)

- **Tagged templates vs `sql.unsafe`:** Tagged templates `` `` sql`select * from tasks where id = ${id}` `` `` parameterize safely. Flag `sql.unsafe(...)` when fed interpolated strings or non-allowlisted identifiers.
- **Outer `sql` inside `sql.begin`:** Inside `await sql.begin(async (tx) => ...)`, every query must call `tx`, never the outer `sql` handle (`tx-escape`).

## 2. Prepared statements, poolers, and runtime types

- **Prepared statements & poolers:** `postgres.js` enables prepared statements (`prepare: true`) by default. On PgBouncer transaction pooling (without protocol prepared-statement support), set `prepare: false`. **Exception:** Cloudflare Hyperdrive supports named prepared statements — do not flag missing `prepare: false` on Hyperdrive (see [../runtime/runtimes.md](../runtime/runtimes.md)).
- **`int8` / `numeric` strings:** Like `pg`, `postgres.js` returns `int8` and `numeric` as strings by default unless custom `types` are registered.
