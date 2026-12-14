# `node:sqlite` stack pack

*Verified: 2026-12-12 (`node:sqlite` and `DatabaseSync`, Node 24 to 26)*

Load this pack when the repository uses `node:sqlite`.

## 1. Defaults (#31)

Connections open with `foreign_keys = 1` by default, but the busy timeout is 0, so a second writer fails immediately with `SQLITE_BUSY`. Pass `timeout` to `new DatabaseSync()`, or set `PRAGMA busy_timeout` on every connection.

## 2. 64-bit integers (#7)

Unlike `better-sqlite3`, which rounds silently, `node:sqlite` throws a `RangeError` when reading an `INTEGER` outside `±(2^53 - 1)`. Avoid that by passing `readBigInts: true` to `new DatabaseSync(path, { readBigInts: true })` or setting `stmt.setReadBigInts(true)`. The `lastInsertRowid` from `run()` needs the same setting wherever rowids can pass `2^53`, because depending on the Node version it otherwise rounds or throws after the statement has already run.

## 3. Transactions (#23, #24)

Since `DatabaseSync` has no transaction helper, write transactions explicitly with `BEGIN IMMEDIATE`, `COMMIT`, and `ROLLBACK` in a `try`/`catch`. Never `await` between `BEGIN` and `COMMIT` in a server, because every request shares the single connection and a second request's statements will run inside the first request's open transaction. Kysely on `node:sqlite` starts its transactions deferred ([orm/kysely.md](../orm/kysely.md)).

## 4. Raw SQL (#20)

Passing a template string or concatenated SQL to `db.prepare(sql)` puts its input directly into the statement; bind values with `?` or named parameters instead.

- **Find:** `prepare(` with a template literal, and `await` between `exec("BEGIN` and `exec("COMMIT`.
