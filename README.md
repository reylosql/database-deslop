<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <img src="assets/logo.svg" width="72" height="72" alt="Database Deslop logo" />
  </picture>
</p>

<h1 align="center">Database Deslop</h1>

<p align="center">
  The 33 commandments of schema modeling, safe transactions, and sound migrations
  <br />
  by <a href="https://github.com/reylosql">@reylosql</a>
</p>

<p align="center">
  <a href="https://github.com/reylosql/database-deslop/actions/workflows/ci.yml"><img src="https://github.com/reylosql/database-deslop/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status" /></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/github/license/reylosql/database-deslop?style=flat" alt="License: MIT" /></a>
  <a href="https://github.com/reylosql/database-deslop"><img src="https://img.shields.io/github/stars/reylosql/database-deslop?style=flat" alt="GitHub stars" /></a>
</p>

<div align="center">
  <a href="https://dbdeslop.com">Website</a>
  <span>&nbsp;&nbsp;•&nbsp;&nbsp;</span>
  <a href="#install">Install</a>
  <span>&nbsp;&nbsp;•&nbsp;&nbsp;</span>
  <a href="#rules">Rules</a>
  <span>&nbsp;&nbsp;•&nbsp;&nbsp;</span>
  <a href="#supported-stacks">Supported stacks</a>
  <span>&nbsp;&nbsp;•&nbsp;&nbsp;</span>
  <a href="https://x.com/colinhacks">𝕏</a>
</div>

<br />

<p align="center">
  <img src="assets/schema-diff.png" width="900" alt="SQL diff of an orders table: timestamptz instead of timestamp, is_paid and total_cents as generated columns, and foreign keys with a check instead of target_type and target_id" />
</p>

<br />

A carefully curated list of 33 rules and best practices for schema modeling, migration safety, and query performance. Plus extension packs for major ORMs (Prisma, Drizzle, Kysely, Reylo, etc) and dialects (MySQL, SQLite).

<br />

## Install

```sh
npx skills add reylosql/database-deslop
```

In Claude Code:

```text
/plugin install database-deslop --marketplace reylosql/database-deslop
```

With `degit`:

```sh
npx degit reylosql/database-deslop/skills/database-deslop .agents/skills/database-deslop
```

<br />

## Usage

Just give your agent the link and ask for an audit:

```text
Audit this codebase's database layer with https://dbdeslop.com
```

Or with the skill installed:

```text
# Review a branch
Audit the schema, migrations, and queries in this branch with database-deslop.

# Audit everything
Audit this codebase's database layer with database-deslop.

# Design a schema
Design the billing and webhook tables with database-deslop.
```

Audits are read-only.

<br />

## Rules

Rules 8–10 are only for new tables and columns.

### Schema & modeling

1. Enforce invariants in SQL, not in TypeScript or ORM hooks
2. Keep each fact in one place
3. Guard `CHECK` and `UNIQUE` against `NULL` and collation
4. Constrain polymorphic rows
5. Choose every `ON DELETE` deliberately
6. Judge soft deletes by what they break
7. Decode values losslessly at the driver boundary
8. Normalize repeating data and give every table a sound key
9. Prefer database primitives over ORM hooks
10. Use sound dialect types and `snake_case` names

### Migrations & DDL

11. Write in SQL what the ORM can't declare
12. Read every pending migration's SQL
13. Build indexes and constraints without blocking writes
14. Change schema only through versioned, immutable migrations
15. Test against production's engine

### Access & tenancy

16. Authorize every id and resolve tenants immutably
17. Never let a missing value widen a query
18. Parameterize every raw-SQL entry point
19. Put the tenant in child foreign keys
20. Harden Postgres RLS, views, and `SECURITY DEFINER`

### Transactions & concurrency

21. Run each unit of work in one transaction on one connection
22. Run guards and preconditions inside the write's transaction
23. Serialize set invariants and quotas
24. Back find-or-create with unique constraints
25. Retry only what is safe to retry
26. Claim queue work atomically and fence leases
27. Keep side effects after the durable write
28. Share pools, handle errors, and set timeouts

### Queries & scale

29. Avoid `NULL` and range traps in predicates
30. Keep indexed columns bare, and escape `LIKE` wildcards
31. Bound every list and page by keyset
32. Index the joins and filters you run
33. Avoid N+1 loops and Cartesian multi-joins

<br />

## Supported stacks

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client`, `supabase-js`, PlanetScale |
| Dialect packs | MySQL, SQLite |
| Platforms | Cloudflare, Vercel, Next.js, PgBouncer |

<br />

## Development

```sh
node scripts/validate.mjs     # links, rule numbers, and packs
node tests/sql_fixtures.mjs   # the SQL, on Postgres, MySQL, and SQLite
```

<br />

## License

Maintained by reylosql. Released under the [MIT](LICENSE) License.
