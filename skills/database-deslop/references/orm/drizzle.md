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
  - Classic counterexample on `pg`: `` `` sql<number>`count(*)` `` `` returns `"42"` (a string) at runtime, so `row.count + 1 === "421"`. Use `` `` sql<number>`count(*)::int` `` `` or `.mapWith(Number)`.
- **`sql.raw(input)`** injects raw SQL without parameterization. Flag any non-literal input to `sql.raw()`, or dynamic identifiers built without an explicit allowlist.

## 3. Transactions (`tx-escape`, `tx-external-io`)

- **Outer `db` inside `tx`:** Inside `db.transaction(async (tx) => ...)`, every query must call `tx`, not the imported `db`.
- **Unawaited promises / swallowed errors:** `items.forEach(async (item) => tx.insert(...))` escapes the transaction callback. Catching a database error inside `tx` without rethrowing or calling `tx.rollback()` commits partial work (or hits Postgres `25P02`).
- **`better-sqlite3` driver:** Drizzle wraps `better-sqlite3` synchronously — returning an `async` callback to `db.transaction(...)` throws at runtime and can leave post-`await` writes committed after rollback. Keep `better-sqlite3` transaction callbacks strictly synchronous (no `async`/`await`).
- **HTTP drivers (`neon-http`, Cloudflare D1):** Interactive `db.transaction()` is unsupported or disabled on stateless HTTP drivers; use `db.batch([...])` for atomic multi-statement writes.

## 4. Upsert return values and conflict targets (`upsert-mismatch`)

- **`onConflictDoNothing().returning()` returns `[]` on conflict:** Destructuring `const [row] = await db.insert(...).onConflictDoNothing().returning()` yields `undefined` when the row already existed. Either handle `undefined` (re-select) or use `onConflictDoUpdate` when you need the row back.
- **Partial unique indexes:** If the backing unique index has a `WHERE` predicate (e.g., `WHERE deleted_at IS NULL`), `onConflictDoNothing({ target: ..., targetWhere: ... })` must pass a matching `targetWhere`, or Postgres raises `42P10`.

## 5. Migrations and `drizzle-kit` hazards

- **`drizzle-kit push` in production:** Flag `drizzle-kit push` in production deploy pipelines; it diffs live schema directly and can drop columns/tables. Production should run versioned SQL migrations (`drizzle-kit generate` + `migrate`).
- **Interactive rename traps:** When renaming a column or table, `drizzle-kit generate` prompts whether it is a rename or create+drop; inspect the generated `.sql` file for unexpected `DROP COLUMN` + `ADD COLUMN` pairs that wipe existing data.
- **Custom SQL migrations:** Use `npx drizzle-kit generate --custom` for primitives Drizzle cannot express cleanly (`EXCLUDE`, triggers, Postgres RLS policies, `NOT VALID` constraints, data backfills).
- **No per-migration opt-out for `CONCURRENTLY`:** Drizzle's `migrate()` executes each migration file inside a transaction block. Postgres rejects `CREATE INDEX CONCURRENTLY` inside a transaction — run concurrent index builds in a separate non-transactional step outside `migrate()`.

## 6. Query shape (avoid false alarms)

- Do not flag 2–3 constant sequential queries or Drizzle relational `db.query.*.findMany({ with: ... })` without checking the emitted SQL and cardinality.
- Flag real N+1 loops (`for` / `Promise.all(rows.map(...))` executing queries per parent row), row-by-row `insert` loops where a single `.values(batch)` works, and unbounded list endpoints missing `.limit(...)`.
