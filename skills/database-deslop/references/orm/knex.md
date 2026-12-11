# Knex stack pack

*Verified: 2026-12-09 (Knex 2–3; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `knex`.

## 1. Raw SQL and identifier interpolation (`raw-sql-injection`)

- **Flag:** `knex.raw("... " + input)` or template literals interpolating variables into SQL strings.
- **Safe form:** Value bindings use `?` (`knex.raw("where email = ?", [email])`); identifier bindings use `??` (`knex.raw("order by ?? desc", [col])`) and **still** require an allowlist when `col` comes from user input so clients cannot probe arbitrary columns or expressions.

## 2. Transactions (`tx-escape`)

- Inside `knex.transaction(async (trx) => ...)`, every query must use `trx("table")` or `.transacting(trx)` — calling outer `knex("table")` executes on a different pool connection outside the transaction (and can deadlock against locks held by `trx`).
- Never mix callback-style and Promise-returning `knex.transaction(...)` (if the callback returns a Promise, let Knex commit/rollback automatically rather than calling `trx.commit()` manually and forgetting to return).

## 3. `undefined` bindings and helper wrappers (`undefined-filter`)

- Knex 2/3 throws on `undefined` bindings by default, which is safe — **except** when repositories wrap Knex in a query helper that strips `undefined` keys from a filter object before passing it to `.where(filters)`. Check any such helper on `update`/`del` paths to ensure stripping an `undefined` `tenant_id` cannot produce an empty `WHERE` clause.

## 4. Non-transactional migrations for `CONCURRENTLY`

- Knex supports per-migration transaction opt-out: export `export const config = { transaction: false };` (or `exports.config = { transaction: false }`) in migrations that run `CREATE INDEX CONCURRENTLY`.
- Keep each `transaction: false` migration single-purpose and idempotent (drop any `INVALID` index before recreating) since partial failure won't roll back automatically.
