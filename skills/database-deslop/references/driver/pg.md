# `pg` stack pack

*Verified: 2026-12-09 (`pg` 8.x)*

Load this pack only when the repository uses `pg` or `@neondatabase/serverless`.

## 1. Runtime type traps

These apply to raw `pg` results. A layer that passes its own parsers decodes the types it maps on its own terms and leaves the rest to `pg`'s global parsers. Reylo maps every type, per query, so a global `setTypeParser` reaches only raw `pool.query` calls. Prisma's adapter maps dates, times, `numeric`, money, JSON and `bytea`, per query, so a global `setTypeParser(20, Number)` still rounds its `BigInt` fields. Sequelize maps its own per connection ([../orm/sequelize.md](../orm/sequelize.md)). Check which types the layer maps before applying the traps below.

- **`int8` (`BIGINT`), `numeric`, and `count(*)` return strings:** `pg` returns OID 20 (`int8`) and OID 1700 (`numeric`) as JS strings (`"42"`). Hand-written type annotations like `res.rows as { count: number }[]` compile cleanly while `row.count + 1` evaluates to `"421"`.
  - **Do not confuse with >2^53 truncation:** `Number(row.count)` is fine for bounded counts; use `BigInt(row.id)` or keep strings for 64-bit IDs/snowflakes and integer cents or decimal strings for money.
- **`numeric[]` (OID 1231) parses with `parseFloat`**, unlike scalar `numeric`: arrays of money lose precision.
- **`DATE` (OID 1082) parses into local midnight:** `pg` converts Postgres `DATE '2026-03-01'` into `new Date(2026, 2, 1)` in the Node process's local timezone. In any east-of-UTC timezone (e.g., `Asia/Tokyo`), `.toISOString()` shifts it back to `'2026-02-28T15:00:00.000Z'`.
  - **Fix:** Set `pg.types.setTypeParser(1082, (v) => v)` to return `'YYYY-MM-DD'` strings, or select `col::text`.
- **`timestamptz` (OID 1184) truncates microseconds in JS `Date`:** JS `Date` has millisecond precision. `'2026-03-01T00:00:00.000499+00'` decodes to `'2026-03-01T00:00:00.000Z'`. Feeding that `Date` back into a descending keyset cursor `(created_at, id) < ($1, $2)` can **skip rows** sharing the same millisecond even with an `id` tiebreaker.
  - **Fix:** Return cursor timestamps as text (`created_at::text` or `to_char`) or epoch microseconds as string/bigint, and pass the raw string back as the cursor parameter.

## 2. Pool, transaction, and TLS hygiene

The items below apply to code that builds a `pg.Pool`. Knex (and MikroORM, Objection, Bookshelf on it) pools raw clients itself, and Sequelize uses `sequelize-pool` and attaches the client `error` listener; map these items to their `pool` and acquire-timeout settings.

- **Leaked checked-out clients:** Every `const client = await pool.connect()` must call `client.release()` inside `finally`. On `ROLLBACK` failure or broken connection, pass `client.release(err)` so the pool discards the damaged socket.
- **Transaction on `pool.query`:** Calling `await pool.query("BEGIN"); await pool.query("INSERT ..."); await pool.query("COMMIT");` checks out a **different** connection per call — queries do not run in a transaction and leave stray idle transactions on the pool. Always check out one `client = await pool.connect()`.
- **Unhandled pool errors:** Attach `pool.on("error", ...)` so an idle backend disconnect does not crash the Node process with an unhandled `'error'` event.
- **Timeouts & TLS:** Set `connectionTimeoutMillis` (the default waits forever for a free client), `statement_timeout`, and `idle_in_transaction_session_timeout`. `query_timeout` is not a substitute: it is a client-side timer that rejects the promise without cancelling the backend, so the statement keeps running and holding its locks. Set both, with `query_timeout` slightly longer. Flag `ssl: { rejectUnauthorized: false }` in non-local configs (`tls-disabled`), unless it sits behind an explicit, off-by-default operator flag for self-signed certificates.
- **JS timers don't bound database waits:** a `Promise.race([timeout, client.query("select pg_advisory_xact_lock($1)")])` leaves the statement waiting and the connection pinned, and a `ROLLBACK` on that connection queues behind it. Bound the wait in SQL with `SET LOCAL lock_timeout`.
- **Nested checkouts:** a helper that calls `pool.connect()` while its caller already holds a client needs two connections; with a small `max` and no `connectionTimeoutMillis`, concurrent requests deadlock the pool. Pass the caller's client down.
