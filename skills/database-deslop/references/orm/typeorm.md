# TypeORM stack pack

*Verified: 2026-12-11 (TypeORM 0.3.31; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `typeorm`.

## 1. `synchronize: true` in production (`auto-sync-prod`)

- Flag `synchronize: true` anywhere outside explicit local/test config (especially when enabled by default or controlled by an inverted env check like `process.env.NODE_ENV !== "production"`). TypeORM will drop columns/tables and take blocking locks on app boot.

## 2. `@VersionColumn` does NOT guard `.save()` against lost updates (`lost-update`)

- Verified in TypeORM's `SubjectExecutor` and `UpdateQueryBuilder`: `@VersionColumn()` increments the column on `.save()`, but the generated `UPDATE` filters by primary key only — it does **not** add `AND version = :previousVersion`. Two concurrent read-modify-write requests both succeed and the second silently overwrites the first.
- **Fix:** Use an explicit conditional `UPDATE` checking the expected version and assert `affected === 1`:

```ts
const res = await manager
  .createQueryBuilder()
  .update(Account)
  .set({ balanceCents: nextBalance, version: () => "version + 1" })
  .where("id = :id AND tenant_id = :tenantId AND version = :version", {
    id,
    tenantId,
    version: current.version,
  })
  .execute();
if (res.affected !== 1) throw new ConflictError("stale version");
```

## 3. `undefined` filters, raw SQL, and parameter collisions (`undefined-filter`, `raw-sql-injection`)

- **Flag `findOneBy({ id: maybeUndefined })` / `findBy({ tenantId: maybeUndefined })`:** TypeORM ignores `undefined` properties in plain object criteria — `findOneBy({ id: undefined })` can return an arbitrary first row in the table instead of `null`! Guard required filter values before calling repository methods.
- **Flag string concatenation in `QueryBuilder`:** `.where("email = '" + email + "'")`, `.orderBy(req.query.sort)`, or `.addSelect(userExpr)`.
- **Clear:** `invalidWhereValuesBehavior: { undefined: "throw", null: "throw" }` on the `DataSource` (0.3.31+) makes find options throw instead of dropping the predicate. Verify it on every `DataSource` once and list #19 as cleared by guard for find options; query builders are unaffected.
- **Duplicate parameter names:** Chaining `.where("status = :s", { s: "open" }).andWhere("priority = :s", { s: "high" })` silently overwrites `:s` in both predicates.

## 4. Transactions, `migrationsTransactionMode`, and Cartesian joins

- **Outer manager inside `tx`:** Inside `dataSource.transaction(async (manager) => ...)`, use `manager.getRepository(...)`, never `dataSource.getRepository(...)` or an injected repository bound to the outer `DataSource`.
- **`transaction = false` silently ignored:** Setting `public transaction = false` on a TypeORM migration class does **nothing** under the default `migrationsTransactionMode: "all"`. For `CREATE INDEX CONCURRENTLY`, verify `migrationsTransactionMode` is `"each"` or `"none"`.
- **Cartesian joins:** `find({ relations: ["items", "payments"] })` uses `LEFT JOIN` by default (`relationLoadStrategy: "join"`), multiplying rows across sibling to-many collections. Switch to `relationLoadStrategy: "query"` or split into separate queries.

## 5. Upserts and pool options

- **`repository.upsert(..., { conflictPaths })`** needs a non-partial unique index on exactly those columns (#27).
- **Pool settings reach `pg` through the `DataSource`:** `poolSize` becomes `max` and `connectTimeoutMS` becomes `connectionTimeoutMillis`; everything else (`statement_timeout`, `query_timeout`, `idle_in_transaction_session_timeout`) goes in `extra`. Check `extra` before reporting missing timeouts.
- **Migration runners:** many TypeORM apps outgrow `migration:run` for their own upgrade commands; read that runner before judging transaction scope ([../migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-wraps-migrations-in-transactions)).

