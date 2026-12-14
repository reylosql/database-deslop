# `@libsql/client` stack pack

*Verified: 2026-12-12 (`@libsql/client` 0.18, Turso and libSQL)*

Load this pack only when the repository uses `@libsql/client`.

## 1. Transactions and batches (#23, #24, #27)

`batch()` runs in `"deferred"` mode by default; pass `"write"` for a batch that writes, so it takes the write lock up front. Interactive transactions work over HTTP too, with `client.transaction("write")` on a `libsql://` or `https://` URL, but each one holds a stream open on the server across round trips and fails when it sits idle too long or a serverless function is interrupted. Prefer one `batch([...], "write")` when no JavaScript decision sits between the statements, and keep external calls out of transactions.

`INSERT OR REPLACE` deletes the conflicting row and inserts a new one, so a retry that waits for a unique violation never sees one, and the old row's cascading children are deleted ([dialect/sqlite.md](../dialect/sqlite.md)).

## 2. The local client is a pool (#31)

In 0.18, a client on a local file opens up to `concurrency` connections, 20 by default. `:memory:` and embedded replicas get one connection, and a call made while a transaction is open on it fails with `TRANSACTION_ACTIVE`. A `PRAGMA` sent with `execute()` reaches one pooled connection, so pass settings through the client's configuration, such as `timeout`, or apply them on every connection. Check that foreign keys are enforced on the database the application actually connects to by running `PRAGMA foreign_keys` there, since a local file and a remote server are configured separately.

## 3. 64-bit integers (#7)

With `intMode: "number"`, the default, reading an integer past `±(2^53 - 1)` throws a `RangeError`, locally and remotely. Set `intMode: "bigint"` or `"string"` wherever such values are stored.

- **Find:** `batch(` with no mode on writes, `execute("PRAGMA`, and `intMode` in the client options.
