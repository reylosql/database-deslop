# `mysql2` stack pack

*Verified: 2026-12-14 (`mysql2` 3.26 and `mysql2/promise`)*

Load this pack only when the repository uses `mysql2`.

## 1. Decoding (#7, #11)

Unlike `pg`, `mysql2` returns `BIGINT` as a JavaScript `number` by default, so a 64-bit id, snowflake or counter past `Number.MAX_SAFE_INTEGER` rounds when it's read: `9007199254740993` becomes `9007199254740992`, and a lookup or update by that id reaches another row. Set `supportBigNumbers: true` and `bigNumberStrings: true` when the schema has `BIGINT` keys, external ids or large counters. Don't set `decimalNumbers: true` for money; keep `DECIMAL` as strings, or store integer minor units.

`SUM()` and `AVG()` return `DECIMAL`, even over integer columns, so without `decimalNumbers` they come back as strings and `total + 1` concatenates. Cast in SQL (`CAST(SUM(x) AS SIGNED)`), or parse explicitly.

Without `timezone: "Z"`, `mysql2` reads and writes `DATETIME` values in the process's time zone, so two hosts in different zones shift the same row's dates. Set `timezone: "Z"` and store UTC.

- **Find:** `createPool(` and `createConnection(` options in a schema with `BIGINT` columns, and `decimalNumbers: true`.

## 2. Transactions (#23)

`pool.query("START TRANSACTION")` followed by `pool.query("INSERT ...")` sends each statement to a different pooled connection, so the writes aren't atomic. Check out one connection and run the whole transaction on it:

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

## 3. Raw SQL and connection options (#20, #31, #36)

`execute(sql, params)`, over binary prepared statements, and `query(sql, params)`, over the text protocol, both bind `?` values safely. String concatenation, and a `??` identifier that doesn't come from a fixed list, aren't safe. `multipleStatements: true` turns one injection bug into any stack of statements an attacker likes (`; DROP TABLE ...`), so it has no place in an application's pool.

`execute()` caches a prepared statement per connection for each distinct SQL text, so a dynamic `IN (?, ?, ...)` of varying length fills the cache. Bound the list's length, set `maxPreparedStatements`, or pass the list as one JSON parameter to `JSON_TABLE` ([orm-and-round-trips.md](../orm-and-round-trips.md#membership-in-a-list-and-bulk-inserts)). Knex and most ORMs call `query()`, so this matters only for direct `execute()` calls.

`ssl: { rejectUnauthorized: false }` turns off certificate validation for a remote server.

- **Find:** `multipleStatements: true`, `pool.query("START TRANSACTION")`, and `execute(` with an `IN` list built from an array.
