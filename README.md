# database-deslop

Agent skill for auditing and designing SQL schemas, migrations and TypeScript ORM/driver layers across Postgres 14–18, MySQL 8+ and SQLite.

## Install

Install with the `skills` CLI:

```sh
npx skills add reylosql/database-deslop
```

Install inside Claude Code as a plugin:

```text
/plugin install database-deslop --marketplace reylosql/database-deslop
```

Or copy the skill folder directly with `degit`:

```sh
npx degit reylosql/database-deslop/skills/database-deslop .agents/skills/database-deslop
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

## Rules

Thirty-three rules across six pillars, ordered by production impact:

### 1. Integrity, transactions & single source of truth

- Wrap multi-write units in one transaction
- Disable schema auto-sync in production
- Replace derived columns and redundant state flags
- Stop copying mutable parent columns
- Enforce invariants in SQL, not only in app code
- Guard `CHECK` and `UNIQUE` against `NULL`

### 2. Security, multi-tenancy & raw SQL

- Parameterize every raw-SQL entry point
- Enforce co-tenancy with composite foreign keys
- Harden Postgres RLS, views and `SECURITY DEFINER` helpers

### 3. Concurrency, round trips & connections

- Prevent lost updates on read-modify-write paths
- Order multi-row locks and retry whole transactions
- Back find-or-create helpers with unique constraints
- Eliminate N+1 query loops
- Split multi-collection Cartesian joins
- Batch row-by-row write loops
- Keep external I/O out of database transactions
- Reuse pools, handle errors and set timeouts
- Push large-table filtering and aggregation into SQL

### 4. Pending migrations, dev parity & zero-downtime DDL

- Close ORM DSL blind spots with custom SQL migrations
- Catch destructive renames, lossy casts and blocking rewrites
- Build Postgres indexes and constraints without blocking writes
- Keep migrations immutable, mirror prod in dev and test upgrades

### 5. Modeling, primitives & type soundness

- Enforce First Normal Form
- Pick sound polymorphism patterns
- Declare foreign keys, join uniqueness and monotonic keys
- Fix broken uniqueness and retention on soft deletes
- Prefer database primitives over ORM hooks
- Prevent `BIGINT`, decimal, timestamp and encoding truncation
- Use sound dialect type and identifier defaults

### 6. Query planner, indexing & SQL semantics

- Keep predicates SARGable and escape `LIKE` wildcards
- Bound list queries and replace deep `OFFSET` with keysets
- Index foreign keys and check production stats before drops
- Avoid `NOT IN (NULL)`, `BETWEEN` and nullability traps

## Supported stacks

Audit checklists cover raw SQL and common TypeScript libraries across Postgres 14–18, MySQL 8+ and SQLite:

| Layer | Covered |
| --- | --- |
| Databases | Postgres 14–18, MySQL 8+, SQLite |
| ORMs & query builders | Prisma, Drizzle, Reylo, Kysely, Knex, TypeORM, Sequelize, MikroORM |
| Drivers & raw SQL | `pg`, `postgres.js`, `mysql2`, `better-sqlite3`, `@libsql/client` |

## Repository layout

Reference guides load on demand so the skill stays lightweight until a task enters that area:

| File | Contents |
| --- | --- |
| [`skills/database-deslop/SKILL.md`](skills/database-deslop/SKILL.md) | Audit workflow, noise gate, design mode and all 33 rule IDs |
| [`skills/database-deslop/references/modeling-and-primitives.md`](skills/database-deslop/references/modeling-and-primitives.md) | Worked SQL patterns for integrity, polymorphism, soft deletes, views, triggers and RLS |
| [`skills/database-deslop/references/orm-and-round-trips.md`](skills/database-deslop/references/orm-and-round-trips.md) | TypeScript ORM and driver audit checklists, concurrency fixes, single-statement SQL and pooler hygiene |
| [`skills/database-deslop/references/migrations-and-ddl.md`](skills/database-deslop/references/migrations-and-ddl.md) | Custom SQL migrations, prod-parity dev DBs, non-blocking DDL, backfill ordering and expand-and-contract |
| [`skills/database-deslop/references/dialects-and-indexing.md`](skills/database-deslop/references/dialects-and-indexing.md) | Driver-boundary type traps, SARGability, keyset pagination and read-only diagnostics |
| [`scripts/validate.py`](scripts/validate.py) | Zero-dependency repository and link validator |
| [`tests/sql_fixtures.py`](tests/sql_fixtures.py) | Executable accept and reject SQL fixtures for SQLite, Postgres and MySQL |

Validation and live SQL fixture tests run on Python 3 stdlib and database CLIs with zero JavaScript dependencies:

```sh
python3 scripts/validate.py
python3 tests/sql_fixtures.py
```

## License

[MIT](LICENSE)
