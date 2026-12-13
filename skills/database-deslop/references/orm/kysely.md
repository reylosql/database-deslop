# Kysely stack pack

*Verified: 2026-12-12 (Kysely 0.27–0.29; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `kysely`.

## 1. Immutable builder silently drops `.where()` (`unscoped-id`, `undefined-filter`)

Kysely query builders are **immutable** — every `.where()` returns a new builder instance. Discarding the return value silently strips the filter (including tenant scoping!):

```ts
// BAD: .where() return value is ignored — updates EVERY row in tasks
let q = db.updateTable("tasks").set({ status: "archived" });
q.where("tenant_id", "=", tenantId);
await q.execute();

// GOOD: reassign q
q = q.where("tenant_id", "=", tenantId);
await q.execute();
```

## 2. `Generated<T>` vs `GeneratedAlways<T>`

- `Generated<T>` marks a column optional on `INSERT` but still **permits** explicit `INSERT` and `UPDATE` values.
- For database-computed columns (`GENERATED ALWAYS AS (...) STORED/VIRTUAL`, `GENERATED ALWAYS AS IDENTITY`), declare **`GeneratedAlways<T>`** so TypeScript rejects app writes that Postgres/MySQL will reject at runtime.

## 3. Raw SQL and type casts (`raw-sql-injection`)

- **Flag:** `sql.raw(userInput)` with non-literal input, or `sql.ref(userInput)` without an explicit column allowlist.
- **Unchecked casts:** `` `` sql<number>`count(*)` `` `` does not convert `pg`'s string return into a JS number; cast in SQL (`count(*)::int`) or parse explicitly.

## 4. Transactions and `Migrator` (`tx-escape`, `migrations`)

- **Outer `db` inside `trx`:** Inside `db.transaction().execute(async (trx) => ...)`, every query must use `trx`, never outer `db`.
- **`onConflict(...).doNothing().returning(...)`:** Returns `undefined` via `.executeTakeFirst()` when a conflict occurs; handle the missing row or switch to `.doUpdateSet(...)`.
- **`Migrator` and transactions:** on dialects with transactional DDL (Postgres, MSSQL), the `Migrator` runs **all** pending migrations in one transaction unless `disableTransactions` is set, so `CREATE INDEX CONCURRENTLY` fails with `25001` inside it. On SQLite and MySQL it uses no transaction at all, and SQLite's migration lock does nothing across processes: run migrations from one process, and keep each migration safe to rerun.
- **SQLite transactions:** on `SqliteDialect`, `db.transaction()` issues a deferred `begin` (use a raw `begin immediate` for read-then-write units), and an outer-`db` query inside `trx` deadlocks on the dialect's single-connection mutex.

## 5. Pools and generated types

- **`PostgresDialect` takes the `pg.Pool` you build and attaches no `'error'` listener to it.** Add `pool.on("error", …)` yourself, or an idle backend disconnect crashes Node ([../driver/pg.md](../driver/pg.md)).
- **`prisma-kysely` and `kysely-codegen` types are generated** from `schema.prisma` or the live database, so Rule 1's "hand-written Kysely interfaces" concern does not apply to them. Hand-written `Database` interfaces still emit no constraint.
