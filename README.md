<p align="center">
  <img src="assets/logo.png" width="160" alt="database-deslop logo" />
</p>

<h1 align="center">database-deslop</h1>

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
  <a href="#install">Install</a>
  <span>&nbsp;&nbsp;•&nbsp;&nbsp;</span>
  <a href="#rules">37 Rules</a>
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

Coding agents default to application-layer shortcuts instead of real SQL invariants. This skill teaches your agent to enforce them in the database:

- 🏛️ **Real relational modeling** — invariants in SQL, one fact in one place, sound polymorphism, deliberate `ON DELETE`, and native DB primitives
- 🛡️ **Zero-downtime DDL** — non-blocking Postgres indexes and constraints, pending-migration review, and prod-parity dev DBs
- 🔐 **Access and tenancy** — every id scoped to the session, tenants resolved by immutable ids, composite tenant FKs, and hardened RLS
- 🔒 **Concurrency** — guarded writes, safe retries, fenced queue claims, and side effects after commit
- 🎯 **Noise-gated audits** — `(confirmed)` vs `(lead)` findings with the smallest native in-stack fix
- 📦 **On-demand stack packs** — loads only the checklists for your ORM, driver, and runtime
- 🧪 **Live-tested SQL** — verified against Postgres 14 and 18, MySQL 8.4, and SQLite
- 📄 **Pure Markdown** — zero runtime code and zero scripts inside the skill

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

In audit mode, every table and migration a diff adds gets the full modeling standard, while existing schema gets only the defect rules. Findings are tagged `(confirmed)` or `(lead)`. It recommends the smallest native in-stack fix first and ends with a Coverage ledger. In design mode, it pairs each invariant with accept and reject SQL fixtures on a production-parity scratch database.

<br />

## Rules

Thirty-seven rules across five areas, starting with the schema:

### Schema & modeling

1. Enforce invariants in SQL, not in TypeScript or ORM hooks
2. Keep each fact in one place
3. Guard `CHECK` and `UNIQUE` against `NULL` and collation
4. Bind variant and owner columns with a `CHECK`
5. Choose every `ON DELETE` deliberately
6. Fix uniqueness and PII retention on soft deletes
7. Decode values losslessly at the driver boundary
8. Enforce First Normal Form
9. Declare join uniqueness and monotonic keys
10. Prefer database primitives over ORM hooks
11. Use sound dialect types and `snake_case` names

### Migrations & DDL

12. Author missing primitives in custom SQL migrations
13. Read every pending migration's SQL
14. Build indexes and constraints without blocking writes
15. Change schema only through versioned, immutable migrations
16. Test against production's engine

### Access & tenancy

17. Authorize every id a request names
18. Resolve tenants from immutable ids
19. Never let a missing value widen a query
20. Parameterize every raw-SQL entry point
21. Enforce co-tenancy with composite FKs
22. Harden Postgres RLS, views, and `SECURITY DEFINER`

### Transactions & concurrency

23. Run each unit of work in one transaction on one connection
24. Guard state changes in the write itself
25. Re-check guards inside the writing transaction
26. Serialize set invariants and quotas
27. Back find-or-create with unique constraints
28. Retry only what is safe to retry
29. Claim queue work atomically and fence leases
30. Keep side effects after the durable write
31. Share pools, handle errors, and set timeouts

### Queries & scale

32. Avoid `NOT IN (NULL)`, `BETWEEN`, and nullability traps
33. Keep predicates SARGable and escape `LIKE` wildcards
34. Bound every list and page by keyset
35. Index foreign keys and check prod stats before drops
36. Keep round trips constant as data grows
37. Split sibling-collection Cartesian joins

<br />

## Supported stacks

