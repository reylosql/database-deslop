# Reylo stack pack

*Verified: 2026-12-11 (Reylo 0.10 and later: `.sql` imports and Reylo Migrate on Postgres, MySQL and SQLite)*

Load this pack when the repository uses `reylo` (`.sql` imports typed from database analysis).

## 1. What the type check already covers

Reylo types each `.sql` file directly from the database's analysis, so `tsc` already verifies parameter and column types, nullability, and cardinality (`Row | null` for a statement returning at most one row, and an array otherwise). On Postgres, it also rejects an `ON CONFLICT` target that matches no unique index or constraint. You don't need to audit those by hand.

Type checking says nothing about authorization, locking, bounds, or idempotency, though, so spend the audit there:

- Check that by-id `select`, `update`, and `delete` files carry the session's tenant (`and tenant_id = :tenantId`), and that tenant lookups key on an immutable id instead of `name = :owner limit 1` (#17, #18).
- When a read-modify-write spans two files, like `getAccount.sql` followed by `setBalance.sql`, verify that it uses `for update`, a version predicate, or one `update ... where` statement (#24, #25).
- Check that list files include both a `limit` and a keyset predicate; a caller-controlled `:since` parameter isn't a bound (#34).
- Watch for `if (!rows)` on an array result, since an array is always truthy and that branch never fires (#32).

## 2. Transaction handles (#23)

Because `.run(client, params)` accepts any compatible connection or transaction client, passing the outer pool inside a transaction compiles without error and executes outside the transaction:

```ts
// Compiles, but the debit runs on the outer pool, outside tx
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

On `better-sqlite3`, calling `.runSync(db, ...)` inside an `async` transaction callback still hits the synchronous-transaction limit: the `async` callback throws, and calls after an `await` run outside any transaction.

- **Find:** `.run(pool,`, `.run(db,`, and `.runSync(db,` inside transaction callbacks; `.run(` calls nobody awaits; and helpers that open a separate transaction inside a caller's transaction.

## 3. Decoding (#7)

Reylo passes a per-query `types` override with each `.run()` call, so a global `pg.types.setTypeParser(...)` doesn't affect `.run()` results. Raw `pool.query(...)` calls still use the driver's defaults (`Date` for timestamps and strings for `int8`) and pick up global parsers, so audit those sites separately.

A `bigint` decoded from a `BIGINT` column makes `JSON.stringify` throw unless it is converted first. For a keyset cursor, pass back the timestamp string returned by the database instead of a `Date`, which drops microseconds.

## 4. The analysis database (#16)

Inferred types hold only when the analysis database matches production. Check that `.reylo.yaml` points at a database built from the repository's migrations on production's engine and major version. In CI, type-check against a freshly migrated database instead of relying on a committed `.reylo/` cache that may be stale.

## 5. Reylo Migrate (#13, #14, #15)

When a project uses Reylo Migrate (`reylo/schema.sql`, `reylo/migrations/`, and `reylo.lock`), `reylo migrate deploy` runs each pending file in one transaction alongside its history row. If a statement waits longer than 500 ms for a busy lock, it gives up and the migration reruns from the start. On Postgres, `reylo migrate new` already builds indexes `concurrently` and splits new constraints into `not valid` and `validate` files, so #13 and #14 come down to migrations created with `--blocking` and hand-edited DDL.

Because `reylo.lock` lists all migrations without recording which ones have run, determine pending migrations from the deploy pipeline or the database's history table. Migrations kept outside Reylo still get the checks in [migrations-and-ddl.md](../migrations-and-ddl.md).

- **Find:** `reylo db push` against a shared database, and `--blocking` on a large table in use.

## 6. Raw SQL (#20)

When code bypasses `.sql` files and calls the driver directly (`pool.query(...)` or `sql.unsafe(...)`), audit those sites for interpolation and for identifiers that don't come from a fixed list.
