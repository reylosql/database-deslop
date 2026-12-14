# Drizzle stack pack

*Verified: 2026-12-14 (drizzle-orm 0.45 and drizzle-kit; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `drizzle-orm` or `drizzle-kit`.

## 1. Filters that drop on `undefined` (#19)

Drizzle omits the `WHERE` clause altogether on `.where(undefined)`, and `and(undefined, undefined)` returns `undefined`. When a scoping value is missing, a write hits every row in the table:

```ts
// When tenantId is undefined, this deletes every row in the table
await db.delete(invoices).where(tenantId ? eq(invoices.tenantId, tenantId) : undefined);
```

Validate the values that scope a query before building it. For dynamic filters, keep at least one required tenant or owner predicate outside the optional array.

- **Find:** `.where(` with a ternary or helper that can return `undefined`, and `and(...conditions)` where all conditions are optional, especially on `.update()` and `.delete()`.

## 2. Types that enforce nothing (#1, #7, #20)

Both `$type<T>()` and `` sql<T>`...` `` are TypeScript casts that add no database constraint and don't convert what the driver returns. On `pg`, for example, `` sql<number>`count(*)` `` returns the string `"42"`, so `row.count + 1` evaluates to `"421"`. Cast in SQL with `` sql<number>`count(*)::int` `` or chain `.mapWith(Number)`. A `$type<>()` on a JSON column that already has a `CHECK`, or whose shape no code branches on, is a lead at most.

Unlike tagged templates, `sql.raw(input)` puts its argument into the SQL verbatim. For a dynamic identifier, pick the name from a fixed list and pass it to `sql.identifier(name)`.

- **Find:** `$type<`, `` sql<number> `` over `count(` or `sum(`, and `sql.raw(` called with anything other than a literal.
- **Clear:** A result wrapped in `Number(...)` where it is read.

## 3. Transactions and locks (#23, #24, #27)

Inside `db.transaction(async (tx) => ...)`, run all queries through `tx` instead of the imported `db`. If you catch a database error inside the callback without rethrowing it or calling `tx.rollback()`, Drizzle commits the work done so far.

On `better-sqlite3`, Drizzle's transactions are synchronous. An `async` callback throws, rolls back statements before the first `await`, and leaves everything after it running outside any transaction, with each statement committing immediately. Keep those callbacks free of `await`.

The HTTP drivers, `neon-http` and Cloudflare D1, don't support interactive transactions. Group writes that belong together with `db.batch([...])`.

Call `.for("update")` on `tx` to lock selected rows, or `.for("update", { skipLocked: true })` for a queue. On SQLite, pass `db.transaction(fn, { behavior: "immediate" })` whenever the callback reads before writing.

When a row already exists, `onConflictDoNothing().returning()` returns an empty array, so `const [row] = ...` gives `undefined`. Re-read the row in that case, or use `onConflictDoUpdate` when you need the row back. With `onConflictDoUpdate({ target, set, setWhere })`, the update runs only when its predicate holds, letting you take over a stale claim without overwriting a fresh one.

An untargeted `onConflictDoNothing()` matches any unique constraint on the table, including the primary key and partial indexes. If you target a partial unique index explicitly, pass the matching `targetWhere` (`where` in older versions), or Postgres raises `42P10`.

## 4. Migrations (#12, #13, #15)

Many repositories use `drizzle-kit` only for `generate` and apply the SQL with a custom script, so confirm which runner executes the files before judging transaction scope ([migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-runs-migrations)).

Drizzle's `migrate()` wraps all pending migrations in a single transaction rather than one per file, on Postgres and with a deferred `BEGIN` in the synchronous SQLite migrator. A failure rolls back the entire batch. Because `migrate()` takes no lock, two deploys starting together can both apply the same pending files.

Because the batch runs in a transaction, Postgres refuses `CREATE INDEX CONCURRENTLY` inside `migrate()`. Some repositories end the transaction partway through a file with `COMMIT;` and `--> statement-breakpoint`, though everything after that line runs outside any transaction and must be safe to run twice even if a failed build left an `INVALID` index behind. Otherwise, run concurrent builds as a separate step.

When a column or table is renamed, `drizzle-kit generate` asks whether the change is a rename or a drop and create. Check the generated SQL for a `DROP COLUMN` and `ADD COLUMN` pair that would drop the column's data.

Because `drizzle-kit push` compares against the live schema directly and can drop columns and tables, keep it out of production deploys. Production should apply versioned migrations from `drizzle-kit generate`.

In Postgres schemas, `pgPolicy`, `.enableRLS()`, and `pgView` declare RLS policies and views. Put exclusion constraints, triggers, `NOT VALID` constraints, and data backfills in custom migrations from `drizzle-kit generate --custom`.

On SQLite, `drizzle-kit` rebuilds a table with `PRAGMA foreign_keys=OFF`, a copy into `__new_x`, `DROP TABLE x`, a rename, and `PRAGMA foreign_keys=ON`. Both pragmas do nothing inside the migrator's transaction, so dropping a referenced parent cascades into its children. Turn `foreign_keys` off on the runner's connection before calling `migrate()`, and run `PRAGMA foreign_key_check` afterward.

- **Find:** `drizzle-kit push` in deploy scripts and CI; pending SQLite migrations that rebuild a table other tables reference; and `COMMIT;` inside a migration file.

## 5. Decoding and query shape (#7, #11, #36)

Drizzle parses a zoneless `timestamp` as UTC, while `postgres.js` directly parses it in the process's time zone. A raw `db.execute` call and a Drizzle query can read the same column differently. On SQLite, `integer({ mode: "timestamp" })` stores whole seconds, so ordering and keyset cursors on it need an `id` tiebreaker or `mode: "timestamp_ms"`.

- **Find:** queries inside `for` loops or `Promise.all(rows.map(...))`, per-row `insert` calls where one `.values(batch)` works, and list queries with no `.limit(`.
- **Clear:** Two or three fixed queries in sequence, and relational `db.query.*.findMany({ with: ... })` calls, which emit one statement with a lateral subquery per relation.
