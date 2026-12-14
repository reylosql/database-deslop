# Prisma stack pack

*Verified: 2026-12-14 (Prisma 6 and 7; Postgres, MySQL, SQLite)*

Load this pack when the repository uses `@prisma/client` or `prisma`.

## 1. Filters that drop on `undefined` (#19)

Unless `strictUndefinedChecks` is turned on, Prisma treats an `undefined` value in `where:` as an omitted filter. If the value scoping a query is missing, the query runs without that condition:

```ts
// If req.user?.tenantId is undefined, this deletes every draft invoice in the database
await prisma.invoice.deleteMany({
  where: { tenantId: req.user?.tenantId, status: "draft" },
});
```

Relation filters handle `undefined` differently depending on how they are written, as shown in [access-and-tenancy.md](../access-and-tenancy.md#3-missing-filter-values-19). Parse scoping values into required variables before building the query. Attach an optional branch only when its value exists, or pass `Prisma.skip` when you intend to omit a field.

- **Find:** `previewFeatures` in the `generator client` block to see whether `strictUndefinedChecks` is on; `where:` fields fed from optional properties, query parameters, or nullable session fields; and every `new PrismaClient(` call along with the extensions installed on it.
- **Clear:** A value a schema parser has already validated as required.

## 2. Raw SQL (#20)

Prisma's `$queryRawUnsafe`, `$executeRawUnsafe`, and `Prisma.raw(input)` interpolate their input directly into the SQL. Use the tagged `` prisma.$queryRaw`...` `` template or `Prisma.sql` to bind values as parameters, and `Prisma.join(ids)` to bind a list. A dynamic `ORDER BY` column still needs a fixed lookup map, like a `Record<string, Prisma.Sql>`.

## 3. Transactions and guarded writes (#23, #24, #27, #30)

Inside `prisma.$transaction(async (tx) => ...)`, run all queries through `tx`. A callback with no parameter, `$transaction(async () => ...)`, can only use the outer `prisma` client, so none of its writes join the transaction.

An interactive transaction waits up to 2 seconds for a connection (`maxWait`) and has 5 seconds to finish (`timeout`). Making an HTTP call to Stripe or an email API inside the callback holds a connection for as long as the request takes, and under load the transaction times out with `P2028`. By the time it times out, anything the callback wrote through the outer client instead of `tx` has already committed. For example, a scheduling app wrapped a multi-step cleanup, including payment and email calls, in `prisma.$transaction(async () => ...)` with no `tx` parameter. Each write committed immediately on the outer client, and when the 5-second interactive-transaction timeout fired, it threw after the writes had already landed. Keep network calls outside `$transaction` and pass `tx` to every query that belongs in it.

A flag read earlier in the handler can go stale before the update runs, so put preconditions directly in the write. With `prisma.x.update({ where: { id, status: "pending" } })`, Prisma throws `P2025` if the row is no longer pending, while `updateMany` returns `{ count }` for the same check.

Back every `upsert` with a `@unique` or `@@unique` constraint. When Prisma can't use a native database upsert, it falls back to a read followed by an insert. Two concurrent first inserts can then collide with `P2002`, leaving the caller to retry.

- **Find:** `$transaction(async () =>`, calls on `prisma.` inside a `tx` callback, `fetch(` or SDK calls inside `$transaction`, and `upsert(` on fields with no unique constraint.

## 4. Migrations (#12, #13, #15)

Prisma's schema language can't declare a `CHECK`, a partial unique index, an exclusion constraint, a trigger, or an RLS policy. Generate a migration with `prisma migrate dev --create-only`, then edit the `migration.sql` file before applying it.

Keep `prisma db push`, especially with `--accept-data-loss`, out of deploy scripts and CI jobs targeting staging or production. Production deploys should run `prisma migrate deploy`.

Migrations aren't atomic on Postgres. Current Prisma versions split each `migration.sql` into individual statements and run them one at a time, so a failure midway leaves the migration half applied. Recover with `prisma migrate resolve`, and keep risky statements in separate files. Older versions, as well as current versions when Prisma's SQL parser can't read a file, send the whole file as one script, which Postgres runs as a single implicit transaction whenever it holds more than one statement. A migration file holding only `CREATE INDEX CONCURRENTLY` works under both behaviors.

The Better Auth and Auth.js CLIs generate Prisma models with library `index: true` flags and permissive defaults; review them just like hand-written schema.

When Prisma alters a SQLite column by creating a new table and copying the rows, check that the generated SQL keeps any hand-added `CHECK`, trigger, or `STRICT` option.

## 5. Schema settings (#5, #11, #31)

With `relationMode = "prisma"`, which is common on PlanetScale and Vitess, Prisma creates no foreign keys in the database. Because `onDelete` actions then run only for deletes issued through Prisma Client, raw SQL, other clients, and the database console leave orphans behind. Require an `@@index` on each relation scalar, and report the setting once at the datasource rather than on every relation.

A schema can live across a folder (`prisma/schema/*.prisma`), so search for the `generator` and `datasource` blocks instead of assuming a single file path.

Prisma's `DateTime` maps to `timestamp(3)` on Postgres (a zoneless type) unless declared `@db.Timestamptz(3)`, and to `DATETIME(3)` on MySQL. That default isn't a defect in existing schema, though any new instant column added in a diff should use `@db.Timestamptz`.

Pool sizing comes from `connection_limit` and `pool_timeout` in the database URL, not from a `max` option.

An invariant kept in a `$extends` query extension holds only for the operations it intercepts on the client that installs it ([modeling-and-primitives.md](../modeling-and-primitives.md#1-invariants-in-the-schema-1)). Soft-delete filters and idempotency checks written as extensions are common examples.

## 6. Decoding and query shape (#7, #36)

Prisma returns `BigInt` fields as JavaScript `bigint` values, which `JSON.stringify` refuses, and `Decimal` fields as `Decimal.js` objects. Serialize both as strings in a JSON API instead of converting them to `Number`. In `$queryRaw` results, `int8` comes back as `BigInt` and `numeric` as `Decimal`, so arithmetic on a raw aggregate can concatenate strings (for example, `Decimal + 30` gives `"3030"`). Cast in SQL with `::int` or `::float8`, or convert explicitly.

The `@prisma/adapter-pg` adapter overrides `pg`'s parsers only for dates, times, `numeric`, money, JSON, and `bytea`. That keeps model queries out of the `pg` pack's `DATE` trap, but every other type still passes through `pg`'s global parsers, so a global `setTypeParser(20, Number)` rounds `BigInt` fields.

- **Find:** `for` loops and `Promise.all` that call `prisma.` once per row, and GraphQL or tRPC field resolvers that do the same.
- **Clear:** A plain `include`, which loads each relation with one `WHERE fk IN (...)` query instead of one per row.
