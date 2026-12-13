# Migrations, DDL Safety & Dev/CI Parity

Migration authoring, pending-DDL review, non-blocking Postgres DDL, and dev/test fidelity (Rules 12–16) across Postgres 14–18. MySQL and SQLite migration traps are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md). **Audit DDL locking and safety on pending migrations only**: applied migrations are immutable, so judge modeling on the resulting schema.

## Contents

1. [Closing ORM DSL blind spots (#12)](#1-closing-orm-dsl-blind-spots-12)
2. [How each tool wraps migrations in transactions](#2-how-each-tool-wraps-migrations-in-transactions)
3. [Reviewing pending DDL (#13)](#3-reviewing-pending-ddl-13)
4. [Zero-downtime Postgres DDL (#14)](#4-zero-downtime-postgres-ddl-14)
5. [Expand-and-contract rollouts (#14)](#5-expand-and-contract-rollouts-14)
6. [Versioned, immutable migrations (#15)](#6-versioned-immutable-migrations-15)
7. [Prod-parity dev DBs and upgrade tests (#16)](#7-prod-parity-dev-dbs-and-upgrade-tests-16)

## 1. Closing ORM DSL blind spots (#12)

ORM schema languages (`schema.prisma`, Drizzle `schema.ts`, TypeORM entities) often cannot declare `CHECK` constraints, partial or expression indexes, generated columns, exclusion constraints, domains, views, triggers, RLS policies, or SQLite `STRICT` tables. An agent that cannot express the invariant in the DSL tends to drop it. Write it in a custom SQL migration instead:

| Tool | `CHECK` / partial unique index | Generated column | Views / triggers / RLS |
| --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` | Custom SQL migration; omit from writes (`@default(dbgenerated(...))` can break `db pull`) | Custom SQL migration (the `views` preview is read-only) |
| **Drizzle Kit** | Native `check()` and `.where(...)` on Postgres/SQLite; custom SQL via `drizzle-kit generate --custom` | Native `.generatedAlwaysAs(...)` | Custom SQL via `--custom` |
| **Knex / Kysely** | `knex.schema.raw(...)` / `` sql`...`.execute(db) `` in migration files | Raw SQL; declare `GeneratedAlways<T>` in Kysely | Raw SQL in migration |
| **TypeORM** | `@Check(...)` / `@Index({ where: ... })` or `queryRunner.query(...)` | `@Column({ generatedType: 'STORED', asExpression: ... })` | `queryRunner.query(...)` |
| **Sequelize / MikroORM** | `queryInterface.sequelize.query(...)` / `this.addSql(...)` | Raw SQL; mark attribute read-only | Raw SQL in migration |
| **SQL-first** (Reylo Migrate, Atlas, dbmate, Goose, raw `.sql`) | Native SQL | Native SQL | Native SQL |

Running `db pull` alone drops nothing from a live database, but a later schema push, generated migration, or test database rebuilt from the truncated DSL silently omits SQL-only objects. Diff every generated migration before applying it.

- **Find:** A diff that adds a status, amount, or range column with no `CHECK`; a soft-delete column with a plain unique; a TypeScript comment like `// must be one of` beside a column the DSL can't constrain.

## 2. How each tool wraps migrations in transactions

Whether a pending migration is atomic, and whether it can run `CREATE INDEX CONCURRENTLY`, depends on the runner:

| Tool | Transaction scope on Postgres | `CONCURRENTLY` |
| --- | --- | --- |
| **Prisma `migrate deploy`** | Current engines split each `migration.sql` and run every statement separately, so a migration is **not atomic**: a failure mid-file leaves it half-applied (recover with `prisma migrate resolve`). Older engines sent the file as one simple-protocol script, which is an implicit transaction only when it holds several statements | Works as the only statement in its own migration file |
| **Drizzle `migrate()`** | One transaction around **all** pending migrations, not one per file (on SQLite, one deferred `BEGIN`, so `PRAGMA foreign_keys` and `journal_mode` lines in a file do nothing) | Fails inside the migrator. Some repos end the transaction mid-file with `COMMIT;` and a statement breakpoint; everything after it is non-atomic and must be idempotent. Otherwise run it as a separate step |
| **Kysely `Migrator`** | One transaction around **all** pending migrations on Postgres and MSSQL; none on SQLite and MySQL | Set `disableTransactions`, or run a separate step |
| **Knex** | One transaction around **all** pending migrations, unless any file opts out, which switches the batch to one per file | `export const config = { transaction: false }` |
| **Sequelize** (sequelize-cli, umzug) | None: `up()` runs in autocommit unless the file wraps itself in `queryInterface.sequelize.transaction` | Works in any file that doesn't open a transaction |
| **TypeORM** | `migrationsTransactionMode: 'all'` by default | Set `transaction = false` on the class **and** mode `'each'` or `'none'` |
| **MikroORM** 6 | One transaction around **all** pending migrations (`allOrNothing: true`); one per migration with `allOrNothing: false` | `isTransactional(): false`, which runs on another connection outside the batch; keep it alone in its release |
| **Reylo Migrate** | One transaction per file with its history row; a lock wait is capped at 500 ms and the migration reruns | Generated automatically: indexes build `concurrently` and constraints split into `not valid` + `validate` files; `--blocking` overrides |
| **dbmate / Goose** | One transaction per file | `-- migrate:no-transaction`, `-- +goose NO TRANSACTION` |
| **A custom runner** (`migrate.mjs`, upgrade commands) | Read the script: per file or per batch, whether data steps run outside the transaction, whether it sets `lock_timeout`, whether a `catch` maps "already exists" errors (`42P07`, `42710`) to "applied" (silently skipping the rest of the file), and whether two deploys can run it at once (take `pg_advisory_lock` around the sequence) | Whatever the script does |

Confirm the runner before applying a row: many repos keep `drizzle-kit` or `prisma` for generating migrations and apply them with their own script.

## 3. Reviewing pending DDL (#13)

Decide which migrations are pending first. With database access, compare the migration table (`_prisma_migrations`, `__drizzle_migrations`, `kysely_migration`, `supabase_migrations.schema_migrations`) with the files. Migrations applied by hand before merge (a SQL editor, an MCP apply) may be recorded under another version or not at all, and future-dated filenames reorder every later migration. Without it, files the diff adds are pending, and everything on a branch that deploys on merge is applied. State the method.

Then read the raw SQL of every pending migration:

- **Silent `DROP` + `ADD` on a rename.** Diff tools often emit `DROP COLUMN` + `ADD COLUMN` when a column is renamed (especially alongside a type or nullability change), destroying its values. Rewrite as `ALTER TABLE ... RENAME COLUMN old TO new`.
- **Silent lossy casts.** Narrowing `timestamptz` to `date` or `numeric(10,2)` to `numeric(10,0)` drops precision silently. Narrowing `bigint` to `integer` errors on out-of-range rows and fails mid-deploy.
- **Unexpected full-table rewrites.** On large live tables, flag operations that rewrite the heap under `ACCESS EXCLUSIVE`: incompatible type changes (`integer` → `bigint`), volatile defaults on existing rows, **adding a `STORED` generated column** (use `VIRTUAL` `[PG18+]` when unindexed, or expand-and-contract), and `timestamp(3)` → `timestamptz(3)`.
- **Invalid `IF NOT EXISTS` forms.** `ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS`, `CREATE POLICY IF NOT EXISTS`, and `CREATE TYPE IF NOT EXISTS` fail with `42601`. Wrap them in a `DO` block that checks `pg_constraint`, `pg_policies`, or `pg_type`:

```sql
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'orders_total_nonnegative'
      and conrelid = 'orders'::regclass
  ) then
    alter table orders
      add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
  end if;
end $$;
```

- **Same-transaction enum values.** Using a value added by `ALTER TYPE ... ADD VALUE` in the same transaction fails with `55P04`; commit enum additions in their own migration.
- **Backfills that restate an app rule.** Diff a backfill's `WHERE` against the code predicate it mirrors (the same status set, the same "executed" test). A drifted backfill writes wrong state once and for good.
- **New derived rows with no backfill.** A migration that introduces a registry or projection for a state (a filed record, a ledger entry, a denormalized flag) must backfill rows already in that state, or the PR must give them a path to it. Event handlers are not the only writers that matter.
- **Dependent views and partitioning.** Retyping a column a view reads fails unless the migration drops and recreates the view. Postgres cannot partition an existing table in place; plan a copy and cutover rather than accepting a generated `DROP TABLE` + `CREATE TABLE`.

- **Clear:** State an applied migration left behind is still auditable as a lead: an `INVALID` index from a failed concurrent build (`select indexrelid::regclass from pg_index where not indisvalid`) or a `NOT VALID` constraint never validated (`select conname from pg_constraint where not convalidated`).

## 4. Zero-downtime Postgres DDL (#14)

### Non-blocking indexes (`CONCURRENTLY`)

On new or offline tables, plain `CREATE INDEX` is fine. On large live tables, it holds a `SHARE` lock that blocks writes until complete; build `CONCURRENTLY` outside a transaction block ([§2](#2-how-each-tool-wraps-migrations-in-transactions) has each tool's opt-out):

```sql
-- Run outside BEGIN ... COMMIT
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

A failed concurrent build leaves an `INVALID` index behind, and `CREATE INDEX CONCURRENTLY IF NOT EXISTS` then skips rebuilding it, leaving it invalid forever. Drop and rebuild explicitly:

```sql
drop index concurrently if exists orders_customer_created_idx;
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

- **Clear:** `IF NOT EXISTS` is safe when the same migration first finds indexes with `pg_index.indisvalid = false` and drops or renames them. `SET lock_timeout = 0` around `CREATE` or `DROP INDEX CONCURRENTLY` is deliberate: the build waits out older transactions, and a lock timeout would abort it.

### Non-blocking `CHECK`, `NOT NULL`, and `FOREIGN KEY` constraints

Know the real lock levels before choosing a rollout:

- `ADD CONSTRAINT ... CHECK (...) NOT VALID`: brief `ACCESS EXCLUSIVE` metadata lock (no table scan).
- `ADD CONSTRAINT ... FOREIGN KEY (...) NOT VALID`: brief `SHARE ROW EXCLUSIVE` lock on **both** tables (blocks writes, not reads; no scan).
- `VALIDATE CONSTRAINT`: `SHARE UPDATE EXCLUSIVE` lock (scans rows while allowing reads and writes).

Safe sequence for a tightening constraint on a large live table:

1. Deploy writers that no longer produce violating rows.
2. Backfill existing violations in committed batches **outside the DDL transaction**, using a real derivable repair (never invent or zero out financial or domain values).
3. Add the constraint `NOT VALID` with a short `lock_timeout`.
4. Re-run the violation query and repair stragglers that slipped in before step 3. (For a `CHECK`, unrelated updates to a still-violating row fail until it is repaired; `NOT VALID` FKs are not re-checked on unrelated-column updates.)
5. Run `VALIDATE CONSTRAINT`.

```sql
-- Migration 1: register constraint without scanning existing rows
begin;
set local lock_timeout = '2s';
alter table orders
  add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
commit;
```

After repairing stragglers outside the transaction, validate in a separate migration:

```sql
-- Migration 2: scan existing rows while allowing concurrent reads and writes
alter table orders
  validate constraint orders_total_nonnegative;
```

Adding `NOT NULL` without a full `ACCESS EXCLUSIVE` scan:

- On `[PG12–17]`, add and validate `CHECK (col IS NOT NULL) NOT VALID`, then `ALTER COLUMN col SET NOT NULL` (Postgres proves it from the validated check without scanning) and drop the redundant check.
- On `[PG18+]`, `ADD CONSTRAINT ... NOT NULL col NOT VALID` + `VALIDATE CONSTRAINT` works directly.

### Lock queues and `timestamp` → `timestamptz`

- **Set `lock_timeout` on blocking DDL.** An `ALTER TABLE` waiting behind a long query queues ahead of every later conflicting request and stalls traffic. Put `SET LOCAL lock_timeout = '2s'` inside `BEGIN ... COMMIT` (under autocommit, `SET LOCAL` expires before the `ALTER` runs) and retry on timeout.
- **Alter one large live table per transaction.** Taking high locks on several tables in one transaction risks deadlocks against queries touching them in reverse order.
- **UTC `timestamp` → `timestamptz` without a heap rewrite** is valid **only** if existing values are UTC. Use plain `timestamptz` or `timestamptz(6)` (not `timestamptz(3)`, which forces a rewrite); indexes on the column are still rebuilt under `ACCESS EXCLUSIVE`:

```sql
begin;
set local lock_timeout = '2s';
set local time zone 'UTC';
alter table users alter column created_at type timestamptz;
alter table users alter column updated_at type timestamptz;
commit;
```

SQLite has no concurrent index build: `CREATE INDEX` holds the write lock for the whole build. That is fine when migrations run before the app starts; otherwise schedule large builds.

- **Find:** In pending migrations on existing tables with more than trivial rows: `create index` without `concurrently`, `add constraint` without `not valid`, `alter column ... type`, `set not null`, four or more tables locked in one transaction with no `lock_timeout`, and backfill `update`s in the same file as DDL.
- **Clear:** Lookup and config tables (tenants × a constant) are small. An `UPDATE` that repairs rows for a `CHECK` added in the same file is required ordering.

## 5. Expand-and-contract rollouts (#14)

Old application releases keep serving while migrations deploy. Never drop a column, narrow a type, or tighten a constraint while running containers still read or write the old shape.

- **Retyping or replacing a live mutable column:**
  1. **Expand:** add the new nullable column.
  2. **Synchronize writes:** deploy writers that populate both columns (or a temporary sync trigger) so live traffic cannot overwrite backfilled values.
  3. **Drain old writers:** wait until every old-version container has drained before backfilling.
  4. **Backfill in batches:** copy history in small committed chunks outside DDL transactions, guarding against clobbering fresher writes (`WHERE new_col IS NULL`).
  5. **Verify parity:** confirm zero mismatches between the columns.
  6. **Switch reads and retire old writers.**
  7. **Contract:** drop the old column in a later deploy once no running code references it.
- **Enum skew between code and database:** a release that adds an enum value ships it in the application before the migration adds it to the database. A query listing every value (`In(Object.values(Status))`, `= ANY($1::status[])`) fails with `22P02` in between, and on a rolling deploy the old code reads rows holding the new value. Add the value one release before its first writer, compare via `::text` where the list comes from the app enum, and make exhaustive switches default safely.
- **Evolving a live JSON Schema or enum `CHECK`:** widen the `CHECK` first (accept v1 and v2), deploy readers that accept both, switch writers to v2 and backfill v1 rows, then tighten the `CHECK` to v2 in a later migration.

A backfill run at container start (`migrate && start`) is a snapshot: the old release keeps writing until cutover, so a backfill keyed on state the old code still changes needs a re-run after cutover or a guard in the new code.

- **Find:** A pending `DROP COLUMN`, `RENAME COLUMN`, or narrowing `ALTER ... TYPE` on a column the previous release still reads, including implicitly through an ORM that selects every mapped column (Sequelize, TypeORM entities, Prisma models).

## 6. Versioned, immutable migrations (#15)

Runtime schema auto-sync and destructive push can drop columns, rebuild tables under locks, or race across replicas. Flag any of these against shared or production databases:

- TypeORM `synchronize: true`
- Sequelize `sequelize.sync({ alter: true })` / `{ force: true }`
- MikroORM `orm.schema.updateSchema()` at runtime
- `prisma db push`, `drizzle-kit push`, `reylo db push` in deploy scripts or CI targeting shared databases

Workflow invariants:

- **Never edit an applied migration.** Write a new forward migration.
- **Keep cluster-wide provisioning out of schema migrations.** `ALTER SYSTEM`, `CREATE DATABASE`, and cross-database writes break ephemeral CI replays; keep role creation in bootstrap scripts when RLS policies name roles.
- **Run migrations over a direct, unpooled connection** when they rely on session settings or advisory locks; most runners hold a session advisory lock.
- **Guard destructive commands by target identity and privilege, not `CI`.** Resetting a CI database is normal; block `db push --accept-data-loss`, `reset`, and `wipe` against staging and production by role and explicit environment checks.

- **Find:** `synchronize:`, `.sync(`, `updateSchema(`, `db push`, `drizzle-kit push` in app code, Dockerfiles, CI workflows, and `package.json` scripts.
- **Clear:** Push commands scoped to local or ephemeral CI databases.

## 7. Prod-parity dev DBs and upgrade tests (#16)

Testing against a mismatched database lets dialect bugs, missing constraints, and locking regressions through:

- **Match engine and major version.** SQLite in tests against Postgres or MySQL in production differs in type enforcement, null semantics, locking, DDL transactions, and syntax. So does a major-version drift (Postgres 14 locally, 18 in prod).
- **Match extensions, settings, and roles:** `pg_jsonschema`, `pg_trgm`, `btree_gist`, `pgcrypto`, collation, `TimeZone`, MySQL `sql_mode`, and the non-superuser RLS role.
- **Do not judge plans or lock times from a 10-row seed.** Keep a realistic seed or sanitized clone for index and lock work.
- **Replay migrations over realistic legacy rows:** `previous_schema + legacy rows → pending migrations → new_schema`, with one accept and one reject write per claimed invariant. Dry-run against a database branch or staging clone where that infrastructure exists, never pulling unmasked production PII into untrusted PR runs.

Read-only pre-checks before tightening a live constraint:

```sql
-- Rows violating a planned CHECK constraint
select id from orders where not (total_cents >= 0) limit 20;

-- Orphaned child rows before adding a FOREIGN KEY
select c.id
from comments c
where c.post_id is not null
  and not exists (select 1 from posts p where p.id = c.post_id)
limit 20;
```

- **Clear:** A mocked-database unit tier is fine beside a real-engine integration tier. It is a defect only when logic that depends on a constraint (a unique violation mapped to a 409, a `CHECK` rejecting bad input) is tested only under a mock that doesn't enforce it.
