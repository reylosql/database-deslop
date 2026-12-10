# SQLite drivers stack pack

*Verified: 2026-12-09 (`better-sqlite3` 13.x, `node:sqlite`, `@libsql/client`)*

Load this pack only when the repository uses `better-sqlite3`, `node:sqlite`, or `@libsql/client`.

## 1. `better-sqlite3`

### Async transaction callback half-commits writes (`tx-escape`)

`better-sqlite3` is strictly synchronous. Passing an `async` function to `db.transaction(async () => ...)` fails in a dangerous way:

```ts
// BAD: throws "Transaction function cannot return a promise", rolls back row 1,
// AND STILL EXECUTES + AUTO-COMMITS row 2 after the await!
const writeBoth = db.transaction(async () => {
  insertOne.run(1);
  await Promise.resolve();
  insertTwo.run(2);
});
```

- **Check:** Flag every `async` callback passed to `db.transaction(...)` (directly or through Drizzle's `better-sqlite3` adapter).
- **Fix:** Make transaction callbacks strictly synchronous; perform any async work before or after the transaction.

### Silent 64-bit integer rounding

By default, `better-sqlite3` returns SQLite `INTEGER` values as JS `Number`, silently rounding values past `2^53 - 1` (`9007199254740993` → `9007199254740992`).

- **Fix:** Call `db.defaultSafeIntegers(true)` or `.safeIntegers(true)` on statements reading 64-bit IDs or large integer counters so they return JS `bigint`.

### Built-in defaults (avoid false alarms)

- `better-sqlite3` 13.x already initializes `foreign_keys = 1` and `busy_timeout = 5000` by default. Do **not** flag missing `PRAGMA foreign_keys = ON` or `busy_timeout` unless code explicitly disables them or runs an older version without them.
- **Still check** `PRAGMA journal_mode = WAL;` for multi-reader web apps and `transaction.immediate(...)` for concurrent write contention (see [../orm-and-round-trips.md](../orm-and-round-trips.md#in-stack-concurrency-toolkit)).

## 2. `node:sqlite` (`DatabaseSync`)

- **Defaults:** Enables `foreign_keys = 1` by default.
- **64-bit integer throws:** Unlike `better-sqlite3` (which rounds silently), `node:sqlite` throws `RangeError` when reading an `INTEGER` outside `[-(2^53 - 1), 2^53 - 1]` unless `{ readBigInts: true }` is passed to `new DatabaseSync(path, { readBigInts: true })` or `stmt.setReadBigInts(true)`.
- **Transactions:** `DatabaseSync` is synchronous — use explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` in `try/catch` (never yield to `await` between `BEGIN` and `COMMIT` in a concurrent server, or concurrent requests share the same open transaction!).

## 3. `@libsql/client` (Turso / libSQL)

- **Prefer `batch()` over long interactive transactions:** Interactive `client.transaction("write")` holds a stateful remote stream that fails on idle timeout or serverless interruption. Keep external I/O out of transactions, and prefer `client.batch([...], "write")` when writes do not depend on intermediate JS branching.
- **64-bit integers:** Configure `intMode: "bigint"` (or `"string"`) when storing 64-bit IDs to prevent silent `Number` rounding.
- **Foreign keys:** Check that remote libSQL/Turso databases enforce foreign keys as expected and never use `INSERT OR REPLACE` on parent rows with cascading children.
