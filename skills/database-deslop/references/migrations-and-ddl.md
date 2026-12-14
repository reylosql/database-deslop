# Migrations, DDL Safety & Dev/CI Parity

A migration can be valid SQL and still take a site down if it holds a lock too long or drops a column that running code still reads. The examples below use Postgres; MySQL and SQLite traps are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md). For Rails, the [`strong_migrations`](https://github.com/ankane/strong_migrations) README and GitLab's ["Avoiding downtime in migrations"](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/) cover the same ground and are worth reading in full.

## Contents

1. [Custom SQL migrations (#12)](#1-custom-sql-migrations-12)
2. [How each tool runs migrations](#2-how-each-tool-runs-migrations)
3. [Reviewing pending DDL (#13)](#3-reviewing-pending-ddl-13)
4. [DDL on live Postgres tables (#14)](#4-ddl-on-live-postgres-tables-14)
5. [Expand and contract (#14)](#5-expand-and-contract-14)
6. [Versioned migrations (#15)](#6-versioned-migrations-15)
7. [Testing against production's engine (#16)](#7-testing-against-productions-engine-16)

## 1. Custom SQL migrations (#12)

ORM schema languages (`schema.prisma`, Drizzle's `schema.ts`, and TypeORM entities) often can't declare `CHECK` constraints, partial or expression indexes, exclusion constraints, generated columns, domains, views, triggers, RLS policies, or SQLite's `STRICT` tables. When the schema language can't express an invariant, put it in a custom SQL migration instead of dropping it:

| Tool | `CHECK` / partial unique index | Generated column | Views, triggers, RLS |
| --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` | Custom SQL migration, and leave the column out of writes; `@default(dbgenerated(...))` can break `db pull` | Custom SQL migration; the `views` preview is read-only |
| **Drizzle Kit** | `check()`, and `.where(...)` for a partial index on Postgres and SQLite; otherwise custom SQL via `drizzle-kit generate --custom` | `.generatedAlwaysAs(...)` | `pgView`, `pgPolicy`, and `.enableRLS()` on Postgres; triggers via `--custom` |
| **Knex / Kysely** | `knex.schema.raw(...)` or `` sql`...`.execute(db) `` in a migration | Raw SQL; declare it `GeneratedAlways<T>` in Kysely | Raw SQL in a migration |
| **TypeORM** | `@Check(...)`, `@Index({ where: ... })`, or `queryRunner.query(...)` | `@Column({ generatedType: 'STORED', asExpression: ... })` | `queryRunner.query(...)` |
| **Sequelize** | `queryInterface.sequelize.query(...)` | Raw SQL; mark the attribute read-only | Raw SQL in a migration |
| **MikroORM** | `@Check(...)`, or `this.addSql(...)` in a migration | `@Property({ generated: ... })` | `this.addSql(...)` in a migration |
| **SQL-first** (Reylo Migrate, Atlas, dbmate, Goose, plain `.sql`) | SQL | SQL | SQL |

Running `db pull` won't drop objects from a live database. A later schema push, generated migration, or test database rebuilt from the schema file, however, will silently leave out anything that exists only in SQL. Check the diff of every generated migration before applying it.

- **Find:** a diff that adds a status, amount, or range column with no `CHECK`; a soft-delete column beside a plain unique constraint; a comment like `// must be one of` on a column the schema language can't constrain.

## 2. How each tool runs migrations

Whether a pending migration runs atomically, and whether it allows `CREATE INDEX CONCURRENTLY`, depends on the tool that runs it:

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

Current versions of Prisma split `migration.sql` into separate statements and execute them individually. If a statement fails partway through, earlier statements stay applied, and you have to recover with `prisma migrate resolve`. Older versions send the whole file as a single simple-protocol script, and current versions fall back to that whenever Prisma's SQL parser can't read a file. When a simple-protocol script holds multiple statements, Postgres runs it as an implicit transaction.

On SQLite, Drizzle's migrator opens a deferred `BEGIN` for the batch. Because a transaction is already open, `PRAGMA foreign_keys` inside a migration has no effect, and `PRAGMA journal_mode = wal` fails the batch.

On Postgres, some repositories end Drizzle's batch transaction partway through a file with `COMMIT;` and a statement breakpoint so `CONCURRENTLY` can run. Anything after that line runs outside a transaction and has to be safe to re-run.

Many repositories generate migrations with `drizzle-kit` or `prisma` but apply them through a custom script like `migrate.mjs` or an upgrade command. Check which tool actually executes the files before relying on the table above, and inspect any custom runner for:

- whether it wraps each file in a transaction or the whole batch, and whether data steps run outside that transaction
- whether it sets `lock_timeout`
- a `catch` block that records a file as applied on "already exists" errors (`42P07`, `42710`), which silently skips the rest of the file
- whether two deploys can run it at once; if they can, wrap the run in `pg_advisory_lock`

## 3. Reviewing pending DDL (#13)

Start by determining which migrations are pending, and state which method you used. With database access, compare the migration files against the migration table (`_prisma_migrations`, `__drizzle_migrations`, `kysely_migration`, or `supabase_migrations.schema_migrations`). Migrations applied by hand from a SQL editor or another tool before merge may be recorded under a different version or missing from the table altogether. Watch for filenames dated in the future too, because they reorder every migration after them.

Without database access, treat files added by a diff as pending, and assume anything already on a deploy-on-merge branch has been applied. Some setups don't fit a plain pending-files list:

- A PR that is already merged, or whose migrations were applied by hand before merge, is judged as of the PR, with any fixes going into new migrations.
- Self-hosted apps and release trains still have installs that haven't run older merged migrations. Judge those migrations as pending, and put fixes in the migration helpers or in a later repair migration.
- Bespoke runner steps (like an upgrade command or a per-tenant step) and library startup DDL (like an `init()` that creates tables) are migrations too. Check that each step is guarded and that two processes starting at once can't both run a non-idempotent step.
- When a repository has no migration files, as with PlanetScale's deploy requests, review the DDL in the deploy request and record its id, or note that the repository can't show it.

Once you know which migrations are pending, read their SQL. Diff tools often turn a rename into `DROP COLUMN` and `ADD COLUMN`, especially when the type or nullability changes at the same time, which destroys the column's data. Rewrite that as `ALTER TABLE ... RENAME COLUMN old TO new`.

Narrowing a type can lose data without raising an error. For example, converting `timestamptz` to `date`, or `numeric(10,2)` to `numeric(10,0)`, drops precision silently. Narrowing `bigint` to `integer` does raise an error on out-of-range rows, though that fails the deploy halfway through.

Several `ALTER TABLE` changes rewrite the entire table under an `ACCESS EXCLUSIVE` lock. These include incompatible type changes like `integer` to `bigint`, volatile defaults on columns with existing rows, changing `timestamp(3)` to `timestamptz(3)`, and adding a `STORED` generated column. For a `STORED` generated column, use a `VIRTUAL` one on Postgres 18 if it doesn't need an index, or expand and contract.

Converting `timestamp` to plain `timestamptz` or `timestamptz(6)` skips the table rewrite when the session's `TimeZone` is UTC, though `timestamptz(3)` still forces one. The stored values must actually be UTC for that conversion to be right. Even without a table rewrite, Postgres rebuilds indexes on the column under an `ACCESS EXCLUSIVE` lock, so set both `lock_timeout` and the time zone in the transaction:

```sql
begin;
set local lock_timeout = '2s';
set local time zone 'UTC';
alter table users alter column created_at type timestamptz;
alter table users alter column updated_at type timestamptz;
commit;
```

Postgres doesn't accept `IF NOT EXISTS` on `ALTER TABLE ... ADD CONSTRAINT`, `CREATE POLICY`, or `CREATE TYPE`; each fails with `42601`. Wrap them in a `DO` block that checks `pg_constraint`, `pg_policies`, or `pg_type`:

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

An enum value added with `ALTER TYPE ... ADD VALUE` can't be used in the same transaction; any statement that tries fails with `55P04`. Add enum values in a separate migration.

Changing the type of a column that a view reads fails unless the migration drops and recreates the view.

Postgres can't partition an existing table in place. Plan a copy and cutover rather than accepting a generated `DROP TABLE` and `CREATE TABLE`.

- **Find:** in pending migration SQL:
  - a `drop column` beside an `add column` of a similar name
  - `alter column ... type` to a narrower type, and `add column ... generated always as (...) stored`
  - `if not exists` on `add constraint`, `create policy`, or `create type`
  - `alter type ... add value` followed by a use of the new value in the same file
  - a pending backfill that breaks the rules in [Backfills](#backfills)

You don't need to re-audit migrations that have already been applied, though you should still report broken state they left behind. Flag an `INVALID` index from a failed concurrent build (`select indexrelid::regclass from pg_index where not indisvalid`) or a `NOT VALID` constraint that was never validated (`select conname from pg_constraint where not convalidated`) as a lead.

## 4. DDL on live Postgres tables (#14)

These precautions apply to existing tables with more than a few rows. A lookup or configuration table with at most a small constant number of rows per tenant doesn't need them, and a new table that nothing uses yet can take any lock.

### Indexes

A plain `CREATE INDEX` holds a `SHARE` lock that blocks all writes until the build finishes. Build indexes `CONCURRENTLY` outside a transaction block instead (see [§2](#2-how-each-tool-runs-migrations) for how each tool allows that):

```sql
-- Run outside BEGIN ... COMMIT
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

If a concurrent build fails, Postgres leaves an `INVALID` index behind. A later `CREATE INDEX CONCURRENTLY IF NOT EXISTS` sees that name, skips the build, and leaves the index invalid indefinitely, so drop the invalid index and rebuild it:

```sql
drop index concurrently if exists orders_customer_created_idx;
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

SQLite has no concurrent index build, so `CREATE INDEX` holds the write lock for the entire build. That's fine when migrations run before the application starts; otherwise, schedule large builds.

- **Find:** a `create index` statement without `concurrently`.
- **Clear:** Using `IF NOT EXISTS` is safe when the same migration first finds indexes with `pg_index.indisvalid = false` and drops or renames them. Setting `SET lock_timeout = 0` around `CREATE` or `DROP INDEX CONCURRENTLY` is deliberate, because a concurrent build waits for older transactions to finish and a lock timeout would abort it.

### Constraints

Adding a `CHECK` constraint as `NOT VALID` holds an `ACCESS EXCLUSIVE` lock only for a moment and doesn't scan existing rows. Adding a foreign key as `NOT VALID` briefly takes a `SHARE ROW EXCLUSIVE` lock on both tables, blocking writes while allowing reads. Running `VALIDATE CONSTRAINT` afterwards scans the rows under a `SHARE UPDATE EXCLUSIVE` lock, which lets both reads and writes continue.

Before tightening a constraint, check for violating rows with read-only queries:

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

1. Deploy writers that no longer produce rows violating the constraint.
2. Repair what those queries find in committed batches outside the DDL transaction. Fix each row from data that establishes what the value should be; if nothing does, ask whoever owns the data rather than writing a zero or a made-up amount.
3. Add the constraint as `NOT VALID` with a short `lock_timeout`.
4. Run the violation query again and repair any rows written before step 3. Until a bad row is repaired, a `CHECK` makes any update to it fail, even when the update doesn't touch the checked column. A `NOT VALID` foreign key, however, isn't checked again on updates to other columns.
5. Run `VALIDATE CONSTRAINT`.

Step 3 runs in the first migration, registering the constraint without scanning the table:

```sql
-- Migration 1: register the constraint without scanning existing rows
begin;
set local lock_timeout = '2s';
alter table orders
  add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
commit;
```

Once any stragglers are repaired, validate the constraint in a second migration:

```sql
-- Migration 2: scan existing rows while reads and writes continue
alter table orders
  validate constraint orders_total_nonnegative;
```

Adding `NOT NULL` directly scans the whole table under an `ACCESS EXCLUSIVE` lock. Before Postgres 18, add and validate `CHECK (col IS NOT NULL) NOT VALID` first. A subsequent `ALTER COLUMN col SET NOT NULL` reuses that validated check without rescanning, after which you can drop the check. Postgres 18 accepts `ADD CONSTRAINT ... NOT NULL col NOT VALID` followed by `VALIDATE CONSTRAINT`.

- **Find:** `add constraint` without `not valid`, direct `set not null`, and backfill `update`s in the same file as the DDL.
- **Clear:** An `UPDATE` that repairs rows for a `CHECK` added in the same file has to come first and is not a misplaced backfill.

### Lock queues

When an `ALTER TABLE` waits behind a long query, every later query that conflicts with it queues behind the `ALTER`, stalling traffic before the statement has even started. Set `lock_timeout` on any blocking DDL using `SET LOCAL lock_timeout = '2s'` inside `BEGIN ... COMMIT`, and retry when it times out. Don't run `SET LOCAL` in autocommit mode, because it expires before the `ALTER` runs.

Alter only one large active table per transaction. Taking strong locks on several busy tables in a single transaction can deadlock against queries that touch them in the opposite order.

- **Find:** `alter column ... type`, more than one large table locked in one transaction, and blocking DDL with no `lock_timeout`.

## 5. Expand and contract (#14)

The previous release keeps serving traffic while a migration deploys. Don't drop a column, narrow a type, or tighten a constraint while running containers still read or write the old schema. For example, a wiki app dropped a column in the same release that stopped reading it. Its ORM names every model attribute in every query, so queries from the previous release all failed against the new schema during the rolling deploy.

To retype or replace a column in use:

1. Add the new column, nullable.
2. Deploy writers that fill both columns, or add a temporary trigger that does, so live traffic can't overwrite backfilled values.
3. Wait until every container running the old version has drained.
4. Backfill history in small committed batches outside DDL transactions, without overwriting newer writes (`WHERE new_col IS NULL`).
5. Check that no row differs between the two columns.
6. Switch reads to the new column and retire the old writers.
7. In a later deploy, once no running code refers to it, drop the old column.

Adding an enum value takes two releases. If the application starts using the new value before the migration adds it to the database, queries that pass every value (like `In(Object.values(Status))` or `= ANY($1::status[])`) fail with `22P02`. During a rolling deploy, old code can also read rows that already hold the new value. Add the value one release before anything writes it, compare as `::text` when the list comes from the application's enum, and give exhaustive `switch` statements a safe default.

To change a JSON Schema or enum `CHECK` on a table in use, first widen it so it accepts both the old and new shapes. Deploy readers that handle both, switch writers to the new shape and backfill the old rows, and tighten the `CHECK` in a later migration.

- **Find:** a pending `DROP COLUMN`, `RENAME COLUMN`, or narrowing `ALTER ... TYPE` on a column the previous release still reads, including through an ORM that selects every mapped column (Sequelize, TypeORM entities, or Prisma models).

### Backfills

Backfills should follow step 4: small committed batches outside any DDL transaction, guarded so they don't overwrite values set by live traffic.

A backfill run at container start (`migrate && start`) captures only a snapshot while the old release is still serving. In a client-contracts app, a migration added a gate blocking work until a statement of work (SOW) was executed and ran its backfill when the new container started. Contracts that the old code moved into progress during that window missed the backfill and were blocked after cutover until an admin granted an exception. When a backfill is keyed on state the old code still changes, re-run it after cutover, or guard against missed rows in the new code.

Backfills often restate rules from application code, and any mismatch writes the wrong state once with nothing left to correct it. That same migration backfilled a waiver onto in-progress contracts with no executed SOW, and its test for "executed" required the current, unsuperseded version to be executed. The application, though, counted a contract as covered if any SOW version had ever been executed. A contract with a signed first version and an amendment out for signature got a permanent waiver it didn't need. Its page never showed it, because "amending" outranked "waived" in the display logic. Compare a backfill's `WHERE` clause against the code it mirrors.

When a migration adds a record that a state implies, rows already in that state need one too, since they won't pass through the code that creates it again. That same migration filed each executed SOW as a document from the handler that runs when a signature completes. Versions executed before the deploy were never filed, so their contract pages said no one but the account owner had signed. Backfill rows already in that state, or give them another way to get the record.

- **Find:** a backfill with no batch limit or no guard against newer writes; a backfill in a container's start command; a migration that adds a per-state record with no backfill for rows already in that state.

## 6. Versioned migrations (#15)

Syncing the schema at runtime, or pushing it destructively, can drop columns, rebuild tables under locks, and race across replicas. Flag these against any shared or production database: TypeORM's `synchronize: true`, Sequelize's `sequelize.sync({ alter: true })` or `{ force: true }`, MikroORM's `orm.schema.updateSchema()` at runtime, and `prisma db push`, `drizzle-kit push`, or `reylo db push` in a deploy script or CI job.

Don't edit a migration after it has been applied, because databases that already ran it won't re-apply the file and will drift from fresh installs. Write a new migration instead.

Keep cluster-wide setup out of schema migrations. Statements like `ALTER SYSTEM`, `CREATE DATABASE`, and writes across databases break the throwaway databases CI replays migrations on. If RLS policies name roles, create those roles in a bootstrap script.

Migrations that rely on session settings or a session-level advisory lock, as Prisma's and Kysely's migrators do, need a direct connection rather than a pooler. Drizzle's, TypeORM's, MikroORM's, and umzug's migrators don't take a lock, so two deploys starting together can apply the same files twice. Run migrations as a single release step, or wrap the call in `pg_advisory_lock`.

Resetting a CI database is normal, so checking a `CI` variable is the wrong gate for destructive commands. Against staging and production, use database privileges and explicit target-environment checks to block `db push --accept-data-loss`, `reset`, and `wipe`.

- **Find:** `synchronize:`, `.sync(`, `updateSchema(`, `db push`, and `drizzle-kit push` in application code, Dockerfiles, CI workflows, and `package.json` scripts.
- **Clear:** Push commands aimed only at local or throwaway CI databases.

## 7. Testing against production's engine (#16)

A test database that differs from production lets dialect bugs, missing constraints, and locking regressions through. SQLite in tests behaves differently from Postgres or MySQL in production across type enforcement, null handling, locking, transactional DDL, and syntax. Major versions of the same engine can differ too (for example, Postgres 14 locally against Postgres 18 in production).

Match the rest of the database environment as well: the extensions (`pg_jsonschema`, `pg_trgm`, `btree_gist`, `pgcrypto`), collation, `TimeZone`, MySQL's `sql_mode`, and the non-superuser role that RLS runs under. For index and locking work, don't judge query plans or lock times on a 10-row seed; keep a realistic seed or a sanitized copy instead.

Replaying migrations on an empty database catches syntax errors, but it tells you nothing about what pending DDL does to existing rows. Test the upgrade itself: load the previous schema with legacy rows, run the pending migrations, and check both a write each invariant should accept and one it should reject. Dry-run on database branches or a staging copy when they exist, and keep unmasked production personal data out of CI runs for untrusted PRs.

- **Find:** `sqlite` or `:memory:` in the test config of a Postgres or MySQL app; a CI database image older than production's major version; extensions that production migrations create but the CI image lacks; mocked clients in tests of code that handles `23505`, `P2002`, or `ER_DUP_ENTRY`.
- **Clear:** A unit-test tier on a mocked database is fine beside an integration tier on a real engine. It's a defect only when constraint-dependent logic, like turning a unique violation into a 409 or rejecting bad input with a `CHECK`, is tested solely against a mock that doesn't enforce it.
