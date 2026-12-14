# Sequelize stack pack

*Verified: 2026-12-12 (Sequelize 6.37, `sequelize-typescript` 2; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `sequelize`.

## 1. Transactions and retries (#23, #28)

Check the Sequelize setup for `Sequelize.useCLS(namespace)` before flagging transaction calls. Without CLS, every query inside `sequelize.transaction(async (t) => ...)` must pass `{ transaction: t }`, or it runs on another connection outside the transaction. With CLS enabled, the managed callback form propagates `t` automatically, but an unmanaged `const t = await sequelize.transaction()` does not, and an async flow that loses the CLS context drops it too.

Sequelize's global `retry` option retries a single statement, even inside a transaction. On Postgres, the failed statement has already aborted the transaction, so subsequent retries on that connection fail with `25P02`. Retry whole transactions on `40P01` and `40001`, and keep statement retries for autocommit.

- **Find:** `sequelize.transaction(` callbacks whose queries pass no `transaction:`, unmanaged transactions under CLS, and `retry:` in the Sequelize options.

## 2. Raw SQL, `findOrCreate` and includes (#20, #27, #37)

Both `sequelize.query("... " + input)` and `Sequelize.literal(input)` splice their input directly into the SQL. Use `replacements` or `bind` for values, and pick dynamic identifiers from a fixed list.

In Sequelize, `findOrCreate` is safe under concurrency only when a `UNIQUE` constraint covers its `where:` columns, because it catches `UniqueConstraintError` and reads the row again. Without a `transaction` option or CLS, `findOrCreate` opens a separate transaction, which takes a second connection if called inside an outer transaction.

An include like `include: [{ model: OrderItem }, { model: Shipment }]` joins both to-many relations in one query and multiplies their rows unless each `hasMany` include sets `separate: true`.

## 3. Migrations and rolling deploys (#13, #14, #15)

Keep `sequelize.sync({ alter: true })` and `sequelize.sync({ force: true })` in test helpers only; production should apply versioned migrations through `umzug` or `sequelize-cli`.

Both `umzug` and `sequelize-cli` run `up()` without a transaction, so a migration is atomic only when it wraps its statements in `queryInterface.sequelize.transaction(...)`. That also means `CREATE INDEX CONCURRENTLY` works in any file without that wrapper. Neither tool takes a migration lock, so two deploys starting together can both run the same migration.

Because Sequelize names every model attribute in its queries, dropping a column in the same release that removes its attribute breaks queries from the previous release during a rolling deploy. Remove the attribute one release before dropping the column.

## 4. Decoding (#7, #33)

Sequelize registers custom `pg` parsers for the types it maps, returning `DATE` as a `'YYYY-MM-DD'` string and `NUMERIC` as a string. All other types fall through to `pg-types`' global parsers, which return `int8` as a string and `timestamptz` as a `Date`, so a global `pg.types.setTypeParser` affects any type Sequelize doesn't map.

A nested JSON `where` compiles to `(col #>> '{a,b}')`, so index that expression instead of `col -> 'a'`.
