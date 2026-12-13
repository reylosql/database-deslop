# `node:sqlite` stack pack

*Verified: 2026-12-12 (`node:sqlite` / `DatabaseSync`, Node 24–26)*

Load this pack only when the repository uses `node:sqlite`.

## 1. Defaults, 64-bit integers, and synchronous transactions

- **Defaults:** `foreign_keys = 1` is on by default, and the busy timeout is 0: a second writer fails at once with `SQLITE_BUSY`. Pass `timeout` to `new DatabaseSync()` or set `PRAGMA busy_timeout` on every connection.
- **64-bit integers throw on read:** Unlike `better-sqlite3` (which rounds silently), `node:sqlite` throws `RangeError` when reading an `INTEGER` outside `[-(2^53 - 1), 2^53 - 1]` unless `{ readBigInts: true }` is passed to `new DatabaseSync(path, { readBigInts: true })` or `stmt.setReadBigInts(true)`. `lastInsertRowid` from `run()` needs the same treatment where rowids can pass `2^53`; depending on the Node version it rounds or throws after the statement has executed.
- **Transactions:** `DatabaseSync` is synchronous — use explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` in `try/catch` (never yield to `await` between `BEGIN` and `COMMIT` in a concurrent server, or concurrent requests share the same open transaction).
- **Kysely on `node:sqlite`:** see [../orm/kysely.md](../orm/kysely.md); its SQLite transactions begin deferred.
