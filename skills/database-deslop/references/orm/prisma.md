# Prisma stack pack

*Verified: 2026-12-14 (Prisma 6 and 7; Postgres, MySQL, SQLite)*

Load this pack only when the repository uses `@prisma/client` or `prisma`.

## 1. Filters that drop on `undefined` (#19)

Unless `strictUndefinedChecks` is turned on, Prisma treats an `undefined` value in `where:` as "leave this filter out". When the value that scopes a query is missing, the query runs without it:

```ts
// If req.user?.tenantId is undefined, this deletes every draft invoice in the database
await prisma.invoice.deleteMany({
  where: { tenantId: req.user?.tenantId, status: "draft" },
});
```

Inside a relation filter the effect depends on how the filter is written. With `teamId` undefined, `{ OR: [{ userId }, { parent: { is: { teamId } } }] }` matches every row that has a parent, while the shorthand `{ parent: { teamId } }` in the same `OR` drops out of it and narrows the query to `userId`. Read the SQL with `log: ["query"]` before calling a nested case confirmed.

Validate the values that scope a query into required ones before building it, add an optional branch only when its value exists, and use `Prisma.skip` to leave a field out on purpose. A home-grown guard, such as an `$extends` extension that rejects `undefined` in `updateMany` and `deleteMany`, covers only the operations and depths it inspects, and only on the client that installs it. Never pass a request body to `where:` or `data:` ([access-and-tenancy.md](../access-and-tenancy.md#3-missing-filter-values-19)).

- **Find:** `previewFeatures` in the `generator client` block, to see whether `strictUndefinedChecks` is on; then `where:` fields fed from optional properties, query parameters or nullable session fields; and every `new PrismaClient(` and the extensions each installs.
- **Clear:** A value a schema parser has already made required.

## 2. Raw SQL (#20)

`$queryRawUnsafe`, `$executeRawUnsafe` and `Prisma.raw(input)` interpolate their input. The tagged `` prisma.$queryRaw`...` `` and `Prisma.sql` bind every value, and `Prisma.join(ids)` binds a list. A dynamic `ORDER BY` column still needs a fixed map, such as a `Record<string, Prisma.Sql>`.

## 3. Transactions and guarded writes (#23, #24, #27, #30)

Inside `prisma.$transaction(async (tx) => ...)`, every query goes through `tx`. A callback that takes no parameter, `$transaction(async () => ...)`, runs nothing in the transaction.

An interactive transaction waits 2 seconds for a connection (`maxWait`) and runs for at most 5 (`timeout`). An HTTP call inside it, such as Stripe or an email API, holds a connection for the call's whole length and throws `P2028` under load. Whatever the callback wrote through the outer client has already committed when it throws.

`prisma.x.update({ where: { id, status: "pending" } })` throws `P2025` when the precondition no longer holds, and `updateMany` returns `{ count }` for the same check. A flag read earlier in the handler is not a guard; put it in the `where`.

Every `upsert` needs a real `@unique` or `@@unique` behind it. Where Prisma falls back to reading and then inserting, two concurrent first inserts collide with `P2002`, which the caller has to retry.

- **Find:** `$transaction(async () =>`, `prisma.` inside a `tx` callback, `fetch(` or an SDK call inside `$transaction`, and `upsert(` on fields with no unique constraint.

## 4. Migrations (#12, #13, #15)

Prisma's schema language can't declare a `CHECK`, a partial unique index, an exclusion constraint, a trigger or an RLS policy. Write them with `prisma migrate dev --create-only`, then edit the generated `migration.sql` before applying it. `prisma db push`, above all with `--accept-data-loss`, never belongs in a deploy script or a CI job that targets staging or production; production runs `prisma migrate deploy`.

Migrations aren't atomic on Postgres. Current versions split each `migration.sql` into statements and run them one at a time. Older versions, and current ones on a file their SQL parser can't read, send the whole file as one script, which Postgres runs as one implicit transaction when it holds several statements. A `CREATE INDEX CONCURRENTLY` alone in its own migration works. A failure halfway through leaves the migration half applied; recover with `prisma migrate resolve`, and keep risky statements in files of their own.

The Better Auth and Auth.js CLIs generate Prisma models with the library's `index: true` flags and permissive defaults; review them like hand-written schema. When Prisma changes a SQLite column by creating a new table and copying the rows, check that the generated SQL keeps any hand-added `CHECK`, trigger or `STRICT`.

## 5. Schema settings (#5, #11, #31)

`relationMode = "prisma"`, common on PlanetScale and Vitess, creates no foreign keys at all. `onDelete` actions then run only for deletes made through Prisma Client, so raw SQL, other clients and the database console leave orphans. Require an `@@index` on each relation scalar, and report the setting once, at the datasource, rather than once per relation.

A schema may be a folder (`prisma/schema/*.prisma`), so find the `generator` and `datasource` blocks by searching, not by path. `DateTime` maps to `timestamp(3)` on Postgres, a zoneless type, unless declared `@db.Timestamptz(3)`, and to `DATETIME(3)` on MySQL. That default isn't a defect in existing schema, but a new instant column in a diff should use `@db.Timestamptz`. The pool's size comes from `connection_limit` and `pool_timeout` in the URL, not from a `max` option.

An invariant kept in a `$extends` query extension, such as a soft-delete filter or an idempotency check, holds only for the operations it intercepts on the client that installs it ([modeling-and-primitives.md](../modeling-and-primitives.md#1-invariants-in-the-schema-1)).

## 6. Decoding and query shape (#7, #36)

`BigInt` fields come back as JavaScript `bigint`, which `JSON.stringify` refuses, and `Decimal` fields as `Decimal.js` objects; serialize both as strings in a JSON API rather than converting them to `Number`. In `$queryRaw` results, `int8` comes back as `BigInt` and `numeric` as `Decimal`, so arithmetic on a raw aggregate can concatenate (`Decimal + 30` gives `"3030"`); cast in SQL (`::int`, `::float8`) or convert explicitly.

`@prisma/adapter-pg` overrides `pg`'s parsers only for dates, times, `numeric`, money, JSON and `bytea`. The `pg` pack's `DATE` trap doesn't reach model queries, but every other type goes through `pg`'s global parsers, so a global `setTypeParser(20, Number)` rounds `BigInt` fields.

- **Find:** `for` loops and `Promise.all` that call `prisma.` once per row, and GraphQL or tRPC field resolvers that do the same.
- **Clear:** A plain `include`, which loads each relation with one `WHERE fk IN (...)` query rather than one per row.
