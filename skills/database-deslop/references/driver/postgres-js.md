# `postgres.js` stack pack

*Verified: 2026-12-14 (`postgres` 3.x and 4.2)*

Load this pack when the repository uses `postgres` (`postgres.js`).

## 1. Raw SQL and transactions (#20, #23)

A tagged template like `` sql`select * from tasks where id = ${id}` `` binds its values as parameters, whereas `sql.unsafe(...)` puts its input directly into the SQL. Trace what reaches `sql.unsafe(...)`.

Inside `await sql.begin(async (tx) => ...)`, run every query through `tx` rather than the outer `sql`, because calls on `sql` execute outside the transaction. When you call `sql.reserve()` to pin one connection for session state, release it in `finally`.

- **Find:** `sql.unsafe(` with an interpolated string, and the outer `sql` used inside a `sql.begin` callback.

## 2. Decoding (#7)

Like `pg`, `postgres.js` returns `int8` and `numeric` as strings unless custom `types` are registered. It parses a zoneless `timestamp` (OID 1114) in the process's time zone, while Drizzle on top of it parses the same column as UTC; the two can disagree.

Setting `fetch_types: false` skips the type lookup at connect, which some poolers require. With the lookup skipped, though, array parameters and results lose their element types. For example, a single array parameter in `where id = any(${ids})` can fail with `22P02`. Cast the parameter in SQL (`${ids}::bigint[]`) or keep `fetch_types` on.

## 3. Connections and poolers (#31)

Prepared statements are enabled by default in `postgres.js` (`prepare: true`). Behind PgBouncer in transaction mode without prepared-statement support, set `prepare: false`. Cloudflare Hyperdrive supports named prepared statements, so it needs no such setting ([runtime/runtimes.md](../runtime/runtimes.md)).

Passing server settings through `postgres(url, { connection: { TimeZone: "UTC", statement_timeout: 10000, idle_in_transaction_session_timeout: 30000 } })` sends them as startup parameters. PgBouncer refuses startup parameters it doesn't recognize unless `ignore_startup_parameters` lists them. In that setup, set them per transaction with `SET LOCAL` instead.

Configure `idle_timeout` and `max_lifetime` so connections are replaced after a failover.

- **Clear:** A missing `prepare: false` on Hyperdrive.
