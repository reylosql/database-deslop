# Drizzle stack pack

*Verified: 2026-12-14 (drizzle-orm 0.45 and drizzle-kit; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `drizzle-orm` or `drizzle-kit`.

## 1. Filters that drop on `undefined` (#19)

`.where(undefined)` leaves the `WHERE` clause out entirely, and `and(undefined, undefined)` returns `undefined`, so a missing scope turns a write into a write to every row:

```ts
// When tenantId is undefined, this deletes every row in the table
await db.delete(invoices).where(tenantId ? eq(invoices.tenantId, tenantId) : undefined);
```

Validate the values that scope a query before building it. For dynamic filters, keep at least one required tenant or owner predicate outside the optional array.

- **Find:** `.where(` with a ternary or helper that can return `undefined`, and `and(...conditions)` where every condition is optional, above all on `.update()` and `.delete()`.

## 2. Types that enforce nothing (#1, #7, #20)

`$type<T>()` and `` sql<T>`...` `` are TypeScript casts. They create no constraint, and they don't convert what the driver returns. On `pg`, `` sql<number>`count(*)` `` returns the string `"42"`, so `row.count + 1` is `"421"`; write `` sql<number>`count(*)::int` `` or add `.mapWith(Number)`. A `$type<>()` on a JSON column that a `CHECK` already constrains, or whose shape no code branches on, is a lead at most.

`sql.raw(input)` puts its input into the SQL as written. Build a dynamic identifier with `sql.identifier(name)` from a fixed list instead.

- **Find:** `$type<`, `` sql<number> `` over `count(` or `sum(`, and `sql.raw(` with anything but a literal.
- **Clear:** A result wrapped in `Number(...)` where it's read.

## 3. Transactions and locks (#23, #24, #27)

Inside `db.transaction(async (tx) => ...)`, every query goes through `tx`, not the imported `db`. Catching a database error inside the callback without rethrowing it or calling `tx.rollback()` commits the work done so far.

On `better-sqlite3`, Drizzle's transactions are synchronous. An `async` callback throws, the work before its first `await` rolls back, and everything after it runs outside any transaction, each statement committing on its own. Keep those callbacks free of `await`. The HTTP drivers, `neon-http` and Cloudflare D1, have no interactive transactions; use `db.batch([...])` for writes that belong together.

`.for("update")`, or `.for("update", { skipLocked: true })` for a queue, locks the selected rows; call it on `tx`. On SQLite, pass `db.transaction(fn, { behavior: "immediate" })` when the callback reads before it writes.

`onConflictDoNothing().returning()` returns an empty array when the row already existed, so `const [row] = ...` gives `undefined`; handle it by reading the row again, or use `onConflictDoUpdate` when the row is needed. An untargeted `onConflictDoNothing()` matches any unique constraint, the primary key and partial indexes included. A target backed by a partial unique index needs the matching `targetWhere` (`where` in older versions), or Postgres raises `42P10`. `onConflictDoUpdate({ target, set, setWhere })` updates only when its predicate holds, which is how a stale claim is taken over without overwriting a fresh one.

## 4. Migrations (#12, #13, #15)

Many repositories keep `drizzle-kit` for `generate` and apply the SQL with a script of their own, so confirm which runs before judging the transaction scope ([migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-runs-migrations)).

Drizzle's `migrate()` wraps every pending migration in one transaction, not one per file: on Postgres, and with a deferred `BEGIN` on the synchronous SQLite migrator. One failure rolls back the whole batch, and Postgres refuses `CREATE INDEX CONCURRENTLY` inside it. Some repositories end the transaction partway through a file with `COMMIT;` and `--> statement-breakpoint`. Everything after that line runs outside any transaction, so it has to be safe to run twice and to find an `INVALID` index left by a failed build; otherwise, run concurrent builds as a separate step. `migrate()` takes no lock, so two deploys that start together can both apply the same pending files.

When a column or table is renamed, `drizzle-kit generate` asks whether it's a rename or a drop and a create. Read the generated SQL for a `DROP COLUMN` and `ADD COLUMN` pair that loses the column's data. `drizzle-kit push` compares the live schema directly and can drop columns and tables, so it never runs in a production deploy; production applies versioned migrations from `drizzle-kit generate`.

`pgPolicy`, `.enableRLS()` and `pgView` declare Postgres RLS policies and views in the schema. Exclusion constraints, triggers, `NOT VALID` constraints and data backfills go in a custom migration from `drizzle-kit generate --custom`.

On SQLite, drizzle-kit rebuilds a table as `PRAGMA foreign_keys=OFF`, a copy into `__new_x`, `DROP TABLE x`, a rename, and `PRAGMA foreign_keys=ON`. Inside the migrator's transaction both pragmas do nothing, so dropping a referenced parent cascades into its children. Turn `foreign_keys` off on the runner's connection before `migrate()`, and run `PRAGMA foreign_key_check` after it.

- **Find:** `drizzle-kit push` in deploy scripts and CI; pending SQLite migrations that rebuild a table other tables reference; `COMMIT;` inside a migration file.

## 5. Decoding and query shape (#7, #11, #36)

Drizzle parses a zoneless `timestamp` as UTC, while `postgres.js` on its own parses it in the process's time zone, so a raw `db.execute` and a Drizzle query can read the same column differently. On SQLite, `integer({ mode: "timestamp" })` stores whole seconds, so ordering and keyset cursors on it need an `id` tiebreaker, or `mode: "timestamp_ms"`.

- **Find:** queries inside `for` loops or `Promise.all(rows.map(...))`, `insert` per row where one `.values(batch)` would do, and list queries with no `.limit(`.
- **Clear:** Two or three constant queries in a row, and the relational `db.query.*.findMany({ with: ... })`, which builds one statement with a lateral subquery per relation.
