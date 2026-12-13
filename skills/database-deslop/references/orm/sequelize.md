# Sequelize stack pack

*Verified: 2026-12-12 (Sequelize 6.37, `sequelize-typescript` 2; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `sequelize`.

## 1. `.sync()` in production (`auto-sync-prod`)

- Flag `sequelize.sync({ alter: true })` or `sequelize.sync({ force: true })` in app startup code outside explicit test helpers. Use versioned migrations (`umzug` / `sequelize-cli`).

## 2. Transactions — check CLS before flagging (`tx-escape`)

- Without CLS (`Sequelize.useCLS(namespace)`), every query inside `sequelize.transaction(async (t) => ...)` must pass `{ transaction: t }`; omitting it runs on an outside connection.
- **Avoid false alarms:** Inspect the Sequelize initialization file for `Sequelize.useCLS(...)` first. With CLS, managed (callback) transactions propagate `t`; an unmanaged `const t = await sequelize.transaction()` does not. Watch for async flows that break the CLS context.
- **The global `retry` option retries one statement**, even inside a transaction: on Postgres the aborted transaction's connection refuses every retry (`25P02`). Retry whole transactions on `40P01` and `40001`; keep statement retry for autocommit.

## 3. Raw SQL, `findOrCreate`, and sibling includes

- **Flag:** Unparameterized `sequelize.query("... " + input)` or `Sequelize.literal(userInput)`. Use `replacements` / `bind` parameters and allowlists for identifiers.
- **`findOrCreate`:** Safe under concurrency when backed by a real `UNIQUE` constraint (Sequelize catches `UniqueConstraintError` and re-selects). Flag `findOrCreate` when the `where:` columns lack a backing unique constraint. Without a `transaction` option and without CLS, it opens a transaction of its own, which inside a caller's transaction is a second connection.
- **Cartesian joins:** `include: [{ model: OrderItem }, { model: Shipment }]` multiplies rows unless `separate: true` is set on the `hasMany` includes (or queries are split).

## 4. Migrations and rolling deploys

- **sequelize-cli and umzug run `up()` without a transaction.** A migration is atomic only if it wraps itself in `queryInterface.sequelize.transaction(...)`; `CREATE INDEX CONCURRENTLY` works in any file that doesn't.
- **Sequelize names every model attribute in its queries.** Dropping a column in the same release that removes its attribute breaks every query from the previous release during a rolling deploy; remove the attribute one release before the column.

## 5. Decoding

- Sequelize registers its own `pg` type parsers for the types it maps (`DATE` as a `'YYYY-MM-DD'` string, `NUMERIC` as a string) and falls back to the global `pg-types` parsers for the rest (`int8` as a string, `timestamptz` as `Date`). A global `pg.types.setTypeParser` therefore reaches every type Sequelize doesn't map.
- A nested JSON `where` compiles to `(col #>> '{a,b}')`; index that expression, not `col -> 'a'`.