Stack-specific checklists load on demand based on the dependencies and configs in your repository:

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client`, `supabase-js`, PlanetScale |
| Dialect packs | MySQL, SQLite |
| Runtimes & poolers | Node serverless and Vercel Fluid compute, Bun, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, Next.js caching |

<br />

## Repository layout

Core references and stack packs stay out of context until a task enters that area:

| File | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Audit workflow, noise gate, design mode, and all 37 rules |
| [`skills/database-deslop/references/modeling-and-primitives.md`](skills/database-deslop/references/modeling-and-primitives.md) | Invariants, single source of truth, polymorphism, `ON DELETE`, soft deletes, keys, and DB primitives |
| [`skills/database-deslop/references/migrations-and-ddl.md`](skills/database-deslop/references/migrations-and-ddl.md) | Custom SQL migrations, how each tool wraps transactions, pending DDL review, non-blocking DDL, and prod-parity dev DBs |
| [`skills/database-deslop/references/access-and-tenancy.md`](skills/database-deslop/references/access-and-tenancy.md) | By-id authorization, tenant identity, filters that widen, raw SQL, composite tenant FKs, and RLS |
| [`skills/database-deslop/references/transactions-and-concurrency.md`](skills/database-deslop/references/transactions-and-concurrency.md) | Transaction scope, guarded writes, quotas, upserts, retries, queues, side effects, and pools |
| [`skills/database-deslop/references/dialects-and-indexing.md`](skills/database-deslop/references/dialects-and-indexing.md) | Driver-boundary decoding, SQL traps, SARGability, keyset pagination, and read-only diagnostics |
| [`skills/database-deslop/references/orm-and-round-trips.md`](skills/database-deslop/references/orm-and-round-trips.md) | N+1, write loops, Cartesian joins, and single-statement SQL replacements |
| [`skills/database-deslop/references/orm/`](skills/database-deslop/references/orm/) | Per-ORM packs: [`prisma.md`](skills/database-deslop/references/orm/prisma.md), [`drizzle.md`](skills/database-deslop/references/orm/drizzle.md), [`kysely.md`](skills/database-deslop/references/orm/kysely.md), [`knex.md`](skills/database-deslop/references/orm/knex.md), [`typeorm.md`](skills/database-deslop/references/orm/typeorm.md), [`sequelize.md`](skills/database-deslop/references/orm/sequelize.md), [`mikro-orm.md`](skills/database-deslop/references/orm/mikro-orm.md), and [`reylo.md`](skills/database-deslop/references/orm/reylo.md) |
| [`skills/database-deslop/references/driver/`](skills/database-deslop/references/driver/) | Per-driver packs: [`pg.md`](skills/database-deslop/references/driver/pg.md), [`postgres-js.md`](skills/database-deslop/references/driver/postgres-js.md), [`mysql2.md`](skills/database-deslop/references/driver/mysql2.md), [`better-sqlite3.md`](skills/database-deslop/references/driver/better-sqlite3.md), [`node-sqlite.md`](skills/database-deslop/references/driver/node-sqlite.md), [`libsql.md`](skills/database-deslop/references/driver/libsql.md), [`supabase-js.md`](skills/database-deslop/references/driver/supabase-js.md), and [`planetscale.md`](skills/database-deslop/references/driver/planetscale.md) |
| [`skills/database-deslop/references/dialect/`](skills/database-deslop/references/dialect/) | Dialect packs: [`mysql.md`](skills/database-deslop/references/dialect/mysql.md) and [`sqlite.md`](skills/database-deslop/references/dialect/sqlite.md) |
| [`skills/database-deslop/references/runtime/runtimes.md`](skills/database-deslop/references/runtime/runtimes.md) | Serverless and Fluid compute pools, Bun, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, and Next.js caching |
| [`scripts/validate.mjs`](scripts/validate.mjs) | Zero-dependency repository, link, and guardrail validator |
| [`tests/sql_fixtures.mjs`](tests/sql_fixtures.mjs) | Executable accept and reject SQL fixtures for Postgres, MySQL, and SQLite |

<br />

## Verification

Validation and live SQL fixture tests run on zero-dependency Node:

```sh
node scripts/validate.mjs
node tests/sql_fixtures.mjs
```

CI runs the live SQL fixtures against Postgres 14 and 18, MySQL 8.4, and SQLite.

<br />

## License

Maintained by reylosql. Released under the [MIT](LICENSE) License.
