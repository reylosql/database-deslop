# `@libsql/client` stack pack

*Verified: 2026-12-12 (`@libsql/client` 0.18, Turso and libSQL)*

Load this pack when the repository uses `@libsql/client`.

## 1. Transactions and batches (#23, #24, #27)

By default, `batch()` runs in `"deferred"` mode. For a batch that writes, pass `"write"` so it takes the write lock up front. Interactive transactions work over HTTP too with `client.transaction("write")` on a `libsql://` or `https://` URL, but each one holds a stream open on the server across round trips. If it sits idle too long or a serverless function is interrupted, the transaction fails. Prefer a single `batch([...], "write")` when no JavaScript decision sits between the statements, and keep external calls out of transactions.

An `INSERT OR REPLACE` deletes the conflicting row and inserts a new one. Any retry waiting for a unique violation never sees one, and the old row's cascading children are deleted ([dialect/sqlite.md](../dialect/sqlite.md)).

## 2. The local client is a pool (#31)

In 0.18, a client on a local file opens a pool of up to `concurrency` connections (20 by default). Each `:memory:` database or embedded replica gets a single connection instead, so any call made while a transaction is open on it fails with `TRANSACTION_ACTIVE`.

Sending a `PRAGMA` with `execute()` reaches only one pooled connection. Set `timeout` and other connection options in the client's configuration, or apply them on every connection. Because a local file and a remote server are configured separately, check that foreign keys are enforced by running `PRAGMA foreign_keys` against the database the application actually connects to.

## 3. 64-bit integers (#7)

Under the default `intMode: "number"`, reading an integer outside `±(2^53 - 1)` throws a `RangeError` on both local and remote databases. Set `intMode: "bigint"` or `"string"` wherever such values are stored.

- **Find:** `batch(` with no mode on writes, `execute("PRAGMA`, and `intMode` in the client options.
