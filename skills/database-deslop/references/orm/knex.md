# Knex stack pack

*Verified: 2026-12-12 (Knex 3.1 to 3.3; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `knex`.

## 1. Raw SQL and identifiers (#20)

When `knex.raw` receives a concatenated string or template literal, its input goes straight into the SQL. Bind values with `?` (`knex.raw("where email = ?", [email])`) and identifiers with `??` (`knex.raw("order by ?? desc", [col])`). Although `??` quotes the identifier, feeding it from a request still lets the caller name any column, so take `col` from a fixed list.

- **Find:** `knex.raw(` and `.whereRaw(` with a template literal or `+`.

## 2. Transactions (#23)

Inside `knex.transaction(async (trx) => ...)`, run all queries through `trx("table")` or `.transacting(trx)`. A query on the outer `knex("table")` runs on another pooled connection outside the transaction and can deadlock against locks `trx` holds. When the callback returns a promise, let Knex commit or roll back; mixing that with a manual `trx.commit()` loses track of which path ends the transaction.

In Bookshelf, `{ transacting: trx }` is the transaction boundary; any model call without it runs outside the transaction. An `edit` or `save` on a shared parent row inside a per-user transaction locks that row across callers. For example, a membership platform ran `edit` on the membership tier row inside each member's subscription webhook transaction while writing to Stripe. Because `edit` locks the tier row `FOR UPDATE` whether or not anything changes, every subscription event for that tier waited behind one Stripe call. Keep shared parent edits and external calls out of per-user transactions.

- **Find:** `knex(` or `db(` inside a `trx` callback, and Bookshelf calls with no `transacting`.

## 3. Missing values (#19)

Knex 2 and 3 throw on an `undefined` binding. Several patterns still get past that check:

- Helpers that strip `undefined` keys from a filter object before `.where(filters)`. Because `.where({})` adds no predicate, stripping `tenant_id` on an `update` or `del` path leaves no `WHERE` clause at all.
- Explicit `null` values, which Knex accepts. Calling `.where(col, null)` compiles to `IS NULL`, so a scope arriving as `null` matches all unowned rows.
- An `update({ col: undefined })` call, which drops the column from the update instead of throwing.
- An ORM above Knex that rewrites filters before Knex sees them. MikroORM with `ignoreUndefinedInQuery`, and helpers in Objection or Bookshelf, do this, so audit that outer layer's setting instead of Knex's.

## 4. Migrations (#13, #14)

By default, `knex.migrate.latest()` wraps all pending migrations in one transaction. If any file sets `config.transaction = false`, the whole batch switches to one transaction per file. A migration that runs `CREATE INDEX CONCURRENTLY` exports `export const config = { transaction: false }` (or `exports.config`). Because nothing rolls back a non-transactional migration, keep it to one statement and drop any `INVALID` index before rebuilding so it can run twice safely. Knex's migration lock table keeps two deploys from running the batch at once.

Other runners built on Knex don't necessarily share these transaction defaults. Ghost's `knex-migrator` runs without a transaction unless configured otherwise and reverts a failed version by calling each task's `down()`. Read the runner before judging #13.

## 5. Pools (#31)

Knex manages connection pooling with `tarn` and handles driver connection errors, so apply the `pg.Pool` advice in [driver/pg.md](../driver/pg.md) to Knex's `pool` and `acquireConnectionTimeout` settings.
