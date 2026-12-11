# `postgres.js` stack pack

*Verified: 2026-12-09 (`postgres` 3.x)*

Load this pack only when the repository uses `postgres` (`postgres.js`).

## 1. Raw SQL and transactions (`raw-sql-injection`, `tx-escape`)

- **Tagged templates vs `sql.unsafe`:** Tagged templates `` `` sql`select * from tasks where id = ${id}` `` `` parameterize safely. Flag `sql.unsafe(...)` when fed interpolated strings or non-allowlisted identifiers.
- **Outer `sql` inside `sql.begin`:** Inside `await sql.begin(async (tx) => ...)`, every query must call `tx`, never the outer `sql` handle (`tx-escape`).

## 2. Prepared statements, poolers, and runtime types

- **Prepared statements & poolers:** `postgres.js` enables prepared statements (`prepare: true`) by default. On PgBouncer transaction pooling (without protocol prepared-statement support), set `prepare: false`. **Exception:** Cloudflare Hyperdrive supports named prepared statements — do not flag missing `prepare: false` on Hyperdrive (see [../runtime/runtimes.md](../runtime/runtimes.md)).
- **`int8` / `numeric` strings:** Like `pg`, `postgres.js` returns `int8` and `numeric` as strings by default unless custom `types` are registered.

## 3. Connection options

- **`fetch_types: false`** skips the startup type lookup (needed behind some poolers), but then array parameters and array results lose their element types: a single array parameter (`where id = any(${ids})`) can fail with `22P02`. Cast in SQL (`${ids}::bigint[]`) or keep `fetch_types` on.
- **Server settings go in `connection`:** `postgres(url, { connection: { TimeZone: "UTC", statement_timeout: 10000, idle_in_transaction_session_timeout: 30000 } })` sends them as startup parameters. PgBouncer rejects unknown startup parameters unless `ignore_startup_parameters` lists them; use per-transaction `SET LOCAL` there.
- **Lifetimes:** set `idle_timeout` and `max_lifetime` so connections recycle across failovers.
- **Reserved connections:** `sql.reserve()` pins one connection for session state; release it in `finally`.
- **Timestamps:** zoneless `timestamp` (OID 1114) is parsed in the process's local zone; Drizzle on top parses it as UTC, so the two can disagree on one column.
