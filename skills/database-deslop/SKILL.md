---
name: database-deslop
description: Load BEFORE writing, reviewing, or refactoring relational database schemas, migrations, SQL queries, or ORM data-access code across Postgres, MySQL, and SQLite — even for a single table change, migration, or query handler. Use to audit or deslop a codebase or PR diff for redundant state, missing transactions, concurrency races, multi-tenant leaks, scaling round trips, driver-boundary type corruption, unsafe DDL, or planner regressions. Not for NoSQL or document-only databases such as MongoDB or DynamoDB, OLAP data-warehouse tuning, or cloud hosting setup.
license: MIT
argument-hint: "[audit|design] [path-or-diff]"
metadata:
  version: "0.1.0"
---

# Database Deslop

Database Deslop audits and guides relational schemas, migrations, queries, and ORM layers across Postgres, MySQL 8+, and SQLite. Every finding targets a verifiable integrity, concurrency, security, or scaling defect, with the smallest native fix in the project's existing stack first and single-statement SQL only where the ORM forces extra scaling work or lacks a primitive.

Load only the reference files needed for the task:

| Priority | Pillar | Default Impact | Prefixes | Reference |
| --- | --- | --- | --- | --- |
| 1 | Integrity, Transactions & Single Source of Truth | `CRITICAL` | `ssot-`, `tx-` | [modeling-and-primitives.md](references/modeling-and-primitives.md), [orm-and-round-trips.md](references/orm-and-round-trips.md) |
| 2 | Security, Multi-Tenancy & Raw SQL | `CRITICAL` | `sec-` | [modeling-and-primitives.md](references/modeling-and-primitives.md), [orm-and-round-trips.md](references/orm-and-round-trips.md) |
| 3 | Concurrency, Scaling Round Trips & Connections | `HIGH` | `conc-`, `rt-` | [orm-and-round-trips.md](references/orm-and-round-trips.md) |
| 4 | Pending Migrations & Zero-Downtime DDL | `HIGH` | `ddl-` | [migrations-and-ddl.md](references/migrations-and-ddl.md) |
| 5 | Modeling, Primitives & Type Soundness | `MEDIUM-HIGH` | `model-`, `prim-`, `type-` | [modeling-and-primitives.md](references/modeling-and-primitives.md), [dialects-and-indexing.md](references/dialects-and-indexing.md) |
| 6 | Query Planner, Indexing & SQL Semantics | `MEDIUM` | `idx-`, `sql-` | [dialects-and-indexing.md](references/dialects-and-indexing.md) |

## Audit mode

1. **Respect scope and report first.** If asked to review a PR, branch (`git diff <base>...HEAD`), single migration, or single handler, audit only that scope plus directly referenced schema and config files. Report findings before editing schemas or migrations, and never run destructive operations (`DROP`, `TRUNCATE`, `migrate reset`, `db push --accept-data-loss`) without explicit approval.
2. **Inventory exact versions and topology.** Record the database engine and version, ORM/query library and version, driver/pooler, migration tool, and deployment setup before judging anything. State assumptions explicitly when table size or traffic is unknown.
3. **Apply the noise gate.**
   - Mark every item `(confirmed)` for a provable bug, race, corruption, or scaling pattern, or `(lead)` when verification requires runtime `EXPLAIN`, production traffic, or table size; never invent round-trip counts from source alone.
   - Honor `[audit]` vs. `[design]` tags: do not report `[design]` defaults as audit findings on existing schemas.
   - Skip already-applied migrations (audit DDL safety on *pending* migrations only; judge modeling on the resulting schema), framework-owned tables (ActiveStorage, Django `contenttypes`, Laravel morph tables), vendored/generated code, and documented ADRs or intentional snapshots.
   - Flag round trips only when query count scales with data (N+1, write loops), creates a race, or sits on a measured hot path — never nitpick 2–3 constant queries per request.
   - Never ask to "verify X is enabled" when the repo config already answers it, and prioritize silent structural omissions (missing transactions, wrong client inside `tx`, missing unique constraints behind find-or-create, missing composite tenant FKs, unbounded lists, unindexed FKs, schema auto-sync in prod, unsafe raw SQL, missing timeouts, sibling-collection Cartesian joins) over obvious `SELECT *` nitpicks.
