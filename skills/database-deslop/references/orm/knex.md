# Knex stack pack

*Verified: 2026-12-12 (Knex 3.1–3.3; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `knex`.

## 1. Raw SQL and identifier interpolation (`raw-sql-injection`)

- **Flag:** `knex.raw("... " + input)` or template literals interpolating variables into SQL strings.
- **Safe form:** Value bindings use `?` (`knex.raw("where email = ?", [email])`); identifier bindings use `??` (`knex.raw("order by ?? desc", [col])`) and **still** require an allowlist when `col` comes from user input so clients cannot probe arbitrary columns or expressions.

## 2. Transactions (`tx-escape`)

- Inside `knex.transaction(async (trx) => ...)`, every query must use `trx("table")` or `.transacting(trx)` — calling outer `knex("table")` executes on a different pool connection outside the transaction (and can deadlock against locks held by `trx`).
- Never mix callback-style and Promise-returning `knex.transaction(...)` (if the callback returns a Promise, let Knex commit/rollback automatically rather than calling `trx.commit()` manually and forgetting to return).

## 3. `undefined` bindings and helper wrappers (`undefined-filter`)

- Knex 2/3 throws on `undefined` bindings by default, which is safe — **except** when repositories wrap Knex in a query helper that strips `undefined` keys from a filter object before passing it to `.where(filters)`. Check any such helper on `update`/`del` paths to ensure stripping an `undefined` `tenant_id` cannot produce an empty `WHERE` clause.
- **`null` is not refused:** `.where(col, null)` compiles to `IS NULL`, so a scope that arrives as `null` matches every row owned by nobody. `.where({})` adds no predicate, and `update({ col: undefined })` silently drops the column.
- **An ORM above Knex bypasses the guard:** MikroORM with `ignoreUndefinedInQuery`, or Objection and Bookshelf helpers, rewrite the filter before Knex sees it. Audit the ORM's setting, not Knex's.

## 4. Migrations

- **One transaction for the whole batch:** `knex.migrate.latest()` runs every pending migration in **one** transaction, unless any file opts out with `config.transaction = false`, which switches the batch to one transaction per file.
- **Other runners differ:** `knex-migrator` (Ghost and others) runs with no transaction unless configured, and undoes a failed version by calling each task's `down()`. Read the runner before judging Rule 13.
- Knex supports per-migration transaction opt-out: export `export const config = { transaction: false };` (or `exports.config = { transaction: false }`) in migrations that run `CREATE INDEX CONCURRENTLY`.
- Keep each `transaction: false` migration single-purpose and idempotent (drop any `INVALID` index before recreating) since partial failure won't roll back automatically.

## 5. Pools and Bookshelf

- **Knex owns the pool:** it pools raw driver connections with tarn and handles connection errors itself, so the `pg.Pool` advice in [../driver/pg.md](../driver/pg.md) maps to Knex's `pool` and `acquireConnectionTimeout` settings.
- **Bookshelf:** `{ transacting: trx }` is the transaction boundary, and a model call without it runs outside. An `edit` or `save` of a shared parent row (a tier, a plan, a product) inside a per-user transaction locks that row, so every caller serializes on it.

