# `node:sqlite` stack pack

*Verified: 2026-12-12 (`node:sqlite` and `DatabaseSync`, Node 24 to 26)*

Load this pack only when the repository uses `node:sqlite`.

## 1. Defaults (#31)

`foreign_keys = 1` is on by default, and the busy timeout is 0, so a second writer fails at once with `SQLITE_BUSY`. Pass `timeout` to `new DatabaseSync()`, or set `PRAGMA busy_timeout` on every connection.

## 2. 64-bit integers (#7)

Where `better-sqlite3` rounds silently, `node:sqlite` throws a `RangeError` when it reads an `INTEGER` outside `±(2^53 - 1)`, unless `readBigInts: true` is passed to `new DatabaseSync(path, { readBigInts: true })` or set with `stmt.setReadBigInts(true)`. `lastInsertRowid` from `run()` needs the same setting where rowids can pass `2^53`; depending on the Node version, it rounds or throws after the statement has already run.

## 3. Transactions (#23, #24)

`DatabaseSync` has no transaction helper, so a transaction is an explicit `BEGIN IMMEDIATE`, `COMMIT` and `ROLLBACK` in a `try` and `catch`. Never `await` between `BEGIN` and `COMMIT` in a server: every request shares the one connection, so a second request's statements run inside the first one's open transaction. Kysely on `node:sqlite` begins its transactions deferred ([orm/kysely.md](../orm/kysely.md)).

## 4. Raw SQL (#20)

`db.prepare(sql)` with a template string or concatenation puts its input into the SQL; bind values with `?` or named parameters instead.

- **Find:** `prepare(` with a template literal, and `await` between `exec("BEGIN` and `exec("COMMIT`.
