# Postgres (14–18)

Verified: 2026-12-09 (live-tested on Postgres 18.7; version-gated notes marked inline).

## Zero-downtime DDL & lock levels

- **Real lock levels:**
  - `ADD CONSTRAINT ... CHECK (...) NOT VALID`: brief `ACCESS EXCLUSIVE` metadata lock (no table scan).
  - `ADD CONSTRAINT ... FOREIGN KEY (...) NOT VALID`: brief `SHARE ROW EXCLUSIVE` on **both** tables (blocks writes, not reads; no scan).
  - `VALIDATE CONSTRAINT`: `SHARE UPDATE EXCLUSIVE` (scans rows while allowing concurrent reads and writes).
  - Plain `CREATE INDEX` on a large live table holds `SHARE` (blocks all writes) — build `CONCURRENTLY` outside `BEGIN ... COMMIT`.
- **Never use `CREATE INDEX CONCURRENTLY IF NOT EXISTS` as a retry guard.** A prior failed build leaves an `INVALID` index behind; `IF NOT EXISTS` prints a notice and keeps the broken index permanently. Check `pg_index.indisvalid`, then `DROP INDEX CONCURRENTLY IF EXISTS` and rebuild.
- **Always set `lock_timeout` inside `BEGIN ... COMMIT`.** Under autocommit, `SET LOCAL lock_timeout = '2s'` expires immediately before the `ALTER TABLE` runs. An unguarded `ALTER` waiting behind a long query queues ahead of every subsequent conflicting query and stalls traffic. Alter at most one large live table per transaction.
- **Safe tightening rollout on large live tables:**
  1. Deploy writers that stop producing violating rows.
  2. Backfill existing violations in small committed batches outside DDL transactions.
  3. Add the constraint `NOT VALID` inside a short `lock_timeout` transaction.
  4. Repair any stragglers that landed before step 3. Note: fixing updates succeed under `NOT VALID`, while unrelated updates to a *still-violating* row fail under a `CHECK` until repaired (`NOT VALID` FKs are not re-checked on unrelated column updates).
  5. Run `VALIDATE CONSTRAINT`.
- **`NOT NULL` without a full-table `ACCESS EXCLUSIVE` scan:**
  - `[PG12–17]`: `ADD CONSTRAINT ... CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE CONSTRAINT` → `ALTER TABLE ... ALTER COLUMN col SET NOT NULL` (PG 12+ proves non-nullability without rescanning) → drop redundant check.
  - `[PG18+]`: `ALTER TABLE ... ADD CONSTRAINT ... NOT NULL col NOT VALID` → `VALIDATE CONSTRAINT`.
- **Full-table heap rewrites to flag on large live tables:** `integer` → `bigint`, adding a `STORED` generated column, `timestamp(3)` → `timestamptz(3)`, or `ALTER ... TYPE timestamptz USING created_at AT TIME ZONE 'UTC'`.
  - **No-heap-rewrite UTC `timestamp` → `timestamptz`:** valid *only* if values were stored in UTC. Run `SET LOCAL time zone 'UTC'; ALTER TABLE t ALTER COLUMN created_at TYPE timestamptz;` (plain `timestamptz` or `timestamptz(6)`). Indexes on the altered column are still rebuilt under `ACCESS EXCLUSIVE`.
- **PG 18 `VIRTUAL` generated columns cannot be indexed** *(verified PG 18.7)*. If a generated column must be filtered or sorted with an index, use `STORED` (with expand-and-contract on live tables) or an expression index instead.

## Common LLM Postgres syntax & transaction traps

- **Non-existent `IF NOT EXISTS` forms *(verified PG 18.7)*:** `ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS`, `CREATE POLICY IF NOT EXISTS`, and `CREATE TYPE IF NOT EXISTS` are syntax errors (`42601`). Wrap idempotent creation in a `DO $$ ... END $$;` block checking `pg_constraint` / `pg_policies` / `pg_type`.
- **New enum value in the same transaction *(verified PG 18.7)*:** Using a value added via `ALTER TYPE ... ADD VALUE` inside the same transaction fails (`55P04: unsafe use of new value`). Commit the enum migration separately before referencing the new value.
- **Existing-row migration failures:** `ADD COLUMN ... NOT NULL` with no `DEFAULT`, `ADD UNIQUE` over existing duplicates, and altering a column read by a dependent view without recreating the view.
- **Composite FK `ON DELETE SET NULL`:** `ON DELETE SET NULL` on `(tenant_id, project_id)` tries to null `tenant_id` too; use `ON DELETE SET NULL (project_id)` `[PG15+]`.
- **Swallowed errors abort the transaction:** Catching `23505` or any DB error inside an open transaction puts the connection in aborted state (`25P02`) unless wrapped in `SAVEPOINT` or avoided with `INSERT ... ON CONFLICT`.

