# database-deslop

An agent skill that catches database bugs in TypeScript and SQL across Postgres 14–18, MySQL 8+, and SQLite. TypeScript compiles bugs like this without a warning:

```ts
// when tenantId is undefined, Drizzle drops the WHERE clause
// and deletes every tenant's invoices
await db
  .delete(invoices)
  .where(tenantId ? eq(invoices.tenantId, tenantId) : undefined);
```

It pairs seven database laws with on-demand stack packs: pure Markdown, zero runtime code.

## Install

Install with the Skills CLI:

```sh
npx skills add reylosql/database-deslop
```

Inside Claude Code, install from the marketplace:

```text
/plugin install database-deslop --marketplace reylosql/database-deslop
```

Or copy the skill directory straight into your repository:

```sh
npx degit reylosql/database-deslop/skills/database-deslop .agents/skills/database-deslop
```

## Usage

Ask your agent to apply the skill while writing queries, auditing a branch, or designing a schema:

| Mode | Example prompt |
| --- | --- |
| Write-time pre-flight | "Add a refund endpoint with a migration; run `database-deslop` pre-flight before finishing." |
| PR or branch audit | "Run a `database-deslop` audit on the diff against `main`." |
| Full codebase audit | "Audit our queries, schema, and migrations with `database-deslop`." |
| Schema design | "Design the multi-tenant billing tables using `database-deslop`." |

Audit reports enforce a counterexample gate. Proven bugs are marked `(confirmed)`, unverified hits stay `(lead)`, and clean code gets no invented nits.

Each audit ends with a Coverage ledger listing what ran, what was skipped, and what needs live database access. Add an optional `.deslop.md` at the repo root for deployment context like PgBouncer pooling or read replicas.

## The seven laws

Every rule in [`SKILL.md`](skills/database-deslop/SKILL.md) traces back to seven laws:

1. **Types are claims. Constraints are facts.**
2. **A transaction is not a lock.**
3. **If the callback returned before the query ran, the query wasn't in the transaction.**
4. **Passing `undefined` is not a filter.**
5. **Every migration runs against yesterday's rows and yesterday's code.**
6. **The dev database lies.**
7. **Three constant queries are fine. Queries proportional to N are a bug.**

Cross-engine patterns and failure modes live in [`references/core-patterns.md`](skills/database-deslop/references/core-patterns.md).

## Supported stacks

Stack packs load on demand based on the dependencies and configs in your repository:

| Layer | Supported |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query layers | Prisma, Drizzle, Kysely, Knex, TypeORM, Sequelize, MikroORM, Reylo |
| Drivers | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `node:sqlite`, `@libsql/client` |
| Runtimes & poolers | Node serverless, Cloudflare Workers & Hyperdrive, D1, Neon HTTP, PgBouncer, Next.js caching |

## Repository layout

All skill files, validators, and tests:

| Path | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Entrypoint: seven laws, three modes, and stack routing |
| [`skills/database-deslop/references/core-patterns.md`](skills/database-deslop/references/core-patterns.md) | Cross-engine patterns and failure modes |
| [`skills/database-deslop/references/engine/`](skills/database-deslop/references/engine/) | [`postgres.md`](skills/database-deslop/references/engine/postgres.md), [`mysql.md`](skills/database-deslop/references/engine/mysql.md), [`sqlite.md`](skills/database-deslop/references/engine/sqlite.md) |
| [`skills/database-deslop/references/orm/`](skills/database-deslop/references/orm/) | [`prisma.md`](skills/database-deslop/references/orm/prisma.md), [`drizzle.md`](skills/database-deslop/references/orm/drizzle.md), [`kysely-knex.md`](skills/database-deslop/references/orm/kysely-knex.md), [`typeorm-sequelize-mikro.md`](skills/database-deslop/references/orm/typeorm-sequelize-mikro.md), [`reylo.md`](skills/database-deslop/references/orm/reylo.md) |
| [`skills/database-deslop/references/driver/`](skills/database-deslop/references/driver/) | [`pg-postgresjs.md`](skills/database-deslop/references/driver/pg-postgresjs.md), [`mysql2.md`](skills/database-deslop/references/driver/mysql2.md), [`sqlite-drivers.md`](skills/database-deslop/references/driver/sqlite-drivers.md) |
| [`skills/database-deslop/references/runtime/runtimes.md`](skills/database-deslop/references/runtime/runtimes.md) | Serverless, Workers, Hyperdrive, D1, Neon HTTP, PgBouncer, and Next.js packs |
| [`scripts/validate.mjs`](scripts/validate.mjs) | Repository validator (links, frontmatter, and copy rules) |
| [`tests/sql_fixtures.mjs`](tests/sql_fixtures.mjs) | Live SQL fixture runner for Postgres, MySQL, and SQLite |

## Verification

Validation and tests run on zero-dependency Node:

```sh
node scripts/validate.mjs
node tests/sql_fixtures.mjs
```

CI runs the SQL fixtures against live Postgres 14 and 18, MySQL 8.4, and SQLite. The ORM, driver, and runtime packs are version-stamped references rather than live ORM integration tests.

## License

Maintained by `reylosql`. Released under the MIT License.
