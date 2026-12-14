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

The drop happens at every depth. In an `OR` branch it widens the match instead of narrowing it, because an empty to-one relation filter means "has a related row":

```ts
// BAD: with teamId undefined, the second branch becomes { parent: {} } — every child event type, instance-wide
await prisma.eventType.findMany({
  where: { OR: [{ userId }, { parent: { teamId } }] },
});
```

- **Check:** Inspect `generator client` in `prisma/schema.prisma` for `previewFeatures = [..., "strictUndefinedChecks"]`. Without it, any `where:` field (nested and `OR` branches included) fed from optional properties, parsed query params, or nullable session fields is a confirmed or high-signal defect.
- **Fix:** Validate required filter inputs into non-optional values before the query, build optional branches only when their value exists, use `Prisma.skip` to omit a field on purpose, and enable `strictUndefinedChecks` where supported.
- **Home-grown guards are partial.** An `$extends` extension that rejects `undefined` covers only the operations and depths it inspects (often top-level `updateMany`/`deleteMany`), and only on the client that installs it. Check every `new PrismaClient(...)` in the repo for the same extensions.

## 2. Operator-object injection and mass assignment (`raw-sql-injection`, `unscoped-id`)

Prisma `where` clauses accept filter objects (`{ not: "" }`, `{ gt: "" }`), and `data` writes every property present:

- Passing unvalidated `req.body` or `req.query` directly into `where: { apiKey: req.body.key }` lets an attacker send `{ "key": { "not": "" } }` and match another user's row.
- Passing `data: req.body` into `create` or `update` allows mass assignment of `role`, `tenantId`, or `isAdmin`.
- **Fix:** Validate inputs to exact scalar types (e.g., `typeof key === "string"` or schema parser) and construct `where` and `data` with explicit allowlisted fields.

## 3. Raw SQL escape hatches (`raw-sql-injection`)

- **Flag:** `$queryRawUnsafe(...)`, `$executeRawUnsafe(...)`, and `Prisma.raw(userInput)` when concatenated or interpolated with non-literal data.
- **Safe form:** Tagged templates `` `` prisma.$queryRaw`SELECT ... WHERE id = ${id}` `` `` and `Prisma.sql` / `Prisma.join(ids)` parameterize values. Dynamic `ORDER BY` columns or directions still require an explicit allowlist `Record<string, Prisma.Sql>`.

## 4. Transactions, timeouts, and `upsert` races (`tx-escape`, `tx-external-io`, `lost-update`)

- **Outer client inside `tx`:** Inside `prisma.$transaction(async (tx) => ...)`, every query must call `tx.*`, never the module-level `prisma.*`. Search for `$transaction(async () =>`: a callback that takes no `tx` runs nothing in the transaction.
- **Unawaited writes & swallowed errors:** `items.forEach(async (item) => tx.item.create(...))` returns before writes execute. Catching and ignoring a Postgres error inside `tx` leaves the Postgres transaction in an aborted state (`25P02`) for all subsequent statements.
- **Interactive tx timeouts:** Prisma's interactive `$transaction` defaults to `maxWait: 2000` ms and `timeout: 5000` ms. Calling Stripe/HTTP/email APIs inside `$transaction` holds a DB connection open and trips `P2028` under load — move external I/O outside the transaction. When the callback wrote through the outer client, those writes are already committed when `P2028` throws.
- **Guarded writes:** `prisma.x.update({ where: { id, status: "pending" } })` (Prisma 5+) throws `P2025` when the precondition no longer holds; catch it as a lost race. `updateMany` returns `{ count }` for the same check. A related flag read earlier in the handler is not a guard; put it in the `where`.
- **`upsert` concurrency:** Check that every `prisma.*.upsert()` targets a real `@unique` or `@@unique` constraint, and handle `P2002` retry when concurrent first-inserts collide on engines or paths where Prisma falls back to check-then-insert.

