# TypeORM, Sequelize, & MikroORM stack pack

*Verified: 2026-12-09 (TypeORM 0.3, Sequelize 6, MikroORM 5–6; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `typeorm`, `sequelize`, or `@mikro-orm/core`.

## TypeORM

### 1. `synchronize: true` in production (`auto-sync-prod`)

- Flag `synchronize: true` anywhere outside explicit local/test config (especially when enabled by default or controlled by an inverted env check like `process.env.NODE_ENV !== "production"`). TypeORM will drop columns/tables and take blocking locks on app boot.

### 2. `@VersionColumn` does NOT guard `.save()` against lost updates (`lost-update`)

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

### 3. `undefined` filters, raw SQL, and parameter collisions (`undefined-filter`, `raw-sql-injection`)

- **Flag `findOneBy({ id: maybeUndefined })` / `findBy({ tenantId: maybeUndefined })`:** TypeORM ignores `undefined` properties in plain object criteria — `findOneBy({ id: undefined })` can return an arbitrary first row in the table instead of `null`! Guard required filter values before calling repository methods.
- **Flag string concatenation in `QueryBuilder`:** `.where("email = '" + email + "'")`, `.orderBy(req.query.sort)`, or `.addSelect(userExpr)`.
- **Duplicate parameter names:** Chaining `.where("status = :s", { s: "open" }).andWhere("priority = :s", { s: "high" })` silently overwrites `:s` in both predicates.

### 4. Transactions, `migrationsTransactionMode`, and Cartesian joins

- **Outer manager inside `tx`:** Inside `dataSource.transaction(async (manager) => ...)`, use `manager.getRepository(...)`, never `dataSource.getRepository(...)` or an injected repository bound to the outer `DataSource`.
- **`transaction = false` silently ignored:** Setting `public transaction = false` on a TypeORM migration class does **nothing** under the default `migrationsTransactionMode: "all"`. For `CREATE INDEX CONCURRENTLY`, verify `migrationsTransactionMode` is `"each"` or `"none"`.
- **Cartesian joins:** `find({ relations: ["items", "payments"] })` uses `LEFT JOIN` by default (`relationLoadStrategy: "join"`), multiplying rows across sibling to-many collections. Switch to `relationLoadStrategy: "query"` or split into separate queries.

---

## Sequelize

### 1. `.sync()` in production (`auto-sync-prod`)

- Flag `sequelize.sync({ alter: true })` or `sequelize.sync({ force: true })` in app startup code outside explicit test helpers. Use versioned migrations (`umzug` / `sequelize-cli`).

### 2. Transactions — check CLS before flagging (`tx-escape`)

- Without CLS (`Sequelize.useCLS(namespace)`), every query inside `sequelize.transaction(async (t) => ...)` must pass `{ transaction: t }`; omitting it runs on an outside connection.
- **Avoid false alarms:** Inspect the Sequelize initialization file for `Sequelize.useCLS(...)` first. When CLS is configured, managed transactions propagate `t` automatically (watch instead for async flows that break CLS context, like untrusted callbacks or non-awaited work).

### 3. Raw SQL, `findOrCreate`, and sibling includes

- **Flag:** Unparameterized `sequelize.query("... " + input)` or `Sequelize.literal(userInput)`. Use `replacements` / `bind` parameters and allowlists for identifiers.
- **`findOrCreate`:** Safe under concurrency when backed by a real `UNIQUE` constraint (Sequelize catches `UniqueConstraintError` and re-selects). Flag `findOrCreate` when the `where:` columns lack a backing unique constraint.
- **Cartesian joins:** `include: [{ model: OrderItem }, { model: Shipment }]` multiplies rows unless `separate: true` is set on the `hasMany` includes (or queries are split).

---

## MikroORM

### 1. `allowGlobalContext` and `RequestContext` — check config before flagging (`tx-escape`)

- MikroORM v5+ rejects using the root `orm.em` directly unless `allowGlobalContext: true` is configured, and `RequestContext.create(orm.em, ...)` binds a forked per-request `EntityManager` automatically.
- **Avoid false alarms:** Do not flag `orm.em` blindly when `RequestContext` middleware wraps the request path. **Do flag** `allowGlobalContext: true` in production apps (a single shared identity map leaks tracked entities and flushes across concurrent requests!) and outer `em` calls inside `em.transactional(async (txEm) => ...)`.

### 2. Schema auto-update, optimistic locks, and flush loops

- **Flag** `orm.schema.updateSchema()` in production boot paths (`auto-sync-prod`).
- **`LockMode.OPTIMISTIC`:** Merely adding `@Property({ version: true })` does not catch a stale client payload unless the update passes the client's expected version (`em.findOne(Entity, id, { lockMode: LockMode.OPTIMISTIC, lockVersion })` or an explicit conditional `UPDATE ... WHERE version = ?`).
- **Flush loops & populate strategy:** Flag `await em.flush()` inside a `for` loop (N round trips + partial commits), and sibling to-many `populate` with `LoadStrategy.JOINED` (prefer `select-in`).
