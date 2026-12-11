# `node:sqlite` stack pack

*Verified: 2026-12-09 (`node:sqlite` / `DatabaseSync`)*

Load this pack only when the repository uses `node:sqlite`.

## 1. Defaults, 64-bit integers, and synchronous transactions

- **Defaults:** Enables `foreign_keys = 1` by default.
- **64-bit integer throws:** Unlike `better-sqlite3` (which rounds silently), `node:sqlite` throws `RangeError` when reading an `INTEGER` outside `[-(2^53 - 1), 2^53 - 1]` unless `{ readBigInts: true }` is passed to `new DatabaseSync(path, { readBigInts: true })` or `stmt.setReadBigInts(true)`.
- **Transactions:** `DatabaseSync` is synchronous — use explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` in `try/catch` (never yield to `await` between `BEGIN` and `COMMIT` in a concurrent server, or concurrent requests share the same open transaction!).
