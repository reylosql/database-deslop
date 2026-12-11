# `@libsql/client` stack pack

*Verified: 2026-12-09 (`@libsql/client` / Turso / libSQL)*

Load this pack only when the repository uses `@libsql/client`.

## 1. Batching, 64-bit integers, and foreign keys

- **Prefer `batch()` over long interactive transactions:** Interactive `client.transaction("write")` holds a stateful remote stream that fails on idle timeout or serverless interruption. Keep external I/O out of transactions, and prefer `client.batch([...], "write")` when writes do not depend on intermediate JS branching.
- **64-bit integers:** Configure `intMode: "bigint"` (or `"string"`) when storing 64-bit IDs to prevent silent `Number` rounding.
- **Foreign keys:** Check that remote libSQL/Turso databases enforce foreign keys as expected and never use `INSERT OR REPLACE` on parent rows with cascading children.
