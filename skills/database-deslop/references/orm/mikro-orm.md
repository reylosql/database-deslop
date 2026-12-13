# MikroORM stack pack

*Verified: 2026-12-12 (MikroORM 6.6; 5.x defaults differ where noted; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `@mikro-orm/core`.

## 1. Config flags that change semantics: read them first

- **`ignoreUndefinedInQuery: true`** drops `undefined` filter keys at every depth, on `find`, `count`, `nativeUpdate`, `nativeDelete`, and `qb.where` alike, so a missing id widens a read or a write (#19). Flag every repository `delete` or `update` helper that builds its SQL from the compiled `WHERE` and adds it only when present.
- **`implicitTransactions: false`** makes a multi-statement `flush()` outside an explicit transaction non-atomic.
- **`loadStrategy`:** v6 defaults to `JOINED` (5.x to `SELECT_IN`); `BALANCED` joins to-one relations and selects to-many ones separately.

## 2. `allowGlobalContext` and `RequestContext` — check config before flagging (`tx-escape`)

- MikroORM v5+ rejects using the root `orm.em` directly unless `allowGlobalContext: true` is configured, and `RequestContext.create(orm.em, ...)` binds a forked per-request `EntityManager` automatically.
- **Avoid false alarms:** Do not flag `orm.em` blindly when `RequestContext` middleware wraps the request path. **Do flag** `allowGlobalContext: true` in production apps (a single shared identity map leaks tracked entities and flushes across concurrent requests) and outer `em` calls inside `em.transactional(async (txEm) => ...)`.

## 3. Schema auto-update, optimistic locks, and flush loops

- **Flag** `orm.schema.updateSchema()` in production boot paths (`auto-sync-prod`).
- **`LockMode.OPTIMISTIC`:** `@Property({ version: true })` or `concurrencyCheck: true` does not catch a stale client payload unless the update passes the client's expected version (`em.findOne(Entity, id, { lockMode: LockMode.OPTIMISTIC, lockVersion })` or an explicit conditional `UPDATE ... WHERE version = ?`).
- **Flush loops & populate strategy:** Flag `await em.flush()` inside a `for` loop (N round trips and partial commits), and sibling to-many `populate` under `JOINED`.

## 4. Migrations

- **One transaction for every pending migration:** with the default `allOrNothing: true`, the migrator wraps all pending migrations in one transaction; `allOrNothing: false` gives one per migration.
- **`isTransactional(): false`** runs that migration on another connection outside the batch's transaction. Keep a `CONCURRENTLY` migration alone in its release, or set `allOrNothing: false`.
- **Declare constraints in the entity DSL when it can** (`@Check`, a framework's `.checks()`); a repository that forbids hand-written migrations needs that route (#12).
