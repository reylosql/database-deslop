# Reylo stack pack

*Verified: 2026-12-11 (Reylo 0.10+ `.sql` imports and Reylo Migrate across Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `reylo` (`.sql` imports typed from database analysis).

## 1. What the type check already proves

Reylo types each `.sql` file from the database's own analysis, so `tsc` already checks parameter and column types, nullability, and cardinality (`Row | null` for a statement that returns at most one row, an array otherwise). On Postgres it also refuses an `ON CONFLICT` target that no unique index or constraint matches. Don't hand-audit those.

It proves nothing about authorization, locking, boundedness, or idempotency. Spend the audit there:

- **Tenant scoping (#17, #18):** by-id `select`, `update`, and `delete` files must carry the session's tenant (`and tenant_id = :tenantId`), and tenant lookups must key on immutable ids, never `name = :owner limit 1`.
- **Concurrency (#24, #25):** read-modify-write split across two files (`getAccount.sql` then `setBalance.sql`) needs `for update`, a version predicate, or one atomic `update ... where`.
- **Bounds (#34):** list files need a `limit` and a keyset predicate; a `:since` parameter a caller controls is not a bound.
- **Cardinality traps:** an array result is never falsy, so `if (!rows)` never fires.

## 2. Transaction handles (`.run(tx, ...)` vs `.run(pool, ...)`)

`.run(client, params)` accepts any compatible connection or transaction client, so the outer `pool` inside a transaction compiles cleanly and runs outside it:

```ts
// BAD: compiles cleanly, but debit runs on the outer pool outside tx!
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

- **Check:** every transaction callback for `.run(pool, ...)`, `.run(db, ...)`, or `.runSync(db, ...)`, unawaited `.run(...)` calls, and helpers that open their own transaction inside the caller's (#23).
- **SQLite `better-sqlite3`:** never wrap synchronous `.runSync(db, ...)` calls inside an `async` transaction callback.

## 3. Decoding

Reylo passes its own `types` with each query, so global `pg.types.setTypeParser(...)` overrides do not reach `.run()` results. They do reach raw `pool.query(...)` escape hatches, which bring back the driver's defaults (`Date` for timestamps, strings for `int8`); audit those separately.

- **JSON boundaries:** `bigint` values for `BIGINT` columns throw in `JSON.stringify` unless converted explicitly.
- **Keyset cursors:** pass the timestamp string the database returned back as the cursor; converting it to `Date` loses microseconds.

## 4. Dev database parity

Inferred types hold only as far as the analysis database matches production. Check that `.reylo.yaml` points at a database built from the repo's migrations on production's engine and major version, and that CI type-checks against a freshly migrated database rather than a stale committed `.reylo/` cache.

## 5. Reylo Migrate

When the project uses Reylo Migrate (`reylo/schema.sql`, `reylo/migrations/`, `reylo.lock`):

- `reylo migrate deploy` runs each pending file in one transaction with its history row. A statement gives up a busy lock after 500 ms and its migration reruns from the start.
- `reylo migrate new` already builds indexes `concurrently` and splits new constraints into `not valid` and `validate` files on Postgres. Rules 13 and 14 reduce to migrations written with `--blocking` and hand-edited DDL.
- Flag `reylo db push` against shared databases (#15), and `--blocking` on large live tables.
- The lock lists every migration file but not which ones ran; decide pending migrations from the deploy pipeline or the database's history table.
- If migrations live outside Reylo, audit pending `.sql` files against [../migrations-and-ddl.md](../migrations-and-ddl.md).

## 6. Dynamic SQL fallbacks

Wherever code drops out of `.sql` files into direct driver calls (`pool.query(...)`, `sql.unsafe(...)`), audit those sites for interpolation and missing identifier allowlists (#20).
