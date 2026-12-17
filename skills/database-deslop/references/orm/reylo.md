# Reylo stack pack

*Verified: 2026-12-11 (Reylo 0.10 and later: `.sql` imports and Reylo Migrate on Postgres, MySQL, and SQLite)*

Audit and design checks for Reylo SQL imports, transaction handles, and Reylo Migrate.

## Type-check coverage

Reylo infers parameter types, column types, nullability, cardinality (`Row | null` for at-most-one statements, arrays otherwise), and Postgres `ON CONFLICT` targets directly from the database. Focus audits on invariants the type checker cannot verify:

- **Authorization and tenancy:** Confirm by-id `select`, `update`, and `delete` files filter by session tenant (`and tenant_id = :tenantId`) and resolve tenants by immutable ids rather than `name = :owner limit 1` (#17, #18).
- **Read-modify-write races:** Two separate `.sql` files (such as `getAccount.sql` then `setBalance.sql`) still need `for update`, a version check, or one guarded `update ... where` statement (#24, #25).
- **Pagination bounds:** Check that list files carry both a `limit` and a keyset predicate; a caller-controlled `:since` parameter is not a bound (#34).
- **Empty array checks:** Flag `if (!rows)` on array results, since arrays are always truthy (#32).

## Transaction handles (#23)

Because `.run(client, params)` accepts any compatible pool or transaction client, passing the outer pool inside a transaction compiles and executes outside the transaction:

```ts
// Compiles, but debitBalance commits on the outer pool outside tx
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

On `better-sqlite3`, calling `.runSync(db, ...)` inside an `async` transaction callback throws and runs writes after the first `await` outside any transaction.

- **Find:** `.run(pool,`, `.run(db,`, and `.runSync(db,` inside transaction callbacks, unawaited `.run(` calls, and helpers that open a nested transaction.

## Decoding (#7)

Reylo attaches per-query type overrides on `.run()`, separating its decoding from raw driver calls:

- **Parser isolation:** A global `pg.types.setTypeParser(...)` does not affect `.run()`, but direct `pool.query(...)` calls still use driver defaults and global parsers — audit them separately.
- **Serialization and cursors:** Convert `bigint` values before `JSON.stringify`, and pass timestamp strings (not `Date`, which drops microseconds) back as keyset cursors.

## Analysis database (#16)

Inferred types hold only when `.reylo.yaml` points at a database matching production's engine, major version, and migrations. In CI, type-check against a freshly migrated database rather than trusting a committed `.reylo/` cache.

## Reylo Migrate (#13, #14, #15)

Projects using Reylo Migrate (`reylo/schema.sql`, `reylo/migrations/`, and `reylo.lock`) follow safe defaults, with a few cases to verify:

- **Transaction and lock behavior:** Running `reylo migrate deploy` executes each pending file in one transaction alongside its history row, aborting and retrying if a lock wait exceeds 500 ms.
- **Generated vs. manual DDL:** On Postgres, `reylo migrate new` creates indexes `concurrently` and splits new constraints into `not valid` and `validate` files. Audit #13 and #14 on `--blocking` migrations and hand-edited SQL.
- **Pending status:** Because `reylo.lock` lists every migration rather than which ones have applied, determine pending files from the deploy pipeline or history table, and audit external migrations under [migrations-and-ddl.md](../migrations-and-ddl.md).
- **Find:** `reylo db push` against a shared database, and `--blocking` on large live tables.

## Raw SQL (#20)

When code bypasses `.sql` files via `pool.query(...)` or `sql.unsafe(...)`, audit those call sites for string interpolation and unvalidated dynamic identifiers.
