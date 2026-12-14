# Knex stack pack

*Verified: 2026-12-12 (Knex 3.1 to 3.3; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `knex`.

## 1. Raw SQL and identifiers (#20)

`knex.raw` with a string built by concatenation or a template literal puts its input into the SQL. Bind values with `?`, as in `knex.raw("where email = ?", [email])`, and identifiers with `??`, as in `knex.raw("order by ?? desc", [col])`. An identifier binding is quoted, but fed from a request it still lets the caller name any column, so take `col` from a fixed list.

- **Find:** `knex.raw(` and `.whereRaw(` with a template literal or `+`.

## 2. Transactions (#23)

Inside `knex.transaction(async (trx) => ...)`, every query goes through `trx("table")` or `.transacting(trx)`. A query on the outer `knex("table")` runs on another pooled connection, outside the transaction, and can deadlock against locks `trx` holds. When the callback returns a promise, let Knex commit or roll back; mixing that with a manual `trx.commit()` loses track of which one ends the transaction.

Bookshelf's transaction boundary is `{ transacting: trx }`, and a model call without it runs outside. An `edit` or `save` of a shared parent row, such as a plan or a product, inside a per-user transaction locks that row, so every caller waits on it.

- **Find:** `knex(` or `db(` inside a `trx` callback, and Bookshelf calls with no `transacting`.

## 3. Missing values (#19)

Knex 2 and 3 throw on an `undefined` binding, which is safe. These get past it:

- A helper that strips `undefined` keys from a filter object before `.where(filters)`. On an `update` or `del` path, a stripped `tenant_id` leaves no `WHERE` at all; `.where({})` adds no predicate.
- `null`, which Knex doesn't refuse: `.where(col, null)` compiles to `IS NULL`, so a scope that arrives as `null` matches every row nobody owns.
- `update({ col: undefined })`, which drops the column from the update rather than refusing it.
- An ORM above Knex, such as MikroORM with `ignoreUndefinedInQuery`, or an Objection or Bookshelf helper, which rewrites the filter before Knex sees it. Audit that layer's setting, not Knex's.

## 4. Migrations (#13, #14)

`knex.migrate.latest()` runs every pending migration in one transaction, unless any file opts out with `config.transaction = false`, which switches the whole batch to one transaction per file. A migration that runs `CREATE INDEX CONCURRENTLY` exports `export const config = { transaction: false }` (or `exports.config`). Keep such a migration to one statement and make it safe to run twice, dropping any `INVALID` index before building it again, because nothing rolls it back. Knex's migration lock table keeps two deploys from running the batch at once.

Other runners built on Knex differ. `knex-migrator`, which Ghost uses, runs with no transaction unless configured to, and undoes a failed version by calling each task's `down()`. Read the runner before judging #13.

## 5. Pools (#31)

Knex pools the driver's connections itself, with tarn, and handles connection errors, so the `pg.Pool` advice in [driver/pg.md](../driver/pg.md) maps to Knex's `pool` and `acquireConnectionTimeout` settings.
