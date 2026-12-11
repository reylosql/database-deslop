# Sequelize stack pack

*Verified: 2026-12-09 (Sequelize 6; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `sequelize`.

## 1. `.sync()` in production (`auto-sync-prod`)

- Flag `sequelize.sync({ alter: true })` or `sequelize.sync({ force: true })` in app startup code outside explicit test helpers. Use versioned migrations (`umzug` / `sequelize-cli`).

## 2. Transactions — check CLS before flagging (`tx-escape`)

- Without CLS (`Sequelize.useCLS(namespace)`), every query inside `sequelize.transaction(async (t) => ...)` must pass `{ transaction: t }`; omitting it runs on an outside connection.
- **Avoid false alarms:** Inspect the Sequelize initialization file for `Sequelize.useCLS(...)` first. When CLS is configured, managed transactions propagate `t` automatically (watch instead for async flows that break CLS context, like untrusted callbacks or non-awaited work).

## 3. Raw SQL, `findOrCreate`, and sibling includes

- **Flag:** Unparameterized `sequelize.query("... " + input)` or `Sequelize.literal(userInput)`. Use `replacements` / `bind` parameters and allowlists for identifiers.
- **`findOrCreate`:** Safe under concurrency when backed by a real `UNIQUE` constraint (Sequelize catches `UniqueConstraintError` and re-selects). Flag `findOrCreate` when the `where:` columns lack a backing unique constraint.
- **Cartesian joins:** `include: [{ model: OrderItem }, { model: Shipment }]` multiplies rows unless `separate: true` is set on the `hasMany` includes (or queries are split).
