# Sequelize stack pack

*Verified: 2026-12-12 (Sequelize 6.37, `sequelize-typescript` 2; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `sequelize`.

## 1. Transactions and retries (#23, #28)

Read the Sequelize setup for `Sequelize.useCLS(namespace)` before flagging anything. Without CLS, every query inside `sequelize.transaction(async (t) => ...)` has to pass `{ transaction: t }`, and one that doesn't runs on another connection. With CLS, a managed transaction, the callback form, passes `t` along by itself; an unmanaged `const t = await sequelize.transaction()` doesn't, and an async flow that loses the CLS context drops it too.

The global `retry` option retries a single statement, even inside a transaction. On Postgres the failed statement has already aborted the transaction, so every retry on that connection fails with `25P02`. Retry whole transactions on `40P01` and `40001`, and keep statement retries for autocommit.

- **Find:** `sequelize.transaction(` callbacks whose queries pass no `transaction:`, unmanaged transactions under CLS, and `retry:` in the Sequelize options.

## 2. Raw SQL, `findOrCreate` and includes (#20, #27, #37)

`sequelize.query("... " + input)` and `Sequelize.literal(input)` put their input into the SQL; use `replacements` or `bind`, and a fixed list for identifiers.

`findOrCreate` is safe under concurrency only when a real `UNIQUE` constraint covers its `where:` columns, because Sequelize catches the `UniqueConstraintError` and reads the row again. Without a `transaction` option and without CLS, it opens a transaction of its own, which inside a caller's transaction takes a second connection.

`include: [{ model: OrderItem }, { model: Shipment }]` joins both to-many relations in one query and multiplies their rows, unless each `hasMany` include sets `separate: true`.

## 3. Migrations and rolling deploys (#13, #14, #15)

`sequelize.sync({ alter: true })` and `sequelize.sync({ force: true })` belong in test helpers only; production applies versioned migrations with `umzug` or `sequelize-cli`. Both run `up()` without a transaction, so a migration is atomic only if it wraps itself in `queryInterface.sequelize.transaction(...)`, and `CREATE INDEX CONCURRENTLY` works in any file that doesn't. Neither takes a lock, so two deploys that start together can both run the same migration.

Sequelize names every model attribute in its queries. Dropping a column in the release that removes its attribute breaks every query from the previous release during a rolling deploy; remove the attribute one release before the column.

## 4. Decoding (#7, #33)

Sequelize registers its own `pg` parsers for the types it maps, returning `DATE` as a `'YYYY-MM-DD'` string and `NUMERIC` as a string, and leaves the rest to `pg-types`' global parsers, which return `int8` as a string and `timestamptz` as a `Date`. A global `pg.types.setTypeParser` therefore reaches every type Sequelize doesn't map.

A nested JSON `where` compiles to `(col #>> '{a,b}')`; index that expression, not `col -> 'a'`.
