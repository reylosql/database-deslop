# Reylo stack pack

*Verified: 2026-12-09 (Reylo + TypeScript `.sql` imports and Reylo Migrate across Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `reylo` (`.sql` imports typed from database analysis).

## 1. Dev-to-prod schema drift makes inferred types lie (`dev-parity`)

Reylo infers parameter and result types directly from the development database's catalog and `PREPARE` metadata. That guarantee holds only as far as the dev database matches production:

- **Counterexample:** Local dev has a column altered to `NOT NULL`, a newer Postgres major version (e.g., Postgres 18 locally vs Postgres 15 in prod), or an un-committed local DDL tweak. `tsc` compiles cleanly against the dev catalog, while production returns `null` or fails with a syntax/column error at runtime.
- **Check:** Verify `.reylo.yaml` points at a reproducible local database built strictly from the repo's migrations on the same major engine version as production, CI runs `reylo` typechecks against a freshly migrated database (not a stale committed `.reylo/` cache), and runtime freshness / schema fingerprint checks are enabled when targeting live deployments.

## 2. Explicit transaction handle passing (`.run(tx, ...)` vs `.run(pool, ...)`) (`tx-escape`)

`.run(client, params)` accepts any compatible driver connection or transaction client, so passing the outer `pool` or `db` inside a transaction callback compiles with zero TypeScript errors while silently executing outside the transaction:

```ts
// BAD: compiles cleanly, but debit runs on the outer pool outside tx!
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

- **Check:** Audit every transaction callback for `.run(pool, ...)` / `.run(db, ...)` / `.runSync(db, ...)` using an outer handle instead of `tx`, as well as `forEach(async ...)` or unawaited `.run(...)` calls.

## 3. Typed SQL is not authorization, locking, or boundedness (`unscoped-id`, `lost-update`, `scaling-queries`)

Static SQL type inference proves syntax, column types, and nullability — it does **not** prove security or concurrency invariants. Audit every `.sql` file just like handwritten SQL:

- **Tenant scoping:** Verify by-id `SELECT`, `UPDATE`, and `DELETE` queries include `AND tenant_id = $tenantId` (or rely on verified `FORCE ROW LEVEL SECURITY`).
- **Concurrency:** Check read-modify-write paths split across two `.sql` files (`getAccount.sql` then `setBalance.sql`) for missing `FOR UPDATE`, `WHERE version = $expectedVersion`, or single-statement atomic updates (`UPDATE ... WHERE balance_cents >= $amount`).
- **Upserts & bounds:** Verify `ON CONFLICT DO NOTHING RETURNING` handles `null` / empty results, list queries include a `LIMIT` and keyset predicate, and `NOT IN (SELECT nullable_col ...)` is replaced with `NOT EXISTS`.
- **SQLite `better-sqlite3`:** Never wrap synchronous `.runSync(db, ...)` calls inside an `async` `db.transaction(async () => ...)` callback.

## 4. Driver boundary conflicts & JSON serialization

Reylo runs through the project's driver (`pg`, `postgres.js`, `mysql2`, `better-sqlite3`) and decodes SQL types into JS values:

- **Global `pg.types` overrides:** Check whether app code mutates `pg.types.setTypeParser(...)` globally in ways that conflict with Reylo's expected `bigint`, `numeric`, or timestamp decoding.
- **JSON boundaries:** `bigint` values returned by Reylo for `BIGINT` columns throw in `JSON.stringify` unless converted explicitly; `timestamptz` values converted to JS `Date` still lose sub-millisecond precision for descending keyset cursors (pass ISO strings or epoch microseconds as text/bigint when microsecond precision matters).

## 5. Migrations and non-`.sql` escape hatches

- **Reylo Migrate (`reylo/schema.sql`, `reylo/migrations/`, `reylo.lock`):** If the project uses **Reylo Migrate** (`reylo migrate` / `reylo db`), check `reylo migrate status` in CI, flag `reylo db push` in production, flag `--blocking` / `--no-strict-checks` overrides where non-blocking Postgres migrations should be kept, and audit any hand-edited migration SQL against [../migrations-and-ddl.md](../migrations-and-ddl.md).
- **External migration tools:** If migrations are managed outside Reylo, audit pending `.sql` migrations against [../migrations-and-ddl.md](../migrations-and-ddl.md) for locking DDL, `NOT VALID` constraints, `CONCURRENTLY`, and legacy-row compatibility.
- **Dynamic SQL fallbacks:** Wherever the codebase drops out of static `.sql` files into direct driver calls (`pool.query(...)`, `sql.unsafe(...)`), audit those sites for string interpolation (`raw-sql-injection`) and missing identifier allowlists.
