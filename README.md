# database-deslop

[![skills.sh](https://skills.sh/b/reylosql/database-deslop)](https://skills.sh/reylosql/database-deslop)

An agent skill for auditing and designing SQL schemas, migrations and ORM layers across Postgres 14–18, MySQL 8+ and SQLite.

## Install

Install as a Claude Code plugin:

```sh
claude plugin marketplace add reylosql/database-deslop
claude plugin install database-deslop
```

Copy the skill directly with git and no Node.js runtime:

```sh
git clone https://github.com/reylosql/database-deslop.git
cp -r database-deslop/skills/database-deslop .agents/skills/database-deslop
```

Or install with the `skills` CLI:

```sh
npx skills add reylosql/database-deslop
```

## Usage

Ask your agent to review a diff, audit an existing codebase or design new tables:

```text
# PR or branch diff review
Audit the schema, migrations, and queries in this branch diff with database-deslop.

# Full codebase audit
Audit this codebase's database layer with database-deslop and prioritize confirmed defects.

# Schema design
Design the billing and webhook tables with database-deslop, including accept and reject SQL fixtures.
```

In audit mode, the agent inventories exact engine and ORM versions before judging code. It tags findings as `(confirmed)` or `(lead)` and skips `[design]` defaults on existing schemas. It gives the smallest native fix inside your current ORM first. In design mode, it pairs each invariant with accept and reject SQL fixtures.

## What it covers

Thirty-four rules span six pillars ordered by production impact across Postgres 14–18, MySQL 8+ and SQLite:

1. **Integrity, transactions & single source of truth.** Wrap multi-write units in transactions and disable production schema auto-sync. Replace derived columns, redundant flags and app-only invariants with SQL constraints.
2. **Security, multi-tenancy & raw SQL.** Parameterize raw-SQL entry points, enforce cross-tenant isolation with composite foreign keys and harden Postgres Row-Level Security policies and `SECURITY DEFINER` functions.
3. **Concurrency, scaling round trips & connections.** Fix lost updates, deadlock ordering and unbacked find-or-create helpers. Eliminate N+1 queries, Cartesian joins and write loops, plus open transactions spanning HTTP calls.
4. **Pending migrations & zero-downtime DDL.** Close ORM DSL blind spots with custom SQL migrations and inspect pending DDL for blocking rewrites. Build Postgres indexes and constraints without locking writes.
5. **Modeling, primitives & type soundness.** Enforce First Normal Form, pick sound polymorphism patterns and prefer database primitives over ORM hooks. Catch silent `BIGINT`, decimal and timestamp truncation at driver boundaries.
6. **Query planner, indexing & SQL semantics.** Keep predicates SARGable, paginate with keysets and index foreign keys. Avoid `NOT IN (NULL)`, `BETWEEN` and nullable-join correctness traps.

## Supported stacks

Audit checklists cover raw SQL and common ORMs across Postgres 14–18, MySQL 8+ and SQLite:

| Language | Libraries |
| --- | --- |
| TypeScript / JS | Prisma, Drizzle, TypeORM, Sequelize, MikroORM |
| Python | SQLAlchemy, Django ORM |
| Ruby / PHP | ActiveRecord, Eloquent |
| Java / .NET / Go | Hibernate/JPA, EF Core, GORM |

## Repository layout

Reference guides load on demand so the skill stays lightweight until a task enters that area:

| File | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Audit workflow, noise gate, design mode, and all 34 rule IDs |
| [`skills/database-deslop/references/modeling-and-primitives.md`](skills/database-deslop/references/modeling-and-primitives.md) | Worked SQL patterns for integrity, polymorphism, soft deletes, views, triggers, and RLS |
| [`skills/database-deslop/references/orm-and-round-trips.md`](skills/database-deslop/references/orm-and-round-trips.md) | Per-ORM audit checklists, concurrency fixes, single-statement SQL, and pooler hygiene |
| [`skills/database-deslop/references/migrations-and-ddl.md`](skills/database-deslop/references/migrations-and-ddl.md) | Custom SQL migrations, non-blocking DDL, backfill ordering, and expand-and-contract |
| [`skills/database-deslop/references/dialects-and-indexing.md`](skills/database-deslop/references/dialects-and-indexing.md) | Driver-boundary type traps, SARGability, keyset pagination, and read-only diagnostics |
| [`scripts/validate.py`](scripts/validate.py) | Zero-dependency repository and link validator |
| [`tests/sql_fixtures.py`](tests/sql_fixtures.py) | Executable accept and reject SQL fixtures for SQLite, Postgres, and MySQL |

Validation and live SQL fixture tests run on Python 3 stdlib and database CLIs with zero JavaScript dependencies:

```sh
python3 scripts/validate.py
python3 tests/sql_fixtures.py
```

## License

[MIT](LICENSE)
