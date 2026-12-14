# `pg` stack pack

*Verified: 2026-12-14 (`pg` 8.23)*

Load this pack when the repository uses `pg` or `@neondatabase/serverless`.

## 1. Decoding (#7)

These defaults apply to raw `pg` results. A layer that passes its own parsers with each query decodes the types it maps itself and leaves the rest to `pg`'s global parsers. Check the ORM's pack for which types those are.

Both `int8` (OID 20) and `numeric` (OID 1700) come back as strings, `count(*)` included. A hand-written type assertion like `res.rows as { count: number }[]` compiles, but `row.count + 1` then evaluates to `"421"`. Calling `Number(row.count)` is fine for a bounded count, while 64-bit ids should stay `BigInt(row.id)` or strings, and money should stay integer cents or decimal strings. Unlike a scalar `numeric`, `numeric[]` (OID 1231) is parsed with `parseFloat` and loses precision on an array of amounts.

Postgres `DATE` values (OID 1082) are parsed into local midnight in the process's time zone. For example, `DATE '2026-03-01'` becomes `new Date(2026, 2, 1)`; in a time zone east of UTC like `Asia/Tokyo`, `.toISOString()` gives `'2026-02-28T15:00:00.000Z'`. Return dates as `'YYYY-MM-DD'` strings with `pg.types.setTypeParser(1082, (v) => v)`, or select `col::text`.

A JavaScript `Date` keeps only milliseconds, so a `timestamptz` (OID 1184) of `'2026-03-01T00:00:00.000499+00'` comes back as `'2026-03-01T00:00:00.000Z'`. If you pass that value back as a descending keyset cursor, `(created_at, id) < ($1, $2)`, it skips rows that share the millisecond, even with the `id` tiebreaker. Return cursor timestamps as text (`created_at::text`) and pass that string back.

- **Find:** `res.rows as {`, `setTypeParser(`, and `new Date(` on a value that becomes a cursor.

## 2. Pools, transactions and TLS (#23, #31)

This section applies to code that builds a `pg.Pool`. Knex and the ORMs built on it manage their own pools, and Sequelize attaches its own `'error'` listener. For those, map these points to their pool and acquire-timeout settings.

Calling `pool.query("BEGIN")`, `pool.query("INSERT ...")`, and `pool.query("COMMIT")` checks out a different connection for each statement. Nothing runs inside the transaction, and the `BEGIN` leaves an idle transaction on the pool. Check out one client with `pool.connect()`, run the transaction on it, and release it in `finally`. After a failed `ROLLBACK` or a broken connection, call `client.release(err)` so the pool discards that client.

A helper that calls `pool.connect()` while its caller already holds a client requires two connections at once. With a small `max` and no `connectionTimeoutMillis`, concurrent requests deadlock the pool. Pass the caller's client down.

Attach `pool.on("error", ...)`, or an idle connection dropped by the server crashes Node with an unhandled `'error'` event.

Set `connectionTimeoutMillis` (its default waits forever for a free client), along with `statement_timeout` and `idle_in_transaction_session_timeout`. Don't rely on `query_timeout` to replace them, because it's only a client-side timer that rejects the promise without cancelling the query. A CRM set `query_timeout` on its pool without `statement_timeout`, so a timed-out query kept running on the server and holding its locks after the client gave up. Set both, with `query_timeout` a little longer than `statement_timeout`.

Wrapping a query in `Promise.race([timeout, client.query("select pg_advisory_xact_lock($1)")])` doesn't bound the database wait. The statement keeps waiting with the connection pinned, and any `ROLLBACK` sent on that connection queues behind it. Bound the wait in SQL with `SET LOCAL lock_timeout`.

Don't ship `ssl: { rejectUnauthorized: false }`, because it turns off certificate validation.

- **Find:** `pool.query("BEGIN")`, `pool.connect()` with no `finally`, pools with no `on("error"`, and `rejectUnauthorized: false` outside local configuration.
- **Clear:** `rejectUnauthorized: false` behind an explicit operator setting for self-signed certificates that is off by default.
