# `node:sqlite` stack pack

*Verified: 2026-12-12 (`node:sqlite` and `DatabaseSync`, Node 24 to 26)*

Timeout, integer precision, and transaction checks for Node's built-in SQLite module.

## Defaults and 64-bit integers (#7, #31)

Configure a busy timeout and `bigint` reads when opening `DatabaseSync`:

```ts
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync("app.db", {
  timeout: 5000,
  readBigInts: true,
});
```

- **Busy timeout:** Connections enable `foreign_keys = 1` by default, but `timeout` defaults to `0`, so a second writer fails immediately with `SQLITE_BUSY`. Pass `timeout` or set `PRAGMA busy_timeout` on every connection.
- **64-bit integers:** Unlike `better-sqlite3` (which rounds silently), `node:sqlite` throws `RangeError` on integers outside `±(2^53 - 1)`. Pass `readBigInts: true` on the database or call `stmt.setReadBigInts(true)` — including for `lastInsertRowid` from `run()`, which otherwise rounds or throws after the write has already landed.

## Transactions and raw SQL (#20, #23, #24)

Because `DatabaseSync` has no transaction helper, wrap writes in `BEGIN IMMEDIATE`, `COMMIT`, and `ROLLBACK`, and bind values with `?` or named parameters:

```ts
db.exec("begin immediate");
try {
  db.prepare("update accounts set balance = balance - ? where id = ?")
    .run(amount, id);
  db.exec("commit");
} catch (err) {
  db.exec("rollback");
  throw err;
}
```

- **No `await` inside transactions:** In a server sharing one connection, `await`ing between `BEGIN` and `COMMIT` lets another request's queries run inside the open transaction. Kysely on `node:sqlite` opens deferred transactions ([orm/kysely.md](../orm/kysely.md)).
- **Raw SQL:** Passing interpolated or concatenated SQL to `db.prepare()` opens SQL injection.
- **Find:** `prepare(` with template literals, and `await` between `exec("BEGIN` and `exec("COMMIT`.