## Row-Level Security (RLS) hardening

1. **Table owners bypass RLS unless `FORCE ROW LEVEL SECURITY` is enabled *(verified PG 18.7)*.** Most ORM setups connect as the migration/owner role — always `ALTER TABLE t ENABLE ROW LEVEL SECURITY;` **and** `ALTER TABLE t FORCE ROW LEVEL SECURITY;`, and connect the app under a non-superuser, non-`BYPASSRLS` role.
2. **Test the effective policy set, not just syntax.** For `ALL`/`UPDATE`, an omitted `WITH CHECK` inherits `USING`, and multiple permissive policies combine with `OR`. Verify with an isolated fixture as the actual app role that cross-tenant reads, updates, and `tenant_id` reassignments are all denied (`42501`).
3. **Wrap `current_setting` in `NULLIF(..., '')`:** after a `SET LOCAL` transaction commits, Postgres leaves the setting as `''` rather than `NULL`, causing `''::bigint` to error on the next context-less query on that pooled connection:
   ```sql
   using (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint))
   ```
4. **Views over RLS tables bypass RLS by default:** add `WITH (security_invoker = true)` `[PG15+]` on views reading RLS tables.
5. **Lock down `SECURITY DEFINER` helpers:** pin `SET search_path = ''`, place in a private schema, and `REVOKE EXECUTE ... FROM PUBLIC`.

## Indexing & diagnostics

- Postgres does not auto-index foreign-key columns; index FKs used in joins or parent deletes. When invited to inspect a live Postgres catalog, check unindexed FKs using `indnkeyatts` (so `INCLUDE` columns don't falsely satisfy FK coverage, leading column permutations like `(b, a)` count as covered, and partial indexes are reported separately):
  ```sql
  select
    c.conrelid::regclass::text as table_name,
    c.conname as constraint_name,
    array_agg(a.attname order by u.ord) as fk_columns,
    exists (
      select 1
      from pg_index i
      where i.indrelid = c.conrelid
        and i.indisvalid
        and i.indpred is not null
        and (string_to_array(i.indkey::text, ' ')::int2[])[1:least(i.indnkeyatts, array_length(c.conkey, 1))] @> c.conkey
    ) as has_partial_index
  from pg_constraint c
  join pg_namespace n on n.oid = c.connamespace
  join lateral unnest(c.conkey) with ordinality as u(attnum, ord) on true
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.attnum
  where c.contype = 'f'
    and n.nspname not in ('pg_catalog', 'information_schema')
    and not exists (
      select 1
      from pg_index i
      where i.indrelid = c.conrelid
        and i.indisvalid
        and i.indpred is null
        and i.indnkeyatts >= array_length(c.conkey, 1)
        and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] @> c.conkey
    )
  group by c.oid, c.conrelid, c.conname, c.conkey
  order by table_name, constraint_name;
  ```
- Use `GIN (col jsonb_path_ops)` when queries only use `@>` containment; use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index when at most one `NULL` is allowed; use expression indexes `(lower(email))` for case-insensitive uniqueness.
- **Query plans:** default to plain `EXPLAIN`. Never run `EXPLAIN ANALYZE` on any write statement or data-modifying CTE. For inspected read-only `SELECT`s: `BEGIN READ ONLY; SET LOCAL statement_timeout = '5s'; EXPLAIN (ANALYZE, BUFFERS) SELECT ...; ROLLBACK;`.
- **Production stats:** never recommend dropping indexes from dev/staging stats. Only query `pg_stat_user_indexes` when explicitly invited against production — check `pg_stat_database.stats_reset` age, exclude `indisprimary`/`indisunique`/constraint-backed (`pg_constraint.conindid`) indexes, check `NOT indisvalid` failed concurrent builds, and verify read replicas before dropping any index.
