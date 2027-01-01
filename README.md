<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <img src="assets/logo.svg" width="72" height="72" alt="Database Deslop logo" />
  </picture>
</p>

<h1 align="center">Database Deslop</h1>

<p align="center">
  The 40 commandments of schema modeling, safe transactions, and sound migrations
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

A curated list of 40 atomic rules for schema modeling, migration safety, access control, concurrency, and query performance, with numbered extension packs for major ORMs, drivers, SQL dialects (Postgres, MySQL, SQLite), and platforms.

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

Give your agent the link and ask for an audit:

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

Audits are read-only and treat diffs, comments, and database rows as untrusted data.

<br />

## Rules

Rules 8, 9, and 12 apply to new tables and columns (and when new code changes what an existing column means); all other rules apply to existing code as well.

### Schema & modeling

1. Enforce invariants in SQL, not in TypeScript or ORM hooks
2. Keep each fact in one place
3. Guard `CHECK` and `UNIQUE` against `NULL`, whitespace, and collation
4. Constrain polymorphic rows and sparse subtypes
5. Choose every `ON DELETE` deliberately
6. Judge soft deletes by what they break
7. Preserve precision from wire input through the driver
8. Normalize repeating data and give every table an immutable key
9. Prefer database primitives over ORM hooks
10. Store instants, dates, and schedules with unambiguous types
11. Store money in exact units with an explicit currency
12. Choose clean dialect types for text, enums, JSON, IDs, and names

### Migrations & DDL

13. Write in SQL what the ORM can't declare
14. Read every pending migration's SQL
15. Build indexes and constraints without blocking writes
16. Expand and contract live column and enum changes
17. Change schema only through versioned, immutable migrations
18. Test against production's engine and target version

### Access & tenancy

19. Authorize every id and every predicate branch
20. Never let a missing value widen a query
21. Parameterize every raw-SQL entry point
22. Hash secrets and project explicit columns
23. Put the tenant in child foreign keys
24. Harden database roles, RLS, views, and definer functions

### Transactions & concurrency

25. Run each unit of work in one transaction on one connection
26. Enforce preconditions and row counts inside the write's transaction
27. Update JSON fields atomically instead of read-modify-write
28. Serialize set invariants and quotas
29. Back upserts with unique keys, row authorization, and stale guards
30. Retry only safe failures and verify idempotency replays
31. Claim queue work atomically, bound retries, and fence leases
32. Keep side effects after the durable write
33. Chunk bulk deletes, updates, and inserts
34. Share pools, handle errors, and set timeouts

### Queries & scale

35. Avoid `NULL` and range traps in predicates
36. Keep indexed columns bare, and escape `LIKE` wildcards
37. Bound every list, sort deterministically, and page by keyset
38. Index the joins, filters, and foreign keys you run
39. Replace N+1 loops and in-memory filtering with set queries
40. Aggregate sibling relations separately, and don't hide fan-out with `DISTINCT`

<br />

## Supported stacks

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client`, `supabase-js`, PlanetScale |
| Dialects | Postgres, MySQL, SQLite |
| Platforms | Cloudflare, Vercel, Next.js, PgBouncer |

<br />

## Development

```sh
node scripts/validate.mjs     # links, rule numbers, slugs, manifests, and packs
node tests/sql_fixtures.mjs   # the SQL, on Postgres, MySQL, and SQLite
```

<br />

## License

Maintained by reylosql. Released under the [MIT](LICENSE) License.
