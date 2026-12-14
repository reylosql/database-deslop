# TypeORM stack pack

*Verified: 2026-12-14 (TypeORM 0.3.31 and 1.1; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `typeorm`.

## 1. `synchronize` (#15)

With `synchronize: true`, TypeORM alters the schema on every boot, dropping columns and tables and taking blocking locks as it goes. Keep it limited to local and test configuration, and check the condition that turns it on. For example, an inverted check like `synchronize: process.env.NODE_ENV !== "production"` enables it in staging and in any production process where `NODE_ENV` is unset.

## 2. `@VersionColumn` doesn't prevent lost updates (#24)

Although `@VersionColumn()` increments the column on `.save()`, the `UPDATE` it generates filters by primary key alone and omits `AND version = :previousVersion`. Two concurrent read-modify-write requests can both succeed, with the second overwriting the first. Write the version check into the update and treat anything other than one affected row as a conflict:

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

## 3. Missing values and raw SQL (#19, #20)

Plain-object find options ignore `undefined` properties. With a missing key, `findOneBy({ id: undefined })` returns whatever row comes first instead of `null`, and `findBy({ tenantId: undefined })` returns rows from all tenants. Check the values a lookup depends on before calling a repository method. On 0.3.31 and later, setting `invalidWhereValuesBehavior: { undefined: "throw", null: "throw" }` on the `DataSource` makes find options throw instead, though query builders are unaffected.

Query builders accept SQL fragments as strings, so `.where("email = '" + email + "'")`, `.orderBy(req.query.sort)`, and `.addSelect(userExpr)` interpolate their input into the SQL. Parameter names are also shared across a builder: `.where("status = :s", { s: "open" }).andWhere("priority = :s", { s: "high" })` binds `"high"` in both places.

- **Find:** `findOneBy(` and `findBy(` with optional values, and string concatenation or request values in `.where(`, `.orderBy(`, and `.addSelect(`.
- **Clear:** Every `DataSource` sets `invalidWhereValuesBehavior` to throw; check this once and report #19 as enforced for find options.

## 4. Transactions and migrations (#13, #23, #27)

Inside `dataSource.transaction(async (manager) => ...)`, use `manager.getRepository(...)`. A repository from `dataSource.getRepository(...)`, or an injected repository bound to the outer `DataSource`, runs queries outside the transaction.

By default, `migrationsTransactionMode` is `"all"`, wrapping all pending migrations in one transaction. Under that mode, setting `public transaction = false` on a migration class fails with `ForbiddenTransactionModeOverrideError` instead of opting out, so a migration that runs `CREATE INDEX CONCURRENTLY` needs the mode set to `"each"` or `"none"`. Because many TypeORM apps outgrow `migration:run` and apply migrations with a custom upgrade command, read that runner before judging transaction scope ([migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-runs-migrations)).

A `repository.upsert(..., { conflictPaths })` call requires a unique index on those exact columns, with no `WHERE` clause.

## 5. Pools and query shape (#31, #37)

Pool settings reach `pg` through the `DataSource`: `poolSize` maps to `max`, and `connectTimeoutMS` maps to `connectionTimeoutMillis`. Other options, including `statement_timeout`, `query_timeout`, and `idle_in_transaction_session_timeout`, go in `extra`, so read `extra` before reporting a missing timeout.

By default, `find({ relations: ["items", "payments"] })` uses `relationLoadStrategy: "join"`, which loads relations with `LEFT JOIN` and multiplies rows across sibling to-many collections. Switch to `relationLoadStrategy: "query"` or split the load.
