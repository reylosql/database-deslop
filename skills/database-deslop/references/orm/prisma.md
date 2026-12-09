# Prisma stack pack

*Verified: 2026-12-09 (Prisma 6 / 7; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `@prisma/client` or `prisma`.

## 1. Silent `undefined` filter drops (`undefined-filter`)

Unless `strictUndefinedChecks` is enabled in `prisma/schema.prisma`, Prisma treats `undefined` inside `where:` as "omit this filter":

```ts
// BAD: if req.user?.tenantId is undefined, updates EVERY row with that id (or every row in updateMany/deleteMany)
await prisma.invoice.deleteMany({
  where: { tenantId: req.user?.tenantId, status: "draft" },
});
```

- **Check:** Inspect `generator client` in `prisma/schema.prisma` for `previewFeatures = [..., "strictUndefinedChecks"]`. Without it, any `where:` field fed from optional properties, parsed query params, or nullable session fields is a confirmed or high-signal defect.
- **Fix:** Validate required filter inputs into non-optional values before the query (throw on missing tenant/id), and enable `strictUndefinedChecks` where supported.

## 2. Operator-object injection and mass assignment (`raw-sql-injection`, `unscoped-id`)

Prisma `where` clauses accept filter objects (`{ not: "" }`, `{ gt: "" }`), and `data` writes every property present:

- Passing unvalidated `req.body` or `req.query` directly into `where: { apiKey: req.body.key }` lets an attacker send `{ "key": { "not": "" } }` and match another user's row.
- Passing `data: req.body` into `create` or `update` allows mass assignment of `role`, `tenantId`, or `isAdmin`.
- **Fix:** Validate inputs to exact scalar types (e.g., `typeof key === "string"` or schema parser) and construct `where` and `data` with explicit allowlisted fields.

## 3. Raw SQL escape hatches (`raw-sql-injection`)

- **Flag:** `$queryRawUnsafe(...)`, `$executeRawUnsafe(...)`, and `Prisma.raw(userInput)` when concatenated or interpolated with non-literal data.
- **Safe form:** Tagged templates `` `` prisma.$queryRaw`SELECT ... WHERE id = ${id}` `` `` and `Prisma.sql` / `Prisma.join(ids)` parameterize values. Dynamic `ORDER BY` columns or directions still require an explicit allowlist `Record<string, Prisma.Sql>`.

## 4. Transactions, timeouts, and `upsert` races (`tx-escape`, `tx-external-io`, `lost-update`)

- **Outer client inside `tx`:** Inside `prisma.$transaction(async (tx) => ...)`, every query must call `tx.*`, never the module-level `prisma.*`.
- **Unawaited writes & swallowed errors:** `items.forEach(async (item) => tx.item.create(...))` returns before writes execute. Catching and ignoring a Postgres error inside `tx` leaves the Postgres transaction in an aborted state (`25P02`) for all subsequent statements.
- **Interactive tx timeouts:** Prisma's interactive `$transaction` defaults to `maxWait: 2000` ms and `timeout: 5000` ms. Calling Stripe/HTTP/email APIs inside `$transaction` holds a DB connection open and trips `P2028` under load — move external I/O outside the transaction.
- **`upsert` concurrency:** Check that every `prisma.*.upsert()` targets a real `@unique` or `@@unique` constraint, and handle `P2002` retry when concurrent first-inserts collide on engines or paths where Prisma falls back to check-then-insert.

## 5. Migrations and DSL blind spots

- **`db push` in production:** Flag `prisma db push` (especially with `--accept-data-loss`) in deploy scripts or CI targeting staging/prod. Production must use `prisma migrate deploy`.
- **Custom SQL migrations:** Prisma's schema DSL cannot declare `CHECK` constraints, partial unique indexes (`WHERE deleted_at IS NULL`), `EXCLUDE` constraints, triggers, or Postgres RLS. Author them via `npx prisma migrate dev --create-only` and edit the generated `migration.sql` before applying.
- **`CREATE INDEX CONCURRENTLY`:** `prisma migrate deploy` runs each `migration.sql` inside a transaction block with no per-migration opt-out, so Postgres rejects `CREATE INDEX CONCURRENTLY` inside it. For large live Postgres tables, run concurrent index builds in a separate non-transactional SQL step outside `migrate deploy`.
- **SQLite table rebuilds:** When Prisma alters a SQLite column by creating a new table and copying rows, verify the generated `migration.sql` preserves any hand-added `CHECK` constraints, triggers, or `STRICT` modifiers.

## 6. Query shape & runtime types (avoid false alarms)

- **Do NOT flag default `include` as N+1:** Prisma batches `include` relations into bounded `WHERE fk IN (...)` queries (constant round trips, not proportional to N). Flag actual N+1 loops (`for`/`Promise.all` calling `prisma.*` per row) and unbatched GraphQL/tRPC field resolvers.
- **Type boundaries:** `BigInt` fields return JS `bigint` (throws in `JSON.stringify` without conversion). `Decimal` fields return `Decimal.js` instances — serialize explicitly as strings in JSON APIs rather than coercing to `Number`.
