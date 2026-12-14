# `better-sqlite3` stack pack

*Verified: 2026-12-14 (`better-sqlite3` 13)*

Load this pack when the repository uses `better-sqlite3`.

## 1. An `async` transaction callback (#23)

Because `better-sqlite3` is synchronous, `db.transaction(fn)` expects `fn` to be synchronous too. An `async` callback throws, yet the writes after its first `await` still execute:

```ts
// Throws "Transaction function cannot return a promise" and rolls back row 1,
// then row 2 is inserted after the await, outside any transaction
const writeBoth = db.transaction(async () => {
  insertOne.run(1);
  await Promise.resolve();
  insertTwo.run(2);
});
```

Keep transaction callbacks synchronous, and do any async work before or after the transaction.

- **Find:** `async` callbacks passed to `db.transaction(`, directly or through Drizzle's `better-sqlite3` adapter.

## 2. 64-bit integers (#7)

By default, `better-sqlite3` returns SQLite `INTEGER` values as a JavaScript `number`, which rounds past `2^53 - 1`. For example, `9007199254740993` becomes `9007199254740992`. Call `db.defaultSafeIntegers(true)`, or `.safeIntegers(true)` on statements that read 64-bit ids or large counters, to get `bigint` values back.

## 3. Defaults (#24, #31)

Connections opened with `better-sqlite3` 13 already set `foreign_keys = 1` and `busy_timeout = 5000`. A web app with several readers still needs `PRAGMA journal_mode = WAL`, though, and a transaction that reads before writing still needs `.immediate(...)` ([dialect/sqlite.md](../dialect/sqlite.md#3-transactions-and-connections-23-24-27-31)).

- **Clear:** No `PRAGMA foreign_keys = ON` or `busy_timeout`, unless code turns them off or the version is older than 13.