## 5. Migrations and DSL blind spots

- **`db push` in production:** Flag `prisma db push` (especially with `--accept-data-loss`) in deploy scripts or CI targeting staging/prod. Production must use `prisma migrate deploy`.
- **Custom SQL migrations:** Prisma's schema DSL cannot declare `CHECK` constraints, partial unique indexes (`WHERE deleted_at IS NULL`), `EXCLUDE` constraints, triggers, or Postgres RLS. Author them via `npx prisma migrate dev --create-only` and edit the generated `migration.sql` before applying.
- **Migrations are not atomic on Postgres.** Current engines (prisma-engines `apply_migration_script`) split each `migration.sql` and run every statement separately; older ones, and current ones on a file their SQL parser can't read, send the file as one simple-protocol script, an implicit transaction when it holds several statements. A `CREATE INDEX CONCURRENTLY` alone in its own migration file works. A failure mid-file leaves the migration half-applied: recover with `prisma migrate resolve`, and keep risky statements in their own files.
- **Generated auth models:** Better Auth and Auth.js CLIs generate Prisma models that copy the library's `index: true` flags and permissive defaults; review them like hand-written schema.
- **SQLite table rebuilds:** When Prisma alters a SQLite column by creating a new table and copying rows, verify the generated `migration.sql` preserves any hand-added `CHECK` constraints, triggers, or `STRICT` modifiers.

## 6. `relationMode` and schema layout

- **`relationMode = "prisma"` emits no foreign keys** (PlanetScale and Vitess setups). `onDelete` actions run only through Prisma client deletes, so raw SQL, other clients, and consoles orphan rows. Require `@@index` on relation scalars, and report the setting once at the datasource, not per relation.
- **Schemas may be a folder** (`prisma/schema/*.prisma`); find the `generator` and `datasource` blocks by search, not by path.
- **On MySQL, `DateTime` maps to `DATETIME(3)`**, a zoneless type.
- **Connection pool size** comes from `connection_limit` and `pool_timeout` in the URL, not a `max` option.

## 7. Invariants in query extensions

An invariant enforced in a Prisma `$extends` query extension or middleware (an idempotency key, a soft-delete filter, an "exclude locked users" filter) holds only for the operations it intercepts on the client that installs it. Unhandled operations (`update` paths, `createMany`, nested writes), `$queryRaw`, other `PrismaClient` instances, and other apps sharing the database bypass it. Move the invariant into a unique index, `CHECK`, or view.

## 8. Query shape & runtime types (avoid false alarms)

- **Do NOT flag default `include` as N+1:** Prisma batches `include` relations into bounded `WHERE fk IN (...)` queries (constant round trips, not proportional to N). Flag actual N+1 loops (`for`/`Promise.all` calling `prisma.*` per row) and unbatched GraphQL/tRPC field resolvers.
- **Type boundaries:** `BigInt` fields return JS `bigint` (throws in `JSON.stringify` without conversion). `Decimal` fields return `Decimal.js` instances — serialize explicitly as strings in JSON APIs rather than coercing to `Number`.
- **`$queryRaw` result types:** `int8` comes back as `BigInt` and `numeric` as `Decimal`, so arithmetic on a raw aggregate can concatenate (`Decimal + 30` → `"3030"`). Cast in SQL (`::int`, `::float8`) or convert explicitly.
- **`DateTime` maps to `timestamp(3)` on Postgres** (zoneless, millisecond precision) unless declared `@db.Timestamptz(3)`. That default is not a defect on existing schema; new instant columns in a diff should use `@db.Timestamptz`.
- **`@prisma/adapter-pg` overrides `pg`'s parsers only for dates, times, `numeric`, money, JSON and `bytea`.** The `pg` pack's `DATE` trap doesn't reach model queries, but every other type goes through `pg`'s global parsers, so a global `setTypeParser(20, Number)` rounds `BigInt` fields.
