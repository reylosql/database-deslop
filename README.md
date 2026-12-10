# database-deslop

Pure-Markdown agent skill for auditing and designing SQL schemas, migrations, and TypeScript database layers. Covers Postgres 14–18, MySQL 8+, and SQLite with zero runtime code.

## Install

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

In audit mode, the agent tags findings as `(confirmed)` or `(lead)` and skips `[design]` defaults on existing schemas. It recommends the smallest native in-stack fix first and ends with a Coverage ledger. In design mode, it pairs each invariant with accept and reject SQL fixtures on a production-parity scratch database.

## Rules

Thirty-three rules, ordered by production impact:

### Integrity & transactions

1. Wrap multi-write units in a transaction
2. Disable schema auto-sync in production
3. Replace derived columns and redundant flags
4. Don't copy mutable parent columns
5. Enforce invariants in SQL, not just TypeScript
6. Guard `CHECK` and `UNIQUE` against `NULL`

### Security & multi-tenancy

7. Parameterize every raw-SQL entry point
8. Enforce multi-tenancy with composite FKs
9. Harden Postgres RLS, views, and `SECURITY DEFINER`

### Concurrency, round trips, & connections

10. Prevent lost updates on read-modify-write
11. Order multi-row locks and retry whole transactions
12. Back find-or-create with unique constraints
13. Eliminate N+1 query loops
14. Split multi-collection Cartesian joins
15. Batch row-by-row write loops
16. Keep external I/O out of transactions
17. Share pools, handle errors, and set timeouts
18. Filter, sort, and aggregate in SQL

### Migrations, dev parity, & DDL

19. Add missing SQL primitives via custom migrations
20. Audit pending DDL for renames, casts, and rewrites
21. Build Postgres indexes and constraints non-blockingly
22. Keep migrations immutable and mirror prod in dev

### Modeling, primitives, & types

23. Enforce First Normal Form
24. Use sound polymorphism patterns
25. Declare real FKs, join uniqueness, and monotonic keys
26. Fix uniqueness and PII retention on soft deletes
27. Prefer database primitives over ORM hooks
28. Prevent `BIGINT`, decimal, and timestamp truncation
29. Use sound dialect types and `snake_case` names

### Indexing & SQL queries

30. Keep predicates SARGable and escape `LIKE` wildcards
31. Bound list queries and use keyset pagination
32. Index foreign keys and check prod stats before drops
33. Avoid `NOT IN (NULL)`, `BETWEEN`, and nullability traps

## Supported stacks

Stack-specific checklists load on demand based on the dependencies and configs in your repository:

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client` |
| Runtimes & poolers | Node serverless, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, Next.js caching |

## Repository layout

Core references and stack packs stay out of context until a task enters that area:

| File | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Audit workflow, noise gate, design mode, and all 33 rules |
| [`skills/database-deslop/references/modeling-and-primitives.md`](skills/database-deslop/references/modeling-and-primitives.md) | Worked SQL patterns for integrity, polymorphism, soft deletes, views, triggers, and RLS |
| [`skills/database-deslop/references/orm-and-round-trips.md`](skills/database-deslop/references/orm-and-round-trips.md) | ORM and driver audit checklists, concurrency fixes, single-statement SQL, and pooler hygiene |
| [`skills/database-deslop/references/migrations-and-ddl.md`](skills/database-deslop/references/migrations-and-ddl.md) | Custom SQL migrations, prod-parity dev DBs, non-blocking DDL, backfill ordering, and expand-and-contract |
| [`skills/database-deslop/references/dialects-and-indexing.md`](skills/database-deslop/references/dialects-and-indexing.md) | Driver-boundary type traps, SARGability, keyset pagination, and read-only diagnostics |
| [`skills/database-deslop/references/orm/`](skills/database-deslop/references/orm/) | Per-ORM packs: [`prisma.md`](skills/database-deslop/references/orm/prisma.md), [`drizzle.md`](skills/database-deslop/references/orm/drizzle.md), [`kysely-knex.md`](skills/database-deslop/references/orm/kysely-knex.md), [`typeorm-sequelize-mikro.md`](skills/database-deslop/references/orm/typeorm-sequelize-mikro.md), and [`reylo.md`](skills/database-deslop/references/orm/reylo.md) |
| [`skills/database-deslop/references/driver/`](skills/database-deslop/references/driver/) | Per-driver packs: [`pg-postgresjs.md`](skills/database-deslop/references/driver/pg-postgresjs.md), [`mysql2.md`](skills/database-deslop/references/driver/mysql2.md), and [`sqlite-drivers.md`](skills/database-deslop/references/driver/sqlite-drivers.md) |
| [`skills/database-deslop/references/runtime/runtimes.md`](skills/database-deslop/references/runtime/runtimes.md) | Serverless pools, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, and Next.js caching |
| [`scripts/validate.mjs`](scripts/validate.mjs) | Zero-dependency repository, link, and guardrail validator |
| [`tests/sql_fixtures.mjs`](tests/sql_fixtures.mjs) | Executable accept and reject SQL fixtures for Postgres, MySQL, and SQLite |

## Verification

Validation and live SQL fixture tests run on zero-dependency Node:

```sh
node scripts/validate.mjs
node tests/sql_fixtures.mjs
```

CI runs the live SQL fixtures against Postgres 14 and 18, MySQL 8.4, and SQLite.

## License

Maintained by reylosql. Released under the [MIT](LICENSE) License.
