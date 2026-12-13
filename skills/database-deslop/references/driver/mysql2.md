# `mysql2` stack pack

*Verified: 2026-12-12 (`mysql2` 3.26 / `mysql2/promise`)*

Load this pack only when the repository uses `mysql2`.

## 1. Silent `BIGINT` truncation by default

Unlike `pg`, `mysql2` converts `BIGINT` columns into JS `Number` by default. Any 64-bit ID, snowflake, or counter above `Number.MAX_SAFE_INTEGER` (`9007199254740991`) silently rounds on read (`9007199254740993` becomes `9007199254740992`), causing cross-record lookups and corrupted updates.

- **Check:** Inspect `createPool(...)` / `createConnection(...)` options when the schema has `BIGINT` primary keys, external IDs, or large counters.
- **Fix:** Configure `supportBigNumbers: true, bigNumberStrings: true` (and do **not** enable `decimalNumbers: true` for money columns — keep `DECIMAL` as strings or store integer minor units).
- **Aggregates are `DECIMAL`:** without `decimalNumbers`, `SUM()` and `AVG()` of integer columns come back as strings, so `total + 1` concatenates. Cast in SQL (`CAST(SUM(x) AS SIGNED)`) or parse explicitly.

## 2. `multipleStatements: true`

- **Flag:** `multipleStatements: true` in any runtime app pool or connection config. It turns a single injection bug into arbitrary stacked DDL/DML (`; DROP TABLE ...`). Reserve it strictly for offline migration scripts, if at all.

## 3. Transactions on `pool` vs checked-out connection (`tx-escape`)

- Running `await pool.query("START TRANSACTION")` followed by `await pool.query("INSERT ...")` sends each statement to a different pooled connection — writes are not atomic.
- **Required pattern:**

```ts
const conn = await pool.getConnection();
try {
  await conn.beginTransaction();
  await conn.execute("UPDATE ...", [...]);
  await conn.execute("INSERT ...", [...]);
  await conn.commit();
} catch (err) {
  await conn.rollback();
  throw err;
} finally {
  conn.release();
}
```

## 4. `execute()` vs `query()`, timezones, and TLS

- **Parameterization:** Both `execute(sql, params)` (binary prepared statements) and `query(sql, params)` (text protocol) safely bind `?` values. Flag string concatenation or un-allowlisted `??` identifiers (`raw-sql-injection`).
- **Prepared statement cache:** Knex and most ORMs call `query()`, so this applies only to direct `execute()` calls. `execute()` caches prepared statements per connection; bound dynamic `IN (?, ?, ...)` shapes or use `maxPreparedStatements` / `query()` for variable-length `IN` lists (or `JSON_TABLE` as in [../orm-and-round-trips.md](../orm-and-round-trips.md#set-based-list-membership--bulk-inserts)).
- **Timezone alignment:** Without `timezone: "Z"`, `mysql2` interprets `DATETIME` strings using the Node process's local timezone, shifting dates across hosts. Set `timezone: "Z"` and store UTC consistently.
- **TLS:** Flag `ssl: { rejectUnauthorized: false }` for remote MySQL connections (`tls-disabled`).
