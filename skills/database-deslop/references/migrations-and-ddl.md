# Pending Migrations, Dev/CI Parity & Zero-Downtime DDL

Tool-agnostic migration, dev/test database fidelity, and DDL safety rules (Rules 12–16) across Postgres (14–18), MySQL (8.0 / 8.4), and SQLite (3.37+). **Audit DDL locking and safety on pending migrations only** — already-applied historical migrations are immutable, so judge modeling defects on the resulting schema rather than flagging past DDL.

## Contents

1. [Closing ORM DSL Blind Spots](#1-closing-orm-dsl-blind-spots)
2. [Reviewing Pending Generated DDL](#2-reviewing-pending-generated-ddl)
3. [Zero-Downtime Postgres DDL](#3-zero-downtime-postgres-ddl)
4. [Expand-and-Contract Rollouts](#4-expand-and-contract-rollouts)
5. [MySQL & SQLite Migration Traps](#5-mysql--sqlite-migration-traps)
6. [Prod-Parity Dev DBs, Migration Replay & Upgrade Safety](#6-prod-parity-dev-dbs-migration-replay--upgrade-safety)

## 1. Closing ORM DSL Blind Spots

ORM schema languages (`schema.prisma`, Drizzle `schema.ts`, TypeORM entities) frequently omit database-native primitives (`CHECK` constraints, partial/expression indexes, generated columns, exclusion constraints, domains, views, triggers, RLS policies, SQLite `STRICT` tables).

- **Add missing primitives via custom SQL migrations** (see [orm-and-round-trips.md](orm-and-round-trips.md#3-primitive-by-stack-support-matrix) for per-tool commands).
- **Protect SQL-only objects across introspection/push cycles.** Running `db pull` alone does not drop objects from a live database, but a subsequent schema push, generated migration, or fresh test-database restore from the truncated DSL will silently omit or drop them. Diff every generated migration before applying.

## 2. Reviewing Pending Generated DDL

Read the raw SQL of every pending migration before running it against shared environments:

- **Silent `DROP` + `ADD` on a rename.** Diff tools often emit `DROP COLUMN` + `ADD COLUMN` when a column is renamed (especially alongside a type or nullability change), destroying that column's existing values. Rewrite to `ALTER TABLE ... RENAME COLUMN old TO new` (plus an explicit type alteration if needed).
- **Silent lossy casts.** Narrowing `timestamptz` to `date` or `numeric(10,2)` to `numeric(10,0)` drops precision silently. (Narrowing `bigint` to `integer` on Postgres errors on out-of-range rows rather than silently truncating, but still fails mid-deploy if unchecked.)
- **Unexpected full-table rewrites.** On large live Postgres tables, flag operations that rewrite the entire heap under `ACCESS EXCLUSIVE`: incompatible column type changes (`integer` → `bigint`), volatile defaults on existing rows, **adding a `STORED` generated column** (use `VIRTUAL` `[PG18+]` when unindexed — note PG 18 `VIRTUAL` columns cannot be indexed — or expand-and-contract), and `timestamp(3)` → `timestamptz(3)`.

## 3. Zero-Downtime Postgres DDL

### Non-blocking indexes (`CONCURRENTLY`)

On new or offline tables, plain `CREATE INDEX` is fine. On large live tables, plain `CREATE INDEX` holds a `SHARE` lock blocking all writes until complete — build outside a transaction block with `CONCURRENTLY` (see [orm-and-round-trips.md](orm-and-round-trips.md#3-primitive-by-stack-support-matrix) for per-tool transaction opt-outs; Drizzle Kit's built-in migrator cannot leave a transaction):

```sql
-- Run outside BEGIN ... COMMIT
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

**Never use `CREATE INDEX CONCURRENTLY IF NOT EXISTS` as a retry guard.** If a prior concurrent build failed partway, it left an `INVALID` index behind; `IF NOT EXISTS` prints a notice, skips rebuilding, and leaves the `INVALID` index in place permanently. Inspect `pg_index.indisvalid`, then clean up and rebuild explicitly:

```sql
drop index concurrently if exists orders_customer_created_idx;
create index concurrently orders_customer_created_idx
  on orders (customer_id, created_at desc);
```

### Non-blocking `CHECK`, `NOT NULL`, and `FOREIGN KEY` constraints

Know the real lock levels before choosing a rollout:

- `ADD CONSTRAINT ... CHECK (...) NOT VALID`: brief `ACCESS EXCLUSIVE` metadata lock (no table scan).
- `ADD CONSTRAINT ... FOREIGN KEY (...) NOT VALID`: brief `SHARE ROW EXCLUSIVE` lock on **both** tables (blocks writes, not reads; no table scan).
- `VALIDATE CONSTRAINT`: `SHARE UPDATE EXCLUSIVE` lock (scans rows while allowing reads and writes).

**Safe sequence for adding a tightening constraint to a large live table:**

1. Deploy writers that no longer produce violating rows.
2. Backfill existing violations in committed batches **outside the DDL transaction**, using a real derivable repair (never invent or zero out financial/domain values).
3. Add the constraint `NOT VALID` with a short `lock_timeout`.
4. Re-run the violation query and repair any stragglers that slipped in before step 3. (Fixing updates succeed under a `NOT VALID` constraint; the real hazard is that for a `CHECK`, unrelated updates to a *still-violating* row fail until it is repaired — `NOT VALID` foreign keys are not re-checked on unrelated-column updates.)
5. Run `VALIDATE CONSTRAINT`.

```sql
-- Migration 1: register constraint without scanning existing rows
begin;
set local lock_timeout = '2s';
alter table orders
  add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
commit;
```

After repairing any straggling violations in committed batches outside the transaction, validate the constraint in its own migration:

```sql
-- Migration 2: scan existing rows while allowing concurrent reads and writes
alter table orders
  validate constraint orders_total_nonnegative;
```

**Adding `NOT NULL` without a full-table `ACCESS EXCLUSIVE` scan:**

- On `[PG12–17]`, `ALTER TABLE ... ADD CONSTRAINT ... NOT NULL NOT VALID` does not exist. Add and validate `CHECK (col IS NOT NULL) NOT VALID`, then run `ALTER TABLE ... ALTER COLUMN col SET NOT NULL` (Postgres 12+ proves non-nullability from the validated check without scanning) and drop the redundant check.
- On `[PG18+]`, `ALTER TABLE ... ADD CONSTRAINT ... NOT NULL col NOT VALID` + `VALIDATE CONSTRAINT` is supported directly.

**Idempotent DDL and enum traps (`IF NOT EXISTS` hallucinations & same-tx enums).** LLMs frequently emit `ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS`, `CREATE POLICY IF NOT EXISTS`, or `CREATE TYPE IF NOT EXISTS`, all of which fail with `SQLSTATE 42601` in Postgres. Also, referencing a value added by `ALTER TYPE ... ADD VALUE` inside the same transaction fails with `SQLSTATE 55P04` — commit enum additions in a separate migration. Wrap idempotent constraint/policy/type creation in a `DO` block checking `pg_constraint`, `pg_policies`, or `pg_type`:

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

### Lock queues, single-table transactions & `timestamp` → `timestamptz`

- **Always set `lock_timeout` inside the DDL transaction.** An `ALTER TABLE` waiting behind a long query queues ahead of every subsequent *conflicting* request and can stall app traffic. Wrap `SET LOCAL lock_timeout = '2s'` inside `BEGIN ... COMMIT` (under autocommit, `SET LOCAL` expires immediately before the `ALTER` runs!) and retry on timeout.
- **Alter one large live table per transaction.** Acquiring high locks on multiple live tables in one transaction risks deadlocks against concurrent queries accessing them in reverse order.
- **Migrating UTC `timestamp` → `timestamptz` without a heap rewrite:** Valid **only** if existing values were actually recorded in UTC. Use plain `timestamptz` or `timestamptz(6)` (avoiding `timestamptz(3)`, which forces a heap rewrite), and note that **indexes on the altered column are still rebuilt under the `ACCESS EXCLUSIVE` lock**:

```sql
begin;
set local lock_timeout = '2s';
set local time zone 'UTC';
alter table users alter column created_at type timestamptz;
alter table users alter column updated_at type timestamptz;
commit;
```

## 4. Expand-and-Contract Rollouts

Old application releases continue serving while migrations deploy. Never drop a column, narrow a type, or tighten a constraint while running containers still read or write the old shape.

- **Retyping or replacing a live mutable column:**
  1. **Expand:** add the new nullable column.
  2. **Synchronize writes:** deploy writers that populate both old and new columns (or add a temporary sync trigger) so live traffic cannot overwrite backfilled values with stale data.
  3. **Drain old writers:** wait until every old-version app container has drained before backfilling (otherwise old writers still mutate the old column after backfill chunks run).
  4. **Backfill in batches:** copy historical rows in small committed chunks outside DDL transactions, guarding against clobbering fresher writes (e.g., `WHERE new_col IS NULL`).
  5. **Verify parity:** confirm zero mismatches between old and new columns.
  6. **Switch reads & retire old writers:** deploy readers on the new column, then stop writing to the old column.
  7. **Contract:** drop the old column in a later deploy once no running code references it.
- **Evolving a live JSON Schema or enum `CHECK`:** (1) widen the `CHECK` first (e.g., `anyOf` accepting both v1 and v2), (2) deploy readers accepting both shapes, (3) switch writers to v2 and backfill v1 rows, (4) tighten the `CHECK` to v2 only in a later migration.

## 5. MySQL & SQLite Migration Traps

### MySQL 8.0 / 8.4

- **Online DDL spectrum (`INSTANT` vs. `INPLACE` vs. `COPY`).** Trailing `ADD COLUMN` supports `ALGORITHM=INSTANT` from MySQL 8.0.12+; any-position `ADD COLUMN` and `DROP COLUMN` support `INSTANT` from MySQL 8.0.29+. Adding a `FOREIGN KEY` to an existing table, changing incompatible column types/collations, or removing an `ENUM` member still requires copying or blocking writes.
- **Pin `ALGORITHM` and `LOCK` on the production statement itself** (e.g., `ALTER TABLE orders ADD INDEX ..., ALGORITHM=INPLACE, LOCK=NONE;`) so MySQL fails loudly instead of silently falling back to a table-locking `COPY`. Never disable `foreign_key_checks` merely to force `INPLACE`.
- **Implicit DDL commits.** MySQL commits the active transaction implicitly before and after every DDL statement. A multi-statement migration file that fails on statement 2 leaves statement 1 permanently applied — keep risky DDL statements isolated in separate migrations.
- **MariaDB syntax hallucinations.** `INSERT ... RETURNING`, `CREATE INDEX IF NOT EXISTS`, and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` are syntax errors (`1064`) on MySQL 8.0 / 8.4.

### SQLite

- **Table rebuilds and `PRAGMA foreign_keys`.** Altering column types, adding `STRICT`, or modifying constraints generally requires a 12-step table rebuild (SQLite 3.53+ supports altering `NOT NULL` directly). Remember `PRAGMA foreign_keys = OFF` is a **no-op inside an active transaction** — set it *before* `BEGIN`, recreate every index, trigger, and view tied to the table, run `PRAGMA foreign_key_check;` before committing, and **abort/rollback if any row returns** (if `foreign_keys` stayed `ON` during a drop, `ON DELETE CASCADE` deletes child rows silently and `foreign_key_check` will not catch them).

### Postgres dependent views & partitioning

- Retyping a column read by a Postgres view fails unless the migration drops and recreates dependent views around the alteration.
- Postgres cannot partition an existing plain table in place (`ALTER TABLE ... PARTITION BY` does not exist); plan an explicit copy/cutover rather than letting a diff tool emit `DROP TABLE` + `CREATE TABLE`.

## 6. Prod-Parity Dev DBs, Migration Replay & Upgrade Safety

### Mirror production in dev and test

Testing against a mismatched or stripped-down database lets dialect bugs, missing constraints, and locking regressions slip straight to production:

- **Match engine and major version.** Flag projects that run SQLite in dev/tests against Postgres or MySQL in production (different type enforcement, null semantics, locking, DDL transactions, and SQL syntax), or that drift major versions (e.g., Postgres 14 locally vs. 18 in prod).
- **Match extensions, settings, and roles.** Install the same extensions (`pg_jsonschema`, `pg_trgm`, `btree_gist`, `pgcrypto`), locale/collation, `TimeZone`, MySQL `sql_mode`, and non-superuser RLS application role in dev and test databases as in production.
- **Do not judge query plans or lock times from a 10-row seed.** Keep a realistic seed or sanitized clone available when tuning indexes or validating DDL lock risk.

### Test upgrades against realistic data (not only empty-DB replay)

Replaying migrations against an empty database catches syntax errors and drift, but misses how pending DDL interacts with existing rows:

- **Replay migrations against a same-engine test DB** (locally or in CI): test `previous_schema + realistic legacy rows → pending migrations → new_schema`, and pair each claimed invariant with one **accept** and one **reject** write.
- **Dry-run against a prod-like branch or staging clone when available:** if the stack already supports database branching or a nightly sanitized staging restore, running pending migrations there catches real legacy-row violations and realistic lock times before prod deploy. Treat this as an opt-in safety lever where infrastructure exists, not a hard requirement — and never pull unmasked production PII into untrusted PR runs.

Run read-only pre-checks on staging/production before tightening live constraints:

```sql
-- Pre-check rows violating a planned CHECK constraint
select id from orders where not (total_cents >= 0) limit 20;

-- Pre-check orphaned child rows before adding a FOREIGN KEY
select c.id
from comments c
where c.post_id is not null
  and not exists (select 1 from posts p where p.id = c.post_id)
limit 20;
```

### Workflow safety invariants

- **Never edit an already-applied migration.** Write a new forward migration instead.
- **Keep cluster-wide provisioning separate from schema migrations.** Statements like `ALTER SYSTEM`, `CREATE DATABASE`, or cross-database writes (`other_db.table`) break ephemeral test/CI replays. (Keep role creation in environment bootstrap scripts when RLS policies reference specific roles.)
- **Use a direct/unpooled connection for migrations** that rely on session-level settings (`SET`, advisory locks). Note that a standalone `CREATE INDEX CONCURRENTLY` does not require a session pool, but migration runners themselves typically hold session advisory locks.
- **Guard destructive commands by target identity/privilege, not `CI`.** Resetting an isolated CI test database is normal; block `db push --accept-data-loss`, `reset`, and `wipe` via role permissions and explicit environment checks on staging/production targets.
