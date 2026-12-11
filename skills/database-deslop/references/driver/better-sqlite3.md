# `better-sqlite3` stack pack

*Verified: 2026-12-09 (`better-sqlite3` 13.x)*

Load this pack only when the repository uses `better-sqlite3`.

## 1. Async transaction callback half-commits writes (`tx-escape`)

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

## 2. Silent 64-bit integer rounding

By default, `better-sqlite3` returns SQLite `INTEGER` values as JS `Number`, silently rounding values past `2^53 - 1` (`9007199254740993` → `9007199254740992`).

- **Fix:** Call `db.defaultSafeIntegers(true)` or `.safeIntegers(true)` on statements reading 64-bit IDs or large integer counters so they return JS `bigint`.

## 3. Built-in defaults (avoid false alarms)

- `better-sqlite3` 13.x already initializes `foreign_keys = 1` and `busy_timeout = 5000` by default. Do **not** flag missing `PRAGMA foreign_keys = ON` or `busy_timeout` unless code explicitly disables them or runs an older version without them.
- **Still check** `PRAGMA journal_mode = WAL;` for multi-reader web apps and `transaction.immediate(...)` for concurrent write contention (see [../dialect/sqlite.md](../dialect/sqlite.md#3-transactions-and-connections-23-24-27-31)).
