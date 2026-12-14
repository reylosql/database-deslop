# MikroORM stack pack

*Verified: 2026-12-12 (MikroORM 6.6, where 5.x differs it says so; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `@mikro-orm/core`.

## 1. Settings that change what queries mean (#19, #23, #36)

Read the configuration before the code. Three settings change how everything else reads:

- `ignoreUndefinedInQuery: true` drops `undefined` filter keys at every depth, on `find`, `count`, `nativeUpdate`, `nativeDelete` and `qb.where` alike, so a missing id widens a read or a write. A repository `delete` or `update` helper that compiles the `WHERE` and adds it only when it's non-empty then reaches the whole table.
- `implicitTransactions: false` makes a `flush()` of several statements outside an explicit transaction non-atomic.
- `loadStrategy` decides how relations load: 6.x defaults to `JOINED` and 5.x to `SELECT_IN`, and `BALANCED` joins to-one relations and selects to-many ones separately. Sibling to-many `populate`s under `JOINED` multiply rows (#37).

## 2. Entity managers (#23)

MikroORM 5 and later refuse to use the root `orm.em` directly unless `allowGlobalContext: true` is set, and `RequestContext.create(orm.em, ...)` gives each request a forked `EntityManager`. `allowGlobalContext: true` in production shares one identity map across concurrent requests, so tracked entities and flushes leak from one request into another. Inside `em.transactional(async (txEm) => ...)`, every call goes through `txEm`.

- **Find:** `allowGlobalContext: true`, the outer `em` inside an `em.transactional` callback, and `await em.flush()` inside a `for` loop, which makes one round trip and one partial commit per iteration.
- **Clear:** `orm.em` on a request path that `RequestContext` middleware wraps.

## 3. Optimistic locks (#24)

`@Property({ version: true })` and `concurrencyCheck: true` don't catch a stale client payload unless the update carries the version the client saw: `em.findOne(Entity, id, { lockMode: LockMode.OPTIMISTIC, lockVersion })`, or a conditional `UPDATE ... WHERE version = ?`.

## 4. Migrations (#12, #13, #15)

`orm.schema.updateSchema()` on a production boot path changes the schema from the entities on every start. The migrator wraps every pending migration in one transaction by default (`allOrNothing: true`); `allOrNothing: false` gives one per migration. A migration whose `isTransactional()` returns `false` runs on another connection, outside the batch's transaction, so keep a `CONCURRENTLY` migration alone in its release or set `allOrNothing: false`. The migrator takes no lock, so two deploys that start together can both apply the same migrations.

Declare constraints in the entities where MikroORM can: `@Check(...)` for a `CHECK`, and `@Property({ generated: ... })` for a generated column. A repository that forbids hand-written migrations has no other route (#12).
