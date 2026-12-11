# MikroORM stack pack

*Verified: 2026-12-09 (MikroORM 5–6; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `@mikro-orm/core`.

## 1. `allowGlobalContext` and `RequestContext` — check config before flagging (`tx-escape`)

- MikroORM v5+ rejects using the root `orm.em` directly unless `allowGlobalContext: true` is configured, and `RequestContext.create(orm.em, ...)` binds a forked per-request `EntityManager` automatically.
- **Avoid false alarms:** Do not flag `orm.em` blindly when `RequestContext` middleware wraps the request path. **Do flag** `allowGlobalContext: true` in production apps (a single shared identity map leaks tracked entities and flushes across concurrent requests!) and outer `em` calls inside `em.transactional(async (txEm) => ...)`.

## 2. Schema auto-update, optimistic locks, and flush loops

- **Flag** `orm.schema.updateSchema()` in production boot paths (`auto-sync-prod`).
- **`LockMode.OPTIMISTIC`:** Merely adding `@Property({ version: true })` does not catch a stale client payload unless the update passes the client's expected version (`em.findOne(Entity, id, { lockMode: LockMode.OPTIMISTIC, lockVersion })` or an explicit conditional `UPDATE ... WHERE version = ?`).
- **Flush loops & populate strategy:** Flag `await em.flush()` inside a `for` loop (N round trips + partial commits), and sibling to-many `populate` with `LoadStrategy.JOINED` (prefer `select-in`).
