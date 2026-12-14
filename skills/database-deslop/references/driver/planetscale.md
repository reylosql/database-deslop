# PlanetScale stack pack

*Verified: 2026-12-11 (`@planetscale/database` 1.19 / 2.0; PlanetScale MySQL on Vitess)*

Load this pack when the repository uses `@planetscale/database`, `@prisma/adapter-planetscale`, or a PlanetScale MySQL database. Load [../dialect/mysql.md](../dialect/mysql.md) with it.

## 1. Migrations through deploy requests (#13, #15)

Schema changes are made on a development branch (often with `prisma db push`) and reach production through a deploy request, which PlanetScale applies online. Because that flow is versioned, it isn't the push to production that #15 forbids.

A repository on this workflow may have no migration files to read. Review the DDL in the deploy request and record its id from the PR, or note that the repository can't show it.

Objects a Prisma schema can't express, like `CHECK` constraints and generated columns, are written in the deploy request itself. Running `db push` against a dev or CI database won't recreate them, so assert them in CI.

## 2. Foreign keys and `relationMode` (#1, #5)

Prisma setups for PlanetScale often use `relationMode = "prisma"`, which emits no foreign keys. Referential actions then run only through Prisma client deletes, leaving raw SQL or another client able to orphan rows. Report `relationMode = "prisma"` once at the datasource and require an index on every relation scalar. Before recommending real foreign keys, check whether the database has PlanetScale's foreign-key support turned on.

## 3. The HTTP driver (#7, #23)

Each `execute()` call is its own request and its own transaction. Group writes that belong together in `conn.transaction(async (tx) => ...)`, which runs them over one session.

The driver's default casts return strings for `INT64`, `UINT64`, `DECIMAL`, `DATETIME`, `DATE`, `TIMESTAMP`, and `TIME`. A `DATETIME` string carries no zone, so `new Date(value)` parses it as local time on any server that isn't running in UTC; parse it as UTC explicitly. Money and 64-bit ids stay safe as strings until code calls `Number()` on them.

Session features like `GET_LOCK()` and temporary tables don't hold over the HTTP driver or Vitess. Use a row lock inside a transaction or a unique idempotency key instead.

- **Find:** `connect(` and `new Client(` construction sites, a `cast` option overriding the defaults, `new Date(row.` on `DATETIME` columns, and sequential `execute()` calls that assume atomicity.
