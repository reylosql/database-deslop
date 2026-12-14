# Drizzle stack pack

*Verified: 2026-12-09 (Drizzle ORM 0.3x–0.4x / drizzle-kit; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `drizzle-orm` or `drizzle-kit`.

## 1. `.where(undefined)` silently drops the filter (`undefined-filter`)

Drizzle's `.where(undefined)` is a no-op that omits the `WHERE` clause completely. `and(undefined, undefined)` also returns `undefined`:

```ts
// BAD: when tenantId is undefined, deletes every row in the table
await db.delete(invoices).where(tenantId ? eq(invoices.tenantId, tenantId) : undefined);
```

- **Check:** Inspect every `.where(...)` passing an optional helper, conditional ternary returning `undefined`, or `and(...conditions)` where `conditions` can all be `undefined` (especially on `.update()` and `.delete()`).
- **Fix:** Validate required predicates before building the query; for dynamic filters, require at least one concrete tenant/scope predicate outside the optional array.

## 2. Type assertions that enforce nothing in SQL

- **`$type<T>()` and `` `` sql<T>`...` `` ``** are pure TypeScript casts. They emit zero SQL constraints and do not transform driver output at runtime.
  - Classic counterexample on `pg`: `` `` sql<number>`count(*)` `` `` returns `"42"` (a string) at runtime, so `row.count + 1 === "421"`. Use `` `` sql<number>`count(*)::int` `` `` or `.mapWith(Number)`. A result already wrapped in `Number(...)` at the read is fine.
  - A `$type<>()` on a JSON column that a `CHECK` already constrains, or whose shape no code branches on, is a lead at most.
- **`sql.raw(input)`** injects raw SQL without parameterization. Flag any non-literal input to `sql.raw()`, or dynamic identifiers built without an explicit allowlist.

## 3. Transactions (`tx-escape`, `tx-external-io`)

- **Outer `db` inside `tx`:** Inside `db.transaction(async (tx) => ...)`, every query must call `tx`, not the imported `db`.
- **Unawaited promises / swallowed errors:** `items.forEach(async (item) => tx.insert(...))` escapes the transaction callback. Catching a database error inside `tx` without rethrowing or calling `tx.rollback()` commits partial work (or hits Postgres `25P02`).
- **`better-sqlite3` driver:** Drizzle wraps `better-sqlite3` synchronously — returning an `async` callback to `db.transaction(...)` throws at runtime and can leave post-`await` writes committed after rollback. Keep `better-sqlite3` transaction callbacks strictly synchronous (no `async`/`await`).
- **HTTP drivers (`neon-http`, Cloudflare D1):** Interactive `db.transaction()` is unsupported or disabled on stateless HTTP drivers; use `db.batch([...])` for atomic multi-statement writes.

## 4. Upsert return values and conflict targets (`upsert-mismatch`)

- **`onConflictDoNothing().returning()` returns `[]` on conflict:** Destructuring `const [row] = await db.insert(...).onConflictDoNothing().returning()` yields `undefined` when the row already existed. Either handle `undefined` (re-select) or use `onConflictDoUpdate` when you need the row back.
- **Untargeted `onConflictDoNothing()`** matches any unique constraint, partial ones and the primary key included, and needs no `targetWhere`.
- **Partial unique indexes:** If the backing unique index has a `WHERE` predicate (e.g., `WHERE deleted_at IS NULL`), `onConflictDoNothing({ target: ..., targetWhere: ... })` must pass a matching `targetWhere`, or Postgres raises `42P10`.

## 5. Migrations and `drizzle-kit` hazards

- **Confirm the runner first.** Many repos keep `drizzle-kit` for `generate` and apply SQL with their own script; judge transaction scope from that script ([../migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-runs-migrations)).
- **`drizzle-kit push` in production:** Flag `drizzle-kit push` in production deploy pipelines; it diffs live schema directly and can drop columns/tables. Production should run versioned SQL migrations (`drizzle-kit generate` + `migrate`).
- **Interactive rename traps:** When renaming a column or table, `drizzle-kit generate` prompts whether it is a rename or create+drop; inspect the generated `.sql` file for unexpected `DROP COLUMN` + `ADD COLUMN` pairs that wipe existing data.
- **SQLite rebuilds:** drizzle-kit emits `PRAGMA foreign_keys=OFF; ... DROP TABLE x; ALTER TABLE __new_x RENAME TO x; PRAGMA foreign_keys=ON;`. Inside the migrator's transaction both pragmas do nothing, so `DROP TABLE` on a referenced parent cascades into its children. Flag any pending migration that rebuilds a referenced table; the fix is turning `foreign_keys` off on the runner's connection before `migrate()` and running `PRAGMA foreign_key_check` after.
- **Custom SQL migrations:** Use `npx drizzle-kit generate --custom` for primitives Drizzle cannot express cleanly (`EXCLUDE`, triggers, `NOT VALID` constraints, data backfills). Postgres RLS policies and views can be declared with `pgPolicy`, `.enableRLS()` and `pgView`.
- **One transaction for every pending migration:** Drizzle's `migrate()` wraps **all** pending migrations in a single transaction, not one per file (on Postgres, and with a deferred `BEGIN` on the synchronous SQLite migrator), so one failure rolls back the whole batch. Postgres rejects `CREATE INDEX CONCURRENTLY` inside it. Some repos end the transaction mid-file with `COMMIT;` plus `--> statement-breakpoint`; everything after that line runs outside any transaction and must be idempotent (and guard against leftover `INVALID` indexes). Otherwise run concurrent builds as a separate step. `migrate()` takes no lock, so two deploys that start together can both apply the same pending files.

## 6. Locking and conflict helpers

- **Row locks:** `.for("update")` / `.for("update", { skipLocked: true })` on a select inside `db.transaction` (on `tx`).
- **Guarded upserts:** `onConflictDoUpdate({ target, set, setWhere })` updates only when the predicate holds, which is how a stale claim is stolen without overwriting a fresh one. The partial-index predicate is `targetWhere` (older versions call it `where`).
- **Identifiers:** build dynamic identifiers with `sql.identifier(name)` from an allowlist, never `sql.raw(name)`.
- **SQLite write transactions:** pass `db.transaction(fn, { behavior: "immediate" })` when the callback reads before it writes. SQLite `integer({ mode: "timestamp" })` stores whole seconds, so ordering and keyset cursors on it need an `id` tiebreaker (or `mode: "timestamp_ms"`).
- **Timestamps:** Drizzle parses zoneless `timestamp` as UTC while `postgres.js` alone parses it in the process's local zone; raw `db.execute` reads and Drizzle reads of the same column can disagree.

## 7. Query shape (avoid false alarms)

- Do not flag 2–3 constant sequential queries or Drizzle relational `db.query.*.findMany({ with: ... })` without checking the emitted SQL and cardinality.
- Flag real N+1 loops (`for` / `Promise.all(rows.map(...))` executing queries per parent row), row-by-row `insert` loops where a single `.values(batch)` works, and unbounded list endpoints missing `.limit(...)`.
