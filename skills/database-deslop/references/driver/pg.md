# `pg` stack pack

*Verified: 2026-12-14 (`pg` 8.23)*

Load this pack when the repository uses `pg` or `@neondatabase/serverless`.

## 1. Decoding (#7)

These traps apply to raw `pg` results; a layer that passes its own parsers with each query decodes the types it maps on its own terms and leaves the rest to `pg`'s global parsers; the ORM's pack says which types those are.

`pg` returns `int8` (OID 20) and `numeric` (OID 1700) as strings, `count(*)` included. A hand-written annotation such as `res.rows as { count: number }[]` compiles, and `row.count + 1` is then `"421"`. `Number(row.count)` is fine for a bounded count; keep 64-bit ids as `BigInt(row.id)` or strings, and money as integer cents or decimal strings. `numeric[]` (OID 1231) is parsed with `parseFloat`, unlike a scalar `numeric`, so an array of amounts loses precision.

`DATE` (OID 1082) is parsed into local midnight: `DATE '2026-03-01'` becomes `new Date(2026, 2, 1)` in the process's time zone, and east of UTC, such as in `Asia/Tokyo`, `.toISOString()` gives `'2026-02-28T15:00:00.000Z'`. Return dates as `'YYYY-MM-DD'` strings with `pg.types.setTypeParser(1082, (v) => v)`, or select `col::text`.

A JavaScript `Date` keeps milliseconds, so a `timestamptz` (OID 1184) of `'2026-03-01T00:00:00.000499+00'` comes back as `'2026-03-01T00:00:00.000Z'`. Passed back as a descending keyset cursor, `(created_at, id) < ($1, $2)`, it skips rows that share the millisecond, even with the `id` tiebreaker. Return cursor timestamps as text (`created_at::text`) and pass that string back.

- **Find:** `res.rows as {`, `setTypeParser(`, and `new Date(` on a value that becomes a cursor.

## 2. Pools, transactions and TLS (#23, #31)

This section applies to code that builds a `pg.Pool`. Knex, and the ORMs built on it, pool connections themselves, and Sequelize attaches its own `'error'` listener; map these points to their pool and acquire-timeout settings.

`pool.query("BEGIN")`, then `pool.query("INSERT ...")`, then `pool.query("COMMIT")` checks out a different connection for each call, so nothing runs in the transaction, and the `BEGIN` leaves an idle transaction on the pool. Check out one client with `pool.connect()`, run the transaction on it, and release it in `finally`; after a failed `ROLLBACK` or a broken connection, `client.release(err)` makes the pool discard it. A helper that calls `pool.connect()` while its caller already holds a client needs two connections, and with a small `max` and no `connectionTimeoutMillis`, concurrent requests deadlock the pool; pass the caller's client down.

Attach `pool.on("error", ...)`, or an idle connection the server drops crashes Node with an unhandled `'error'` event.

Set `connectionTimeoutMillis`, whose default waits forever for a free client, along with `statement_timeout` and `idle_in_transaction_session_timeout`. `query_timeout` doesn't replace them: it's a timer in the client that rejects the promise without cancelling the query, which keeps running and holding its locks. Set both, with `query_timeout` a little longer. A JavaScript timer doesn't bound a database wait either. `Promise.race([timeout, client.query("select pg_advisory_xact_lock($1)")])` leaves the statement waiting and the connection pinned, and a `ROLLBACK` on that connection queues behind it; bound the wait in SQL with `SET LOCAL lock_timeout`.

Don't ship `ssl: { rejectUnauthorized: false }`, which turns off certificate validation.

- **Find:** `pool.query("BEGIN")`, `pool.connect()` with no `finally`, pools with no `on("error"`, and `rejectUnauthorized: false` outside local configuration.
- **Clear:** `rejectUnauthorized: false` behind an explicit operator setting for self-signed certificates that is off by default.
