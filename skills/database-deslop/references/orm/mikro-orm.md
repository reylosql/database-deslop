# MikroORM stack pack

*Verified: 2026-12-12 (MikroORM 6.6, with 5.x differences noted; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `@mikro-orm/core`.

## 1. Settings that change what queries mean (#19, #23, #36)

Read the configuration before auditing the code, because several settings alter how queries and flushes behave:

- With `ignoreUndefinedInQuery: true`, MikroORM drops `undefined` filter keys at every depth across `find`, `count`, `nativeUpdate`, `nativeDelete`, and `qb.where`, so a missing id widens reads and writes. If a repository `delete` or `update` helper compiles the `WHERE` clause and attaches it only when non-empty, that write reaches the whole table.
- Under `implicitTransactions: false`, a multi-statement `flush()` outside an explicit transaction isn't atomic.
- The `loadStrategy` option controls how relations load. MikroORM 6.x defaults to `JOINED`, 5.x defaults to `SELECT_IN`, and `BALANCED` joins to-one relations while selecting to-many relations separately. Sibling to-many `populate`s under `JOINED` multiply rows (#37).

## 2. Entity managers (#23)

MikroORM 5 and later refuse direct calls on the root `orm.em` unless `allowGlobalContext: true` is set, expecting `RequestContext.create(orm.em, ...)` to give each request a forked `EntityManager`. In production, `allowGlobalContext: true` shares one identity map across concurrent requests, so tracked entities and flushes leak from one request into another.

Inside `em.transactional(async (txEm) => ...)`, run all calls through `txEm` so they stay inside the transaction.

- **Find:** `allowGlobalContext: true`, the outer `em` inside an `em.transactional` callback, and `await em.flush()` inside a `for` loop, which makes one round trip and one partial commit per iteration.
- **Clear:** Calls on `orm.em` on a request path wrapped by `RequestContext` middleware.

## 3. Optimistic locks (#24)

Neither `@Property({ version: true })` nor `concurrencyCheck: true` catches a stale client payload unless the update passes back the version the client saw. Check that version with `em.findOne(Entity, id, { lockMode: LockMode.OPTIMISTIC, lockVersion })`, or with a conditional `UPDATE ... WHERE version = ?`.

## 4. Migrations (#12, #13, #15)

On a production boot path, `orm.schema.updateSchema()` alters the schema from entity definitions on every start.

MikroORM's migrator wraps all pending migrations in one transaction by default (`allOrNothing: true`), while `allOrNothing: false` uses one transaction per migration. A migration whose `isTransactional()` returns `false` runs on another connection outside the batch transaction, so ship a `CONCURRENTLY` migration alone in its release or set `allOrNothing: false`. Because the migrator takes no lock, two deploys starting together can both apply the same migrations.

Declare constraints in the entities where MikroORM supports them: `@Check(...)` for a `CHECK`, and `@Property({ generated: ... })` for a generated column. In a repository that forbids hand-written migrations, entities are the only route (#12).
