# `pg` & `postgres.js` stack pack

*Verified: 2026-12-09 (`pg` 8.x, `postgres` 3.x)*

Load this pack only when the repository uses `pg`, `postgres`, or `@neondatabase/serverless`.

## 1. `pg` (`node-postgres`) runtime type traps

- **`int8` (`BIGINT`), `numeric`, and `count(*)` return strings:** `pg` returns OID 20 (`int8`) and OID 1700 (`numeric`) as JS strings (`"42"`). Hand-written type annotations like `res.rows as { count: number }[]` compile cleanly while `row.count + 1` evaluates to `"421"`.
  - **Do not confuse with >2^53 truncation:** `Number(row.count)` is fine for bounded counts; use `BigInt(row.id)` or keep strings for 64-bit IDs/snowflakes and integer cents or decimal strings for money.
- **`DATE` (OID 1082) parses into local midnight:** `pg` converts Postgres `DATE '2026-03-01'` into `new Date(2026, 2, 1)` in the Node process's local timezone. In any east-of-UTC timezone (e.g., `Asia/Tokyo`), `.toISOString()` shifts it back to `'2026-02-28T15:00:00.000Z'`.
  - **Fix:** Set `pg.types.setTypeParser(1082, (v) => v)` to return `'YYYY-MM-DD'` strings, or select `col::text`.
- **`timestamptz` (OID 1184) truncates microseconds in JS `Date`:** JS `Date` has millisecond precision. `'2026-03-01T00:00:00.000499+00'` decodes to `'2026-03-01T00:00:00.000Z'`. Feeding that `Date` back into a descending keyset cursor `(created_at, id) < ($1, $2)` can **skip rows** sharing the same millisecond even with an `id` tiebreaker.
  - **Fix:** Return cursor timestamps as text (`created_at::text` or `to_char`) or epoch microseconds as string/bigint, and pass the raw string back as the cursor parameter.

## 2. `pg` pool, transaction, and TLS hygiene

- **Leaked checked-out clients:** Every `const client = await pool.connect()` must call `client.release()` inside `finally`. On `ROLLBACK` failure or broken connection, pass `client.release(err)` so the pool discards the damaged socket.
- **Transaction on `pool.query`:** Calling `await pool.query("BEGIN"); await pool.query("INSERT ..."); await pool.query("COMMIT");` checks out a **different** connection per call — queries do not run in a transaction and leave stray idle transactions on the pool. Always check out one `client = await pool.connect()`.
- **Unhandled pool errors:** Attach `pool.on("error", ...)` so an idle backend disconnect does not crash the Node process with an unhandled `'error'` event.
- **Timeouts & TLS:** Set `connectionTimeoutMillis` and `statement_timeout` (or `query_timeout`). Flag `ssl: { rejectUnauthorized: false }` in non-local configs (`tls-disabled`).

## 3. `postgres` (`postgres.js`) specifics

- **Tagged templates vs `sql.unsafe`:** Tagged templates `` `` sql`select * from tasks where id = ${id}` `` `` parameterize safely. Flag `sql.unsafe(...)` when fed interpolated strings or non-allowlisted identifiers.
- **Outer `sql` inside `sql.begin`:** Inside `await sql.begin(async (tx) => ...)`, every query must call `tx`, never the outer `sql` handle (`tx-escape`).
- **Prepared statements & poolers:** `postgres.js` enables prepared statements (`prepare: true`) by default. On PgBouncer transaction pooling (without protocol prepared-statement support), set `prepare: false`. **Exception:** Cloudflare Hyperdrive supports named prepared statements — do not flag missing `prepare: false` on Hyperdrive (see [../runtime/runtimes.md](../runtime/runtimes.md)).
- **`int8` / `numeric` strings:** Like `pg`, `postgres.js` returns `int8` and `numeric` as strings by default unless custom `types` are registered.