4. **Keep live diagnostics opt-in and strictly read-only.** Run catalog or plan queries in [dialects-and-indexing.md](references/dialects-and-indexing.md) only when invited against a dev/staging database. Default to plain `EXPLAIN`; never run `EXPLAIN ANALYZE` on any write statement, and never recommend dropping indexes from dev/staging statistics.
5. **Output format.** Keep findings terse, clickable, and free of preamble:

```text
### Stack Inventory
Engine & version · ORM/driver & version · Migration tool · Pooler/timeouts observed

### Findings (ordered by demonstrated impact)
- `path/to/file:line` `[rule-id]` (confirmed | lead) — Triggering input or interleaving → consequence → smallest in-stack fix → verification.

### Checked & Clean
- <pillar or area>: ✓ pass
```

## Design mode

1. State the data invariant, null policy, and primary access pattern before choosing tables or types.
2. Pick the simplest representation supported by the target database version and ORM/migration stack.
3. Author constraints, indexes, and primitives through the project's migration tool (using custom SQL migrations where the ORM DSL lacks a feature).
4. Pair each claimed invariant with one **accept** test and one **reject** test on a scratch database, plus an upgrade test over realistic legacy rows when changing an existing table.
5. Note rolling-deploy compatibility whenever a migration alters or removes live columns or constraints.

## Quick rule index

Rules tagged `[audit]` apply in both modes; rules tagged `[design]` are defaults for new tables and queries, not audit defects on existing schemas. Load the mapped reference file for exact SQL, dialect equivalents, and ORM-specific fixes.

### 1. Integrity, transactions & single source of truth

- `tx-missing-boundary` `[audit]`: Wrap multi-write business units in a transaction; never pass the global client/pool inside a `tx` callback.
- `tx-auto-sync-prod` `[audit]`: Disable schema auto-sync (`synchronize: true`, `AutoMigrate`, `hbm2ddl.auto=update`, `sync({ alter: true })`, `EnsureCreated`) in production.
- `ssot-derived-column` `[audit]`: Replace app-maintained derived columns (`total_cents`, `full_name`) with queries, views, generated columns (`VIRTUAL` `[PG18+]`), or measured materialized views `[PG]`.
- `ssot-redundant-state` `[audit]`: Collapse contradictory boolean/timestamp pairs (`is_verified` + `verified_at`) into one column or bind them with a `CHECK` constraint.
- `ssot-accidental-copy` `[audit]`: Stop copying mutable parent columns onto child tables; preserve intentional point-in-time snapshots (e.g., invoice prices).
- `ssot-app-only-invariant` `[audit]`: Enforce uniqueness, enums, ranges, and foreign keys in SQL rather than trusting code-only casts (`$type<>()`, code-only enums, FK-less ORM relations).
- `ssot-null-constraints` `[audit]`: Remember `CHECK (x > 0)` passes `NULL` without `NOT NULL`, and standard `UNIQUE` allows multiple `NULL`s (use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index `[PG/SQLite]`).

### 2. Security, multi-tenancy & raw SQL

- `sec-raw-sql-injection` `[audit]`: Parameterize all values; audit unsafe raw-SQL entry points (`$queryRawUnsafe`, `whereRaw`, `FromSqlRaw`, interpolated `.raw()`).
- `sec-composite-tenant-fk` `[audit]`: Enforce co-tenancy across relationships with composite foreign keys `(tenant_id, parent_id)` so child rows cannot reference another tenant's parent.
- `sec-rls-hardening` `[audit]`: On Postgres RLS tables, enforce `USING` and `WITH CHECK`, run under a non-superuser/non-`BYPASSRLS` role, use `NULLIF(current_setting(..., true), '')` with `SET LOCAL`, add `WITH (security_invoker = true)` `[PG15+]` on views over RLS tables, and lock down `SECURITY DEFINER` helpers (`SET search_path = ''`, private schema, `REVOKE EXECUTE`).

