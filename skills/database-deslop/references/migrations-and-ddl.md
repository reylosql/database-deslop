# Migrations, DDL Safety & Dev/CI Parity

A migration can be correct and still take a site down, by holding a lock too long or by dropping a column that running code still reads. This guide covers writing migrations, reviewing pending ones, running DDL against Postgres tables that are in use, and testing against a database that matches production (Rules 12–16). MySQL and SQLite traps are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

For Rails, the [`strong_migrations`](https://github.com/ankane/strong_migrations) README and GitLab's ["Avoiding downtime in migrations"](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/) cover the same ground, and both are worth reading whole.

## Contents

1. [Custom SQL migrations (#12)](#1-custom-sql-migrations-12)
2. [How each tool runs migrations](#2-how-each-tool-runs-migrations)
3. [Reviewing pending DDL (#13)](#3-reviewing-pending-ddl-13)
4. [DDL on live Postgres tables (#14)](#4-ddl-on-live-postgres-tables-14)
5. [Expand and contract (#14)](#5-expand-and-contract-14)
6. [Versioned migrations (#15)](#6-versioned-migrations-15)
7. [Testing against production's engine (#16)](#7-testing-against-productions-engine-16)

## 1. Custom SQL migrations (#12)

ORM schema languages, such as `schema.prisma`, Drizzle's `schema.ts` and TypeORM's entities, often can't declare `CHECK` constraints, partial or expression indexes, generated columns, exclusion constraints, domains, views, triggers, RLS policies or SQLite's `STRICT` tables. An agent that can't express an invariant in the schema language tends to drop it. Write it in a custom SQL migration instead:

| Tool | `CHECK` / partial unique index | Generated column | Views, triggers, RLS |
| --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` | Custom SQL migration, and leave the column out of writes; `@default(dbgenerated(...))` can break `db pull` | Custom SQL migration; the `views` preview is read-only |
| **Drizzle Kit** | `check()`, and `.where(...)` for a partial index on Postgres and SQLite; otherwise custom SQL via `drizzle-kit generate --custom` | `.generatedAlwaysAs(...)` | `pgView`, `pgPolicy` and `.enableRLS()` on Postgres; triggers via `--custom` |
| **Knex / Kysely** | `knex.schema.raw(...)` or `` sql`...`.execute(db) `` in a migration | Raw SQL; declare it `GeneratedAlways<T>` in Kysely | Raw SQL in a migration |
| **TypeORM** | `@Check(...)`, `@Index({ where: ... })` or `queryRunner.query(...)` | `@Column({ generatedType: 'STORED', asExpression: ... })` | `queryRunner.query(...)` |
| **Sequelize** | `queryInterface.sequelize.query(...)` | Raw SQL; mark the attribute read-only | Raw SQL in a migration |
| **MikroORM** | `@Check(...)`, or `this.addSql(...)` in a migration | `@Property({ generated: ... })` | `this.addSql(...)` in a migration |
| **SQL-first** (Reylo Migrate, Atlas, dbmate, Goose, plain `.sql`) | SQL | SQL | SQL |

Running `db pull` drops nothing from a live database. But a later schema push, a generated migration, or a test database rebuilt from the schema language leaves out every object that exists only in SQL, without a warning. Diff every generated migration before applying it.

- **Find:** a diff that adds a status, amount or range column with no `CHECK`; a soft-delete column beside a plain unique constraint; a comment such as `// must be one of` beside a column the schema language can't constrain.

## 2. How each tool runs migrations

Whether a pending migration is atomic, and whether it can run `CREATE INDEX CONCURRENTLY`, depends on the tool that runs it:

| Tool | Transaction scope on Postgres | `CONCURRENTLY` |
| --- | --- | --- |
| **Prisma `migrate deploy`** | Not atomic: each statement runs separately (see below) | Works as the only statement in its migration file |
| **Drizzle `migrate()`** | One transaction around all pending migrations, not one per file | Fails inside the migrator (see below) |
| **Kysely `Migrator`** | One transaction around all pending migrations on Postgres and MSSQL; none on SQLite and MySQL | Set `disableTransactions`, or run it as a separate step |
| **Knex** | One transaction around all pending migrations, unless any file opts out, which switches the batch to one per file | `export const config = { transaction: false }` |
| **Sequelize** (sequelize-cli, umzug) | None: `up()` runs in autocommit unless the file opens its own transaction | Works in any file that doesn't open a transaction |
| **TypeORM** | `migrationsTransactionMode: 'all'` by default | Set `transaction = false` on the class, and the mode to `'each'` or `'none'` |
| **MikroORM** | One transaction around all pending migrations (`allOrNothing: true`); one per migration with `allOrNothing: false` | `isTransactional(): false`, which runs outside the batch on another connection; keep it alone in its release |
| **Reylo Migrate** | One transaction per file, with its history row; a lock wait is capped at 500 ms, and the migration reruns | Generated: indexes build `concurrently`, and constraints split into `not valid` and `validate` files; `--blocking` overrides |
| **dbmate / Goose** | One transaction per file | `-- migrate:up transaction:false` in dbmate, `-- +goose NO TRANSACTION` in Goose |
| **A custom runner** | Read the script (see below) | Whatever the script does |

Current Prisma versions split each `migration.sql` into statements and run them one at a time, so a failure halfway through leaves the migration half applied; recover with `prisma migrate resolve`. When Prisma's SQL parser can't read a file, and in older versions always, the whole file goes as one simple-protocol script, which Postgres runs as one implicit transaction when it holds several statements.

On SQLite, Drizzle's migrator opens one deferred `BEGIN` for the batch, so a `PRAGMA foreign_keys` line in a migration does nothing, and `PRAGMA journal_mode = wal` fails the batch. On Postgres, some repositories end the migrator's transaction partway through a file with `COMMIT;` and a statement breakpoint so that `CONCURRENTLY` can run. Everything after that line runs outside any transaction and has to be safe to run twice.

Many repositories generate migrations with `drizzle-kit` or `prisma` and apply them with a script of their own, such as a `migrate.mjs` or an upgrade command. Confirm which tool applies them before relying on the table. For a custom runner, read the script and note whether it uses one transaction per file or per batch, whether data steps run outside the transaction, and whether it sets `lock_timeout`. Check whether a `catch` records a file as applied when it sees an "already exists" error (`42P07`, `42710`), which skips the rest of that file without a trace, and whether two deploys can run it at once; take `pg_advisory_lock` around the whole sequence.

## 3. Reviewing pending DDL (#13)

First decide which migrations are pending. With database access, compare the migration table (`_prisma_migrations`, `__drizzle_migrations`, `kysely_migration`, `supabase_migrations.schema_migrations`) with the files. Migrations applied by hand before merge, from a SQL editor or an MCP tool, may be recorded under another version or not at all, and a filename dated in the future reorders every migration after it. Without database access, the files a diff adds are pending, and a branch that deploys on merge has applied everything already on it. Say which method you used. Four cases need more care:

- A PR that is already merged, or whose migrations were applied by hand before merge, is judged as of the PR, and its fixes go in new migrations.
- Software that users upgrade themselves, such as a self-hosted app or a release train, still has installs that haven't run a merged migration. Judge that migration as pending, and put fixes in the migration helpers or in a later migration that repairs the state.
- The steps of a bespoke runner, such as an upgrade command or a per-tenant step, and a library adapter's startup DDL, such as an `init()` that creates tables, are migrations too. Check that each step is guarded, and that two processes starting at once can't both run a step that isn't idempotent.
- With no migration files at all, as with PlanetScale's deploy requests, review the DDL in the deploy request, and record its id or note that the repository can't show it.

Then read the SQL of every pending migration. Diff tools often turn a rename into `DROP COLUMN` and `ADD COLUMN`, especially when the type or nullability changes at the same time, and the column's data is lost. Rewrite it as `ALTER TABLE ... RENAME COLUMN old TO new`.

Narrowing a type can lose data without an error. `timestamptz` to `date`, or `numeric(10,2)` to `numeric(10,0)`, drops precision. Narrowing `bigint` to `integer` does raise an error on rows out of range, which fails the deploy halfway.

Some changes rewrite the whole table under an `ACCESS EXCLUSIVE` lock: an incompatible type change such as `integer` to `bigint`, a volatile default on a column with existing rows, `timestamp(3)` to `timestamptz(3)`, and adding a `STORED` generated column. For the last, use a `VIRTUAL` column on Postgres 18 if it needn't be indexed, or expand and contract.

Converting a `timestamp` column to `timestamptz` rewrites nothing when the session's `TimeZone` is UTC, as below, and the result is right only if every existing value really is UTC. Use plain `timestamptz` or `timestamptz(6)`; `timestamptz(3)` forces a rewrite. Indexes on the column are still rebuilt under the `ACCESS EXCLUSIVE` lock:

```sql
begin;
set local lock_timeout = '2s';
set local time zone 'UTC';
alter table users alter column created_at type timestamptz;
alter table users alter column updated_at type timestamptz;
commit;
```

Postgres doesn't accept `IF NOT EXISTS` on `ALTER TABLE ... ADD CONSTRAINT`, `CREATE POLICY` or `CREATE TYPE`; each fails with `42601`. Wrap them in a `DO` block that checks `pg_constraint`, `pg_policies` or `pg_type`:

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

An enum value added with `ALTER TYPE ... ADD VALUE` can't be used in the same transaction; the statement that tries fails with `55P04`. Add enum values in their own migration.

Check a pending backfill against [Backfills](#backfills).

Changing the type of a column that a view reads fails unless the migration drops the view and creates it again. Postgres can't partition an existing table in place, so plan a copy and a cutover rather than accept a generated `DROP TABLE` and `CREATE TABLE`.

- **Find:** in pending migration SQL:
  - a `drop column` beside an `add column` of a similar name
  - `alter column ... type` to a narrower type, and `add column ... generated always as (...) stored`
  - `if not exists` on `add constraint`, `create policy` or `create type`
  - `alter type ... add value` followed by a use of the new value in the same file
- **Clear:** An applied migration can still leave state worth reporting as a lead: an `INVALID` index from a failed concurrent build (`select indexrelid::regclass from pg_index where not indisvalid`), or a `NOT VALID` constraint that was never validated (`select conname from pg_constraint where not convalidated`).

## 4. DDL on live Postgres tables (#14)

Everything in this section concerns existing tables with more than a few rows. A lookup or configuration table, with at most a small constant number of rows per tenant, doesn't count, and a new table that nothing uses yet can take any lock.

### Indexes

A plain `CREATE INDEX` holds a `SHARE` lock that blocks every write until the index is built. Build it `CONCURRENTLY`, outside a transaction block; [§2](#2-how-each-tool-runs-migrations) says how each tool allows that:

```sql
-- Run outside BEGIN ... COMMIT
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

A concurrent build that fails leaves an `INVALID` index behind. `CREATE INDEX CONCURRENTLY IF NOT EXISTS` then sees the name, skips the build, and leaves the index invalid for good, so drop it and build it again:

```sql
drop index concurrently if exists orders_customer_created_idx;
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

SQLite has no concurrent index build: `CREATE INDEX` holds the write lock for the whole build. That's fine when migrations run before the application starts; otherwise, schedule large builds.

- **Find:** `create index` without `concurrently`.
- **Clear:** `IF NOT EXISTS` is safe when the same migration first finds indexes with `pg_index.indisvalid = false` and drops or renames them. `SET lock_timeout = 0` around `CREATE` or `DROP INDEX CONCURRENTLY` is deliberate: a concurrent build waits for older transactions to finish, and a lock timeout would abort it.

### Constraints

Adding a `CHECK` as `NOT VALID` takes an `ACCESS EXCLUSIVE` lock only for a moment and scans nothing. Adding a foreign key as `NOT VALID` briefly takes a `SHARE ROW EXCLUSIVE` lock on both tables, which blocks writes but not reads. `VALIDATE CONSTRAINT` then scans the rows under a `SHARE UPDATE EXCLUSIVE` lock, which allows both reads and writes.

Before tightening a constraint, find the rows that violate it with read-only queries:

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

To tighten a constraint on a large table in use:

1. Deploy writers that no longer produce rows that violate it.
2. Repair the violations those queries find in committed batches, outside the DDL transaction, with a repair the data can justify. Never invent or zero out financial or domain values.
3. Add the constraint as `NOT VALID`, with a short `lock_timeout`.
4. Run the violation query again, and repair the rows written before step 3. Until such a row is repaired, the `CHECK` makes any update to it fail, even one that doesn't touch the checked column. A `NOT VALID` foreign key isn't checked again on updates to other columns.
5. Run `VALIDATE CONSTRAINT`.

```sql
-- Migration 1: register the constraint without scanning existing rows
begin;
set local lock_timeout = '2s';
alter table orders
  add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
commit;
```

Once the stragglers are repaired, validate it in a separate migration:

```sql
-- Migration 2: scan existing rows while reads and writes continue
alter table orders
  validate constraint orders_total_nonnegative;
```

Adding `NOT NULL` directly scans the whole table under an `ACCESS EXCLUSIVE` lock. Before Postgres 18, add and validate `CHECK (col IS NOT NULL) NOT VALID` first; `ALTER COLUMN col SET NOT NULL` then uses the validated check instead of scanning, and the check can be dropped. Postgres 18 accepts `ADD CONSTRAINT ... NOT NULL col NOT VALID` followed by `VALIDATE CONSTRAINT`.

- **Find:** `add constraint` without `not valid`, `set not null`, and backfill `update`s in the same file as the DDL.
- **Clear:** An `UPDATE` that repairs rows for a `CHECK` added in the same file has to come first, and is not a misplaced backfill.

### Lock queues

An `ALTER TABLE` waiting behind a long query also makes every later query that conflicts with it wait, so traffic stalls behind a statement that hasn't started. Set `lock_timeout` on any DDL that blocks, with `SET LOCAL lock_timeout = '2s'` inside `BEGIN ... COMMIT` (in autocommit, `SET LOCAL` expires before the `ALTER` runs), and retry when it times out. Alter one large table in use per transaction, because taking strong locks on several in one transaction can deadlock against queries that touch them in the other order.

- **Find:** `alter column ... type`, more than one large table locked in one transaction, and blocking DDL with no `lock_timeout`.

## 5. Expand and contract (#14)

The old release keeps serving traffic while migrations deploy. Don't drop a column, narrow a type or tighten a constraint while running containers still read or write the old shape. To retype or replace a column that is in use:

1. Add the new column, nullable.
2. Deploy writers that fill both columns, or add a temporary trigger that does, so live traffic can't overwrite backfilled values.
3. Wait until every container running the old version has drained.
4. Backfill history in small committed batches outside DDL transactions, without overwriting newer writes (`WHERE new_col IS NULL`).
5. Check that no row differs between the two columns.
6. Switch reads to the new column, and retire the old writers.
7. In a later deploy, once no running code refers to it, drop the old column.

A release that adds an enum value ships it in the application before the migration adds it to the database. In between, a query that lists every value, such as `In(Object.values(Status))` or `= ANY($1::status[])`, fails with `22P02`, and during a rolling deploy the old code reads rows that hold the new value. Add the value one release before anything writes it, compare as `::text` where the list comes from the application's enum, and give exhaustive `switch`es a safe default.

To change a JSON Schema or enum `CHECK` on a table in use, widen it first so it accepts both the old and new shapes. Deploy readers that accept both, switch the writers to the new shape and backfill the old rows, then tighten the `CHECK` in a later migration.

- **Find:** a pending `DROP COLUMN`, `RENAME COLUMN` or narrowing `ALTER ... TYPE` on a column the previous release still reads, including through an ORM that selects every mapped column (Sequelize, TypeORM entities, Prisma models).

### Backfills

Every backfill follows step 4: small committed batches, outside any DDL transaction, never overwriting a value a newer write has set.

A backfill run at container start (`migrate && start`) is a snapshot. The old release keeps writing until the cutover, so a backfill keyed on state the old code still changes has to run again after the cutover, or the new code has to guard against it.

A backfill often restates a rule the application already has, such as which statuses count as "executed". Compare the backfill's `WHERE` with the code it mirrors: if they disagree, the backfill writes the wrong state once, and nothing runs it again to correct it.

A migration that introduces a record kept for some state, such as a filed document, a ledger entry or a denormalized flag, must also backfill the rows already in that state, or give them a way to reach it. Those rows reached the state before the migration, so the event handler that writes the new records will never see them.

- **Find:** a backfill with no batch limit or no guard against newer writes, a backfill in a container's start command, and a migration that adds a per-state record with no backfill for rows already in that state.

## 6. Versioned migrations (#15)

Syncing the schema at runtime, or pushing it destructively, can drop columns, rebuild tables under locks, and race across replicas. Flag these against any shared or production database: TypeORM's `synchronize: true`, Sequelize's `sequelize.sync({ alter: true })` or `{ force: true }`, MikroORM's `orm.schema.updateSchema()` at runtime, and `prisma db push`, `drizzle-kit push` or `reylo db push` in a deploy script or CI job.

Never edit a migration that has been applied; write a new one. Keep cluster-wide setup out of schema migrations, because `ALTER SYSTEM`, `CREATE DATABASE` and writes across databases break the throwaway databases CI replays migrations on; when RLS policies name roles, create the roles in a bootstrap script. Run migrations over a direct connection rather than through a pooler when they rely on session settings or a session-level advisory lock, which Prisma's and Kysely's migrators take. Drizzle's, TypeORM's, MikroORM's and umzug's migrators take no lock at all, so two deploys that start together can both apply the same pending files; run migrations as a single release step, or take `pg_advisory_lock` around the call. Guard destructive commands by checking which database they target and with what privileges, not by a `CI` flag. Resetting a CI database is normal; block `db push --accept-data-loss`, `reset` and `wipe` against staging and production with roles and explicit environment checks.

- **Find:** `synchronize:`, `.sync(`, `updateSchema(`, `db push` and `drizzle-kit push` in application code, Dockerfiles, CI workflows and `package.json` scripts.
- **Clear:** Push commands aimed only at local or throwaway CI databases.

## 7. Testing against production's engine (#16)

A test database that differs from production lets dialect bugs, missing constraints and locking regressions through. SQLite in tests and Postgres or MySQL in production differ in type enforcement, null handling, locking, transactional DDL and syntax, and so do two major versions of the same engine, such as Postgres 14 locally and 18 in production. Match the extensions too (`pg_jsonschema`, `pg_trgm`, `btree_gist`, `pgcrypto`), along with the collation, `TimeZone`, MySQL's `sql_mode`, and the non-superuser role RLS runs under. Don't judge query plans or lock times on a 10-row seed; keep a realistic seed or a sanitized copy for index and locking work.

Replaying migrations on an empty database catches syntax errors, not what pending DDL does to existing rows. Test `previous schema + legacy rows → pending migrations → new schema`, with one write each claimed invariant should accept and one it should reject. Where the infrastructure exists, dry-run against a database branch or a staging copy, but never pull unmasked production personal data into the CI runs of untrusted PRs.

- **Find:** `sqlite` or `:memory:` in the test config of a Postgres or MySQL app; a CI database image older than production's major version; extensions that production migrations create but the CI image lacks; mocked clients in tests of code that handles `23505`, `P2002` or `ER_DUP_ENTRY`.
- **Clear:** A unit-test tier on a mocked database is fine beside an integration tier on a real engine. It's a defect only when logic that depends on a constraint, such as a unique violation turned into a 409 or a `CHECK` that rejects bad input, is tested only against a mock that doesn't enforce it.
