<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <img src="assets/logo.svg" width="72" height="72" alt="Database Deslop logo" />
  </picture>
</p>

<h1 align="center">Database Deslop</h1>

<p align="center">
  An agent skill for auditing and designing SQL schemas, migrations, and TypeScript database layers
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
  <img src="assets/schema-diff.png" width="900" alt="Unified SQL diff replacing schema slop with database-enforced invariants" />
</p>

<br />

Coding agents usually enforce data rules in TypeScript, but bulk updates, raw queries, and other clients bypass application code. This skill has your agent put those rules in the database instead and audit existing schemas, migrations, and queries.

It covers:

- Modeling: invariants in SQL, single source of truth, polymorphic owners, `ON DELETE` actions, and database primitives over ORM hooks
- Migrations: non-blocking Postgres indexes and constraints, reviewing pending migrations, and dev databases that match production
- Access and tenancy: ids scoped to the session, tenants resolved by immutable ids, composite tenant foreign keys, and hardened Postgres RLS
- Concurrency: guarded writes, safe retries, fenced queue claims, and side effects after commit
- Queries and scale: lossless driver decoding, `NULL`-safe predicates, bounded lists and keyset pagination, foreign-key indexes, and round trips that stay constant as data grows

Audit reports mark each finding `(confirmed)` or `(lead)` and give the smallest fix that fits the project's stack. Packs for an ORM, driver, or runtime load only when the repository uses it. The skill is plain Markdown, with no executable code.

<br />

## Install

Install with the Skills CLI:

```sh
npx skills add reylosql/database-deslop
```

In Claude Code, install the marketplace plugin:

```text
/plugin install database-deslop --marketplace reylosql/database-deslop
```

Or copy the skill directory directly with `degit`:

```sh
npx degit reylosql/database-deslop/skills/database-deslop .agents/skills/database-deslop
```

<br />

## Usage

Ask your agent to review a branch diff, audit an existing codebase, or design new tables:

```text
# PR or branch diff review
Audit the schema, migrations, and queries in this branch diff with database-deslop.

# Full codebase audit
Audit this codebase's database layer with database-deslop and prioritize confirmed defects.

# Schema design
Design the billing and webhook tables with database-deslop, including accept and reject SQL fixtures.
```

In an audit, tables and migrations added in a diff must pass every rule. Existing schema is checked only against rules whose violations are bugs, not design choices. Each report ends with a coverage ledger showing what was and wasn't checked. In design mode, the agent pairs each invariant with accept and reject SQL fixtures to run on a scratch database matching production's engine.

<br />

## Rules

Rules 8–11 apply in design mode and to schema a diff adds; the rest apply to all code in scope.

### Schema & modeling

1. Enforce invariants in SQL, not in TypeScript or ORM hooks
2. Keep each fact in one place
3. Guard `CHECK` and `UNIQUE` against `NULL` and collation
4. Constrain polymorphic rows
5. Choose every `ON DELETE` deliberately
6. Judge soft deletes by what they break
7. Decode values losslessly at the driver boundary
8. Enforce First Normal Form
9. Declare unique join pairs and increasing keys
10. Prefer database primitives over ORM hooks
11. Use sound dialect types and `snake_case` names

### Migrations & DDL

12. Write in SQL what the ORM can't declare
13. Read every pending migration's SQL
14. Build indexes and constraints without blocking writes
15. Change schema only through versioned, immutable migrations
16. Test against production's engine

### Access & tenancy

17. Authorize every id a request names
18. Resolve tenants from immutable ids
19. Never let a missing value widen a query
20. Parameterize every raw-SQL entry point
21. Put the tenant in child foreign keys
22. Harden Postgres RLS, views, and `SECURITY DEFINER`

### Transactions & concurrency

23. Run each unit of work in one transaction on one connection
24. Guard state changes in the write itself
25. Run checks inside the transaction they guard
26. Serialize set invariants and quotas
27. Back find-or-create with unique constraints
28. Retry only what is safe to retry
29. Claim queue work atomically and fence leases
30. Keep side effects after the durable write
31. Share pools, handle errors, and set timeouts

### Queries & scale

32. Avoid `NULL` and range traps in predicates
33. Keep indexed columns bare, and escape `LIKE` wildcards
34. Bound every list and page by keyset
35. Index the joins and filters you run
36. Keep round trips constant as data grows
37. Split sibling-collection Cartesian joins

<br />

## Supported stacks

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client`, `supabase-js`, PlanetScale |
| Dialect packs | MySQL, SQLite |
| Runtimes & poolers | Node serverless and Vercel Fluid compute, Bun, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, Next.js caching |

<br />

## Repository layout

| File | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Audit and design workflow and rule list |
| [`skills/database-deslop/references/`](skills/database-deslop/references/) | Core reference guides and stack packs for each ORM, driver, dialect, and runtime |
| [`scripts/validate.mjs`](scripts/validate.mjs) | Repository, link, and guardrail validator with no external dependencies |
| [`tests/sql_fixtures.mjs`](tests/sql_fixtures.mjs) | Executable accept and reject SQL fixtures for Postgres, MySQL, and SQLite |

<br />

## Verification

Both scripts run in plain Node with no dependencies:

```sh
node scripts/validate.mjs
node tests/sql_fixtures.mjs
```

CI runs the live SQL fixtures against Postgres 14 and 18, MySQL 8.4, and SQLite.

<br />

## License

Maintained by reylosql. Released under the [MIT](LICENSE) License.
