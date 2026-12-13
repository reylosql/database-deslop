# `@libsql/client` stack pack

*Verified: 2026-12-12 (`@libsql/client` 0.18 / Turso / libSQL)*

Load this pack only when the repository uses `@libsql/client`.

## 1. Transactions and batches

- **`batch()` defaults to `"deferred"`:** pass `"write"` for a batch that writes, so it takes the write lock up front.
- **Interactive transactions work over HTTP too** (`client.transaction("write")` on a `libsql://` or `https://` URL), but each holds a server-side stream across round trips and fails on idle timeout or a serverless interruption. Prefer one `batch([...], "write")` when no JS branching sits between statements, and keep external I/O out of transactions.
- **`INSERT OR REPLACE` defeats unique indexes:** on a conflict it deletes the other row and inserts, so a retry that waits for a unique violation never sees one, and cascading children are deleted ([../dialect/sqlite.md](../dialect/sqlite.md)).

## 2. The local client is a pool

- In 0.18 a local-file client opens up to `concurrency` connections (default 20); `:memory:` and embedded replicas get one, where a call during an open transaction fails with `TRANSACTION_ACTIVE`.
- **Per-connection settings:** a `PRAGMA` sent with `execute()` reaches one pooled connection. Pass settings through the client config (`timeout`) or apply them on every connection.

## 3. 64-bit integers and foreign keys

- **`intMode: "number"` (the default) throws `RangeError`** on reading an integer past `±(2^53 - 1)`, locally and remotely. Set `intMode: "bigint"` or `"string"` where such values are stored.
- **Foreign keys:** check that remote libSQL/Turso databases enforce foreign keys as expected.
