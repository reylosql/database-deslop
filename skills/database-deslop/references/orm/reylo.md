# Reylo stack pack

*Verified: 2026-12-11 (Reylo 0.10 and later: `.sql` imports and Reylo Migrate on Postgres, MySQL and SQLite)*

Load this pack only when the repository uses `reylo` (`.sql` imports typed from database analysis).

## 1. What the type check already covers

Reylo types each `.sql` file from the database's own analysis, so `tsc` already checks parameter and column types, nullability and cardinality: `Row | null` for a statement that returns at most one row, and an array otherwise. On Postgres it also refuses an `ON CONFLICT` target that no unique index or constraint matches. Don't audit those by hand.

It says nothing about authorization, locking, bounds or idempotency, so spend the audit there:

- A by-id `select`, `update` or `delete` file carries the session's tenant (`and tenant_id = :tenantId`), and a tenant lookup keys on an immutable id, never `name = :owner limit 1` (#17, #18).
- A read-modify-write split across two files, such as `getAccount.sql` then `setBalance.sql`, needs `for update`, a version predicate, or one `update ... where` (#24, #25).
- A list file needs a `limit` and a keyset predicate; a `:since` parameter the caller controls isn't a bound (#34).
- An array result is never falsy, so `if (!rows)` never fires (#32).

## 2. Transaction handles (#23)

`.run(client, params)` accepts any compatible connection or transaction client, so passing the outer pool inside a transaction compiles cleanly and runs outside it:

```ts
// Compiles, but the debit runs on the outer pool, outside tx
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

On `better-sqlite3`, `.runSync(db, ...)` inside an `async` transaction callback has the same problem as any `await` there.

- **Find:** `.run(pool,`, `.run(db,` and `.runSync(db,` inside transaction callbacks; `.run(` calls nobody awaits; and helpers that open their own transaction inside the caller's.

## 3. Decoding (#7)

Reylo passes its own `types` with each query, so a global `pg.types.setTypeParser(...)` doesn't reach `.run()` results. It does reach a raw `pool.query(...)`, which brings back the driver's defaults, `Date` for timestamps and strings for `int8`, so audit those sites separately. A `bigint` from a `BIGINT` column makes `JSON.stringify` throw unless it's converted. For a keyset cursor, pass back the timestamp string the database returned; a `Date` loses the microseconds.

## 4. The analysis database (#16)

Inferred types hold only as far as the analysis database matches production. Check that `.reylo.yaml` points at a database built from the repository's migrations, on production's engine and major version, and that CI type-checks against a freshly migrated database rather than a committed `.reylo/` cache that may be stale.

## 5. Reylo Migrate (#13, #14, #15)

When the project uses Reylo Migrate (`reylo/schema.sql`, `reylo/migrations/`, `reylo.lock`), `reylo migrate deploy` runs each pending file in one transaction with its history row. A statement gives up a busy lock after 500 ms, and its migration reruns from the start. `reylo migrate new` already builds indexes `concurrently` and splits new constraints into `not valid` and `validate` files on Postgres, so #13 and #14 come down to migrations written with `--blocking` and to hand-edited DDL. The lock file lists every migration but not which ones ran; decide which are pending from the deploy pipeline or the database's history table. Migrations kept outside Reylo get the checks in [migrations-and-ddl.md](../migrations-and-ddl.md).

- **Find:** `reylo db push` against a shared database, and `--blocking` on a large table in use.

## 6. Raw SQL (#20)

Where code leaves `.sql` files for direct driver calls (`pool.query(...)`, `sql.unsafe(...)`), audit those sites for interpolation and for identifiers that don't come from a fixed list.