### 3. Concurrency, scaling round trips & connections

- `conc-lost-update` `[audit]`: Protect concurrent read-modify-write paths with atomic SQL (`UPDATE ... WHERE ...`), optimistic version checks, or `SELECT ... FOR UPDATE` (plus SQLite `BEGIN IMMEDIATE` for write txns).
- `conc-lock-ordering-retries` `[audit]`: Acquire multi-row locks in deterministic key order to prevent deadlocks, account for InnoDB gap locks under `REPEATABLE READ` `[MySQL]`, and retry transient `40001`/`40P01`/`1213` failures around the whole transaction with bounded attempts.
- `conc-find-or-create-unique` `[audit]`: Verify a real `UNIQUE` constraint backs `get_or_create` / `find_or_create_by` / `firstOrCreate` / `FirstOrCreate` / `connectOrCreate`, and flag helpers that still race without atomic `ON CONFLICT`.
- `rt-n-plus-one` `[audit]`: Eliminate loop queries, serializer/template/GraphQL lazy-loading cascades, and `Promise.all(ids.map(findOne))` with bounded eager loads or single-query SQL.
- `rt-cartesian-explosion` `[audit]`: Replace flat multi-collection `LEFT JOIN` / multi-`Include` / multi-`JOIN FETCH` queries with split queries, `LATERAL`, or aggregated subqueries.
- `rt-bulk-write-loop` `[audit]`: Collapse row-by-row write loops into batched inserts/updates (`UNNEST`, `jsonb_to_recordset`, `CREATE MANY`/bulk APIs), noting any bypassed ORM hooks or validations.
- `rt-tx-external-io` `[audit]`: Keep transactions DB-only; move Stripe/HTTP/email/LLM side effects to a Transactional Outbox with idempotency keys and claim recovery.
- `rt-pool-and-timeouts` `[audit]`: Never instantiate a new DB client/pool per request; attach pool `'error'` listeners; never run `Promise.all` on one transaction connection; configure PgBouncer prepared statements and explicit timeouts (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`, SQLite `WAL` + per-connection `busy_timeout`).
- `rt-app-side-filtering` `[audit]`: Push large-table filtering, sorting, aggregation, existence checks, and streaming exports into SQL instead of buffering full tables in memory.

### 4. Pending migrations & zero-downtime DDL

- `ddl-dsl-blind-spots` `[audit]`: Add DB primitives missing from an ORM schema DSL via custom SQL migrations (and Rails `structure.sql`), and verify `db pull`/push workflows will not drop them.
- `ddl-unsafe-pending` `[audit]`: Review *pending* migrations for silent `DROP`+`ADD` renames, lossy casts, blocking table rewrites (including adding `STORED` generated columns), missing `lock_timeout`, and MySQL implicit DDL commits.
- `ddl-nonblocking-pg` `[audit]`: On large live Postgres tables, build indexes `CONCURRENTLY` (never `IF NOT EXISTS` on retries), add `CHECK`/`FK` with `NOT VALID` → repair stragglers → `VALIDATE` (with `NOT NULL` check bridge on `[PG12–17]`), batch backfills outside DDL transactions, and use expand-and-contract for live drops and `CHECK`/JSON Schema changes.
- `ddl-immutable-and-safe` `[audit]`: Never edit applied migrations; guard destructive commands by target identity/privilege; run DDL over direct connections when session state/advisory locks are needed; test upgrades against realistic legacy rows.

### 5. Modeling, primitives & type soundness

- `model-first-normal-form` `[audit]`: Replace comma-separated lists and numbered columns (`tag1, tag2`) with child/junction tables or native arrays `[PG]` where appropriate.
- `model-polymorphism` `[audit]`: Pick polymorphism by invariants and host support: for variant payloads (no outbound FKs), weigh nullable columns + per-type `CHECK`, JSON Schema `CHECK` (`pg_jsonschema` where available / `JSON_SCHEMA_VALID` `[MySQL 8.0.17+]`), or plain null-safe JSON `CHECK`s; for polymorphic references needing real FKs, use exclusive-arc FKs (respecting MySQL `CHECK` + FK-action limits) or a shared parent rather than FK-less `target_type` + `target_id` (excluding framework-owned tables and long-lived audit logs).
- `model-key-and-partition-hygiene` `[design]`: Declare real FKs (and per-connection `PRAGMA foreign_keys = ON` `[SQLite]`), prevent duplicate join edges via composite PK or `UNIQUE (a_id, b_id)`, prefer monotonic keys (`IDENTITY` / `UUIDv7` `[PG18+]`) on clustered-PK engines (noting Hibernate `IDENTITY` batching), and partition instead of creating per-month/per-tenant tables.
- `model-soft-delete-consequences` `[audit]`: Flag broken `UNIQUE` constraints, leaked deleted rows, or unbounded PII retention on soft-deleted tables rather than the column's existence alone.
- `prim-db-over-hooks` `[design]`: Prefer generated columns, views (`security_invoker`), partial/expression indexes, exclusion constraints `[PG]`, surgical triggers (session-bypass only, no stale-write rollback), `LANGUAGE sql STABLE` functions `[PG]`, and `SKIP LOCKED` queues over fragile ORM hooks.
- `type-boundary-precision` `[audit]`: Prevent silent `BIGINT` truncation past `2^53` (e.g., `mysql2` numbers, `Number(bigint)`, Drizzle `mode: "number"`), `NUMERIC` float/JSON rounding, microsecond cursor truncation through JS `Date` / `Date.parse()`, mixed local/UTC zoneless timestamps, Postgres array `NULL` elements where app types assume non-null, and MySQL `utf8mb3` or non-strict overrides.
- `type-dialect-defaults` `[design]`: Prefer `TIMESTAMPTZ` `[PG]` / UTC `DATETIME(6)` `[MySQL]` / ISO-8601 UTC `[SQLite]`, `SQLite STRICT` for hand-written schemas, lowercase `snake_case` PG identifiers, and `IDENTITY` over `SERIAL`/`MONEY`.

### 6. Query planner, indexing & SQL semantics

- `idx-sargable-and-search` `[audit]`: Keep indexed columns bare in predicates, use expression indexes or range bounds, escape `LIKE` wildcards (`\`, `%`, `_`) instead of unindexed `strpos` (noting `starts_with` `[PG15+]` needs C/`text_pattern_ops`), use FTS/`pg_trgm` only when semantics match, and consider `jsonb_path_ops`, `BRIN`, and `UNION ALL` for cross-column `OR`s.
- `idx-pagination-and-bounds` `[audit]`: Bound list endpoints with `LIMIT`; replace deep `OFFSET` with keyset pagination (tuple predicate on PG, expanded `OR` form on MySQL, with unique tiebreaker and explicit null policy).
- `idx-hygiene` `[audit]`: Index foreign-key columns used in joins/deletes `[PG/SQLite]`, order composite B-tree keys equality-first/range-last, and verify uniqueness, predicates, collation, opclass, and *production* stats before recommending index removal.
- `sql-correctness-traps` `[audit]`: Avoid `NOT IN` over nullable subqueries (state null policy when switching to `NOT EXISTS`), use null-safe inequality (`IS DISTINCT FROM` `[PG]`, `NOT (a <=> b)` `[MySQL]`, `IS NOT` `[SQLite]`), use half-open `[start, end)` timestamp ranges instead of `BETWEEN`, respect `LEFT JOIN` and empty-set aggregate nullability, and match cardinality checks to actual return shapes.
