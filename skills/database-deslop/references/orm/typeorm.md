# TypeORM stack pack

*Verified: 2026-12-14 (TypeORM 0.3.31 and 1.1; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `typeorm`.

## 1. `synchronize` (#15)

`synchronize: true` makes TypeORM change the schema on every boot, dropping columns and tables and taking blocking locks as it goes. It belongs in local and test configuration only. Look closely at how it's switched on: an inverted check such as `synchronize: process.env.NODE_ENV !== "production"` turns it on for staging and for any production process that doesn't set `NODE_ENV`.

## 2. `@VersionColumn` doesn't prevent lost updates (#24)

`@VersionColumn()` increments the column on `.save()`, but the `UPDATE` it generates filters by primary key alone, with no `AND version = :previousVersion`. Two concurrent read-modify-write requests both succeed, and the second overwrites the first. Write the version check into the update yourself, and treat anything but one affected row as a conflict:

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

Plain-object find options ignore `undefined` properties, so `findOneBy({ id: undefined })` returns whatever row comes first rather than `null`, and `findBy({ tenantId: undefined })` returns every tenant's rows. Check the values a lookup depends on before calling a repository method. On 0.3.31 and later, `invalidWhereValuesBehavior: { undefined: "throw", null: "throw" }` on the `DataSource` makes find options throw instead; query builders are unaffected.

A query builder takes SQL fragments as strings, so `.where("email = '" + email + "'")`, `.orderBy(req.query.sort)` and `.addSelect(userExpr)` put their input into the SQL. Parameter names are shared across one builder: `.where("status = :s", { s: "open" }).andWhere("priority = :s", { s: "high" })` binds `"high"` in both places.

- **Find:** `findOneBy(` and `findBy(` with optional values, and string concatenation or request values in `.where(`, `.orderBy(` and `.addSelect(`.
- **Clear:** `invalidWhereValuesBehavior` set to throw on every `DataSource`; check it once and list #19 as cleared by tripwire for find options.

## 4. Transactions and migrations (#13, #23, #27)

Inside `dataSource.transaction(async (manager) => ...)`, use `manager.getRepository(...)`, never `dataSource.getRepository(...)` or an injected repository bound to the outer `DataSource`.

`migrationsTransactionMode` defaults to `"all"`, one transaction around every pending migration, and under it `public transaction = false` on a migration class makes the run fail with `ForbiddenTransactionModeOverrideError` rather than opting out. A migration that runs `CREATE INDEX CONCURRENTLY` needs the mode set to `"each"` or `"none"`. Many TypeORM apps outgrow `migration:run` and apply migrations with an upgrade command of their own; read that runner before judging transaction scope ([migrations-and-ddl.md](../migrations-and-ddl.md#2-how-each-tool-runs-migrations)).

`repository.upsert(..., { conflictPaths })` needs a unique index on exactly those columns, without a `WHERE`.

## 5. Pools and query shape (#31, #37)

Pool settings reach `pg` through the `DataSource`: `poolSize` becomes `max`, and `connectTimeoutMS` becomes `connectionTimeoutMillis`. Everything else, such as `statement_timeout`, `query_timeout` and `idle_in_transaction_session_timeout`, goes in `extra`, so read `extra` before reporting a missing timeout.

`find({ relations: ["items", "payments"] })` loads relations with `LEFT JOIN` by default (`relationLoadStrategy: "join"`), which multiplies rows across sibling to-many collections. Use `relationLoadStrategy: "query"`, or split the load.
