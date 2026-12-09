# Kysely & Knex stack pack

*Verified: 2026-12-09 (Kysely 0.27–0.28, Knex 2–3; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `kysely` or `knex`.

## Kysely

### 1. Immutable builder silently drops `.where()` (`unscoped-id`, `undefined-filter`)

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

### 2. `Generated<T>` vs `GeneratedAlways<T>`

- `Generated<T>` marks a column optional on `INSERT` but still **permits** explicit `INSERT` and `UPDATE` values.
- For database-computed columns (`GENERATED ALWAYS AS (...) STORED/VIRTUAL`, `GENERATED ALWAYS AS IDENTITY`), declare **`GeneratedAlways<T>`** so TypeScript rejects app writes that Postgres/MySQL will reject at runtime.

### 3. Raw SQL and type casts (`raw-sql-injection`)

- **Flag:** `sql.raw(userInput)` with non-literal input, or `sql.ref(userInput)` without an explicit column allowlist.
- **Unchecked casts:** `` `` sql<number>`count(*)` `` `` does not convert `pg`'s string return into a JS number; cast in SQL (`count(*)::int`) or parse explicitly.

### 4. Transactions and `Migrator` (`tx-escape`, `migrations`)

- **Outer `db` inside `trx`:** Inside `db.transaction().execute(async (trx) => ...)`, every query must use `trx`, never outer `db`.
- **`onConflict(...).doNothing().returning(...)`:** Returns `undefined` via `.executeTakeFirst()` when a conflict occurs; handle the missing row or switch to `.doUpdateSet(...)`.
- **`Migrator` owns the transaction:** On Postgres, Kysely's `Migrator` runs each migration inside its own transaction by default (unless `disableTransactions` is enabled on the migrator or a separate non-transactional runner is used). Do **not** assume `await db.executeQuery(...)` inside a migration `up(db)` runs outside a transaction — `CREATE INDEX CONCURRENTLY` will fail with `25001` unless transactions are disabled for that migration step.

---

## Knex

### 1. Raw SQL and identifier interpolation (`raw-sql-injection`)

- **Flag:** `knex.raw("... " + input)` or template literals interpolating variables into SQL strings.
- **Safe form:** Value bindings use `?` (`knex.raw("where email = ?", [email])`); identifier bindings use `??` (`knex.raw("order by ?? desc", [col])`) and **still** require an allowlist when `col` comes from user input so clients cannot probe arbitrary columns or expressions.

### 2. Transactions (`tx-escape`)

- Inside `knex.transaction(async (trx) => ...)`, every query must use `trx("table")` or `.transacting(trx)` — calling outer `knex("table")` executes on a different pool connection outside the transaction (and can deadlock against locks held by `trx`).
- Never mix callback-style and Promise-returning `knex.transaction(...)` (if the callback returns a Promise, let Knex commit/rollback automatically rather than calling `trx.commit()` manually and forgetting to return).

### 3. `undefined` bindings and helper wrappers (`undefined-filter`)

- Knex 2/3 throws on `undefined` bindings by default, which is safe — **except** when repositories wrap Knex in a query helper that strips `undefined` keys from a filter object before passing it to `.where(filters)`. Check any such helper on `update`/`del` paths to ensure stripping an `undefined` `tenant_id` cannot produce an empty `WHERE` clause.

### 4. Non-transactional migrations for `CONCURRENTLY`

- Knex supports per-migration transaction opt-out: export `export const config = { transaction: false };` (or `exports.config = { transaction: false }`) in migrations that run `CREATE INDEX CONCURRENTLY`.
- Keep each `transaction: false` migration single-purpose and idempotent (drop any `INVALID` index before recreating) since partial failure won't roll back automatically.
