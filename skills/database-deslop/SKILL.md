---
name: database-deslop
description: Load BEFORE writing, reviewing, or refactoring SQL schemas, migrations, queries, or TypeScript/JavaScript ORM and database driver code across Postgres, MySQL, and SQLite — even for a single table change, migration, or query handler. Use to audit or deslop a TypeScript codebase or PR diff for redundant state, missing transactions, concurrency races, multi-tenant leaks, scaling round trips, JS/TS driver type corruption, unsafe DDL, low-fidelity dev/CI databases, or planner regressions. Not for NoSQL or document-only databases such as MongoDB or DynamoDB, OLAP data-warehouse tuning, or cloud hosting setup.
license: MIT
argument-hint: "[audit|design] [path-or-diff]"
metadata:
  version: "0.1.0"
---

# Database Deslop

Database Deslop audits and guides SQL schemas, migrations, queries, and TypeScript ORM and driver layers across Postgres 14–18, MySQL 8+, and SQLite. Every finding targets a verifiable integrity, concurrency, security, or scaling defect, proposing the smallest native fix in the project's existing stack first and single-statement SQL only where the ORM forces extra scaling work or lacks a primitive.

Load only the reference files needed for the task:

| Reference | Covers | Rules |
| --- | --- | --- |
| [modeling-and-primitives.md](references/modeling-and-primitives.md) | Integrity constraints, polymorphism, keys, soft deletes, composite tenant FKs, RLS, and DB primitives | 3–6, 8–9, 23–27 |
| [orm-and-round-trips.md](references/orm-and-round-trips.md) | Transactions, concurrency, primitive-by-stack matrix, single-statement SQL, and pooler hygiene | 1–2, 7, 10–18 |
| [migrations-and-ddl.md](references/migrations-and-ddl.md) | Custom SQL migrations, pending DDL safety, non-blocking Postgres DDL, expand-and-contract, and prod-parity dev DBs | 19–22 |
| [dialects-and-indexing.md](references/dialects-and-indexing.md) | JS/TS driver-boundary precision, SARGability, keyset pagination, SQL traps, and read-only diagnostics | 28–33 |

And load **only** the per-stack pack(s) matching the repository's dependencies:

- **ORMs & query layers:** [orm/prisma.md](references/orm/prisma.md) · [orm/drizzle.md](references/orm/drizzle.md) · [orm/kysely.md](references/orm/kysely.md) · [orm/knex.md](references/orm/knex.md) · [orm/typeorm.md](references/orm/typeorm.md) · [orm/sequelize.md](references/orm/sequelize.md) · [orm/mikro-orm.md](references/orm/mikro-orm.md) · [orm/reylo.md](references/orm/reylo.md)
- **Drivers:** [driver/pg.md](references/driver/pg.md) · [driver/postgres-js.md](references/driver/postgres-js.md) · [driver/mysql2.md](references/driver/mysql2.md) · [driver/better-sqlite3.md](references/driver/better-sqlite3.md) · [driver/node-sqlite.md](references/driver/node-sqlite.md) · [driver/libsql.md](references/driver/libsql.md)
- **Runtimes & caching:** [runtime/runtimes.md](references/runtime/runtimes.md)

## Audit mode

1. **Respect scope and report first.** If asked to review a PR, branch (`git diff <base>...HEAD`), single migration, or single handler, audit only that scope plus directly referenced schema and config files. Report findings before editing schemas or migrations, and never run destructive operations (`DROP`, `TRUNCATE`, `migrate reset`, `db push --accept-data-loss`) without explicit approval.
2. **Inventory exact versions and topology.** Record the database engine and version, TypeScript ORM/query builder/driver and version, migration tool, dev/CI test DB setup, runtime (Node/Bun/serverless/edge), pooler, and timeouts before judging anything (never read `.env` secrets). If `.deslop.md` or `DATABASE.md` exists at repo root, read it for production engine version, pooler, table sizes, and accepted suppressions. State assumptions explicitly when table size or traffic is unknown.
3. **Apply the noise gate.**
   - Mark every item `(confirmed)` for a provable bug, race, corruption, or scaling pattern backed by a concrete triggering input or interleaving, or `(lead)` when verification requires runtime `EXPLAIN`, production traffic, or table size; never invent round-trip counts from source alone.
   - Honor `[audit]` vs. `[design]` tags: do not report `[design]` defaults as audit findings on existing schemas.
   - Skip already-applied migrations (audit DDL safety on *pending* migrations only; judge modeling on the resulting schema), library-owned internal tables (`_prisma_migrations`, Drizzle journal tables, auth/queue library internals unless modified), vendored/generated code, and documented ADRs or intentional snapshots.
   - Flag round trips only when query count scales with data (N+1, write loops), creates a race, or sits on a measured hot path — never nitpick 2–3 constant queries per request.
   - Prioritize silent structural omissions (missing transactions, wrong client inside `tx`, missing unique constraints behind find-or-create, unscoped tenant queries, missing composite tenant FKs, unbounded lists, unindexed FKs, schema auto-sync in prod, unsafe raw SQL, missing timeouts, sibling-collection Cartesian joins, SQLite-in-test vs. Postgres-in-prod drift) over obvious `SELECT *` nitpicks. If no regression is demonstrated, say so instead of inventing nits.
4. **Keep live diagnostics opt-in and strictly read-only.** Run catalog or plan queries in [dialects-and-indexing.md](references/dialects-and-indexing.md) only when invited against a database. Default to plain `EXPLAIN`; never run `EXPLAIN ANALYZE` on any write statement, and never recommend dropping indexes from dev/staging statistics.
5. **Output format.** Keep findings terse, clickable, and free of preamble, ending with an honest **Coverage** ledger:

```text
### Stack Inventory
Engine & version · TS ORM/driver & version · Migration tool & CI DB · Pooler/timeouts observed

### Findings (ordered by demonstrated impact)
- `path/to/file:line` (#N, confirmed | lead) — **<Rule title>**: Triggering input or interleaving → consequence → smallest in-stack fix → verification.

### Coverage
- Scanned: <files or diff range>
- Inspected & cleared: <specific decoys/sites checked>
- Unknowns that could change verdicts: <none, or exact missing infra fact>
```

## Design mode

1. State the data invariant, null policy, and primary access pattern before choosing tables or types.
2. Pick the simplest representation supported by the target database version and TypeScript stack.
3. Author constraints, indexes, and primitives through the project's migration tool (using custom SQL migrations where the ORM DSL lacks a feature).
4. Pair each claimed invariant with one **accept** test and one **reject** test on a scratch database matching production's engine and major version, plus an upgrade test over realistic legacy rows when changing an existing table.
5. Note rolling-deploy compatibility whenever a migration alters or removes live columns or constraints.

## Rules (ordered by production impact)

Rules tagged `[audit]` apply in both modes; rules tagged `[design]` are defaults for new tables and queries, not audit defects on existing schemas. Load the mapped reference file and matching stack pack above for exact SQL, dialect equivalents, and TypeScript stack fixes.

### Integrity & transactions

1. **Wrap multi-write units in a transaction** `[audit]`: Wrap multi-write business units in a transaction; never pass the outer `db`/`pool`/`sql` client inside a `tx` callback, avoid `forEach(async ...)` or swallowed errors inside Postgres transactions, keep `better-sqlite3` transaction callbacks synchronous, and use `batch()` on stateless HTTP drivers (D1, Neon HTTP).
2. **Disable schema auto-sync in production** `[audit]`: Disable schema auto-sync (`synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, `prisma db push`, `drizzle-kit push`) against shared or production databases.
3. **Replace derived columns and redundant flags** `[audit]`: Replace app-maintained derived columns (`total_cents`, `full_name`) and contradictory boolean/timestamp pairs (`is_verified` + `verified_at`) with queries, views, generated columns (`VIRTUAL` `[PG18+]` when unindexed, `STORED` when indexed), measured materialized views `[PG]`, or `CHECK`-bound pairs.
4. **Don't copy mutable parent columns** `[audit]`: Stop copying mutable parent columns onto child tables; preserve intentional point-in-time snapshots (e.g., invoice prices).
5. **Enforce invariants in SQL, not just TypeScript** `[audit]`: Enforce uniqueness, enums, ranges, and foreign keys in SQL rather than trusting TypeScript-only types (`$type<>()`, Drizzle `text({ enum })`, Prisma/Drizzle FK-less relations, hand-written Kysely interfaces).
6. **Guard `CHECK` and `UNIQUE` against `NULL`** `[audit]`: Remember `CHECK (x > 0)` passes `NULL` without `NOT NULL`, and standard `UNIQUE` allows multiple `NULL`s (use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index `[PG/SQLite]`).

### Security & multi-tenancy

7. **Parameterize every raw-SQL entry point** `[audit]`: Parameterize all values, allowlist dynamic identifiers (`ORDER BY`), reject raw request spreads into ORM `where:`/`data:`, guard `undefined` filters on Prisma/Drizzle, and audit unsafe raw-SQL entry points (`$queryRawUnsafe`, `sql.raw(...)`, `sql.unsafe(...)`, interpolated `knex.raw()` / `query()`).
8. **Enforce multi-tenancy with composite FKs** `[audit]`: Scope every by-id read, update, delete, and shared cache key to the session tenant, and enforce co-tenancy across relationships with composite foreign keys `(tenant_id, parent_id)` (using `ON DELETE SET NULL (parent_id)` `[PG15+]` when nullable so `tenant_id` is not nulled).
9. **Harden Postgres RLS, views, and `SECURITY DEFINER`** `[audit]`: On Postgres RLS tables, enable **and** `FORCE ROW LEVEL SECURITY` (table owners bypass RLS without `FORCE`), enforce `USING` and `WITH CHECK`, run under a non-superuser/non-`BYPASSRLS` role, use `NULLIF(current_setting(..., true), '')` with `SET LOCAL`, add `WITH (security_invoker = true)` `[PG15+]` on views over RLS tables, and lock down `SECURITY DEFINER` helpers (`SET search_path = ''`, private schema, `REVOKE EXECUTE`).

### Concurrency, round trips, & connections

10. **Prevent lost updates on read-modify-write** `[audit]`: Protect concurrent read-modify-write paths with atomic SQL (`UPDATE ... WHERE ...`), explicit optimistic `WHERE version = $v` checks (note TypeORM `@VersionColumn` does not filter `.save()` by previous version), or `SELECT ... FOR UPDATE` (plus SQLite `BEGIN IMMEDIATE` for write txns).
11. **Order multi-row locks and retry whole transactions** `[audit]`: Acquire multi-row locks in deterministic key order to prevent deadlocks, account for InnoDB gap locks under `REPEATABLE READ` `[MySQL]`, retry transient `40001`/`40P01`/`1213` failures around the whole transaction with bounded attempts, and use transaction-scoped idempotency keys for post-commit retries.
12. **Back find-or-create with unique constraints** `[audit]`: Verify a real `UNIQUE` constraint backs `findOrCreate` / `connectOrCreate` / `upsert`, match `ON CONFLICT` targets to exact partial/expression indexes, handle 0 rows from `DO NOTHING RETURNING`, and never use `INSERT OR REPLACE` / `REPLACE INTO` on parent tables with cascading children.
13. **Eliminate N+1 query loops** `[audit]`: Eliminate loop queries, serializer/GraphQL resolver lazy-loading cascades, and `Promise.all(ids.map(findOne))` with bounded eager loads or single-query SQL.
14. **Split multi-collection Cartesian joins** `[audit]`: Replace flat multi-collection `LEFT JOIN`s (TypeORM multi-`relations`, Sequelize `hasMany` without `separate: true`, MikroORM `LoadStrategy.JOINED`) with split queries, `LATERAL`, or aggregated subqueries.
15. **Batch row-by-row write loops** `[audit]`: Collapse row-by-row write loops into batched inserts/updates (`UNNEST`, `jsonb_to_recordset`, `createMany` / `bulkCreate` / multi-row `.values()`), noting any bypassed ORM hooks or validations.
16. **Keep external I/O out of transactions** `[audit]`: Keep Stripe, email, LLM, and HTTP calls out of `BEGIN ... COMMIT` (call after commit with an idempotency key, or use a Transactional Outbox with lease recovery when crash-after-commit recovery is required).
17. **Share pools, handle errors, and set timeouts** `[audit]`: Reuse one pool per Node process (exception: Cloudflare Workers require a per-request client inside `fetch`, and Hyperdrive supports prepared statements), attach `'error'` listeners, release checked-out clients in `finally`, verify TLS certificates (flag `rejectUnauthorized: false`), configure transaction poolers (`prepare: false` on PgBouncer when required), and set explicit timeouts.
18. **Filter, sort, and aggregate in SQL** `[audit]`: Push large-table filtering, sorting, and aggregation into SQL rather than fetching whole tables into JS memory; stream multi-megabyte exports.

### Migrations, dev parity, & DDL

19. **Add missing SQL primitives via custom migrations** `[audit]`: Author `CHECK` constraints, partial/expression indexes, generated columns, exclusion constraints, triggers, views, and RLS policies via custom SQL migrations when the ORM DSL cannot express them, and keep them intact across introspection/push cycles.
20. **Audit pending DDL for renames, casts, and rewrites** `[audit]`: Inspect pending migrations for silent `DROP`+`ADD` renames, lossy casts, blocking table rewrites (including adding `STORED` generated columns; note PG 18 `VIRTUAL` columns cannot be indexed), missing `lock_timeout` inside `BEGIN ... COMMIT`, non-existent Postgres `IF NOT EXISTS` forms (`ADD CONSTRAINT`/`CREATE POLICY`/`CREATE TYPE`), PG same-tx new enum values, MariaDB-only MySQL syntax (`RETURNING`, `CREATE INDEX IF NOT EXISTS`), and MySQL implicit DDL commits.
21. **Build Postgres indexes and constraints non-blockingly** `[audit]`: On large live Postgres tables, build indexes `CONCURRENTLY` (never `IF NOT EXISTS` on retries), add `CHECK`/`FK` with `NOT VALID` → repair stragglers → `VALIDATE` (with `NOT NULL` check bridge on `[PG12–17]`), batch backfills outside DDL transactions, and use expand-and-contract (with a writer-drain barrier before backfilling) for live drops and `CHECK`/JSON Schema changes.
22. **Keep migrations immutable and mirror prod in dev** `[audit]`: Never edit applied migrations; mirror production's engine, major version, extensions, and non-superuser roles in dev/test databases (no SQLite-in-test / Postgres-in-prod swaps or mocked-out DB tests); test pending upgrades against realistic legacy rows; guard destructive commands by target identity/privilege and use direct connections when DDL needs session state or advisory locks.

### Modeling, primitives, & types

23. **Enforce First Normal Form** `[audit]`: Replace comma-separated lists and numbered columns (`tag1, tag2`) with child/junction tables or native arrays `[PG]` where appropriate.
24. **Use sound polymorphism patterns** `[audit]`: Pick polymorphism by invariants and host support: for variant payloads (no outbound FKs), weigh nullable columns + per-type `CHECK`, JSON Schema `CHECK` (`pg_jsonschema` where available / `JSON_SCHEMA_VALID` `[MySQL 8.0.17+]`), or plain null-safe JSON `CHECK`s; for polymorphic references needing real FKs, use exclusive-arc FKs (noting MySQL `CHECK` rejects mutating FK actions like `ON DELETE SET NULL`, while allowing `RESTRICT`/`CASCADE`) or a shared parent rather than FK-less `target_type` + `target_id` (excluding library-owned tables and append-only audit logs).
25. **Declare real FKs, join uniqueness, and monotonic keys** `[design]`: Declare real FKs with intentional `ON DELETE` actions (noting `better-sqlite3` 13+ and `node:sqlite` enable `foreign_keys = 1` by default), prevent duplicate join edges via composite PK or `UNIQUE (a_id, b_id)`, prefer monotonic keys (`IDENTITY` / `UUIDv7` `[PG18+]`) on clustered-PK engines, and partition instead of creating per-month/per-tenant tables.
26. **Fix uniqueness and PII retention on soft deletes** `[audit]`: Flag broken `UNIQUE` constraints, leaked deleted rows, or unbounded PII retention on soft-deleted tables rather than the column's existence alone.
27. **Prefer database primitives over ORM hooks** `[design]`: Prefer generated columns, views (`security_invoker`), partial/expression indexes, exclusion constraints `[PG]`, surgical triggers (session-bypass on PG; column-scoped `AFTER UPDATE OF ...` on SQLite so stale saves and `recursive_triggers = ON` stay safe; native `ON UPDATE CURRENT_TIMESTAMP(6)` on MySQL), `LANGUAGE sql STABLE` functions `[PG]`, and `SKIP LOCKED` queues over fragile ORM hooks.
28. **Prevent `BIGINT`, decimal, and timestamp truncation** `[audit]`: Prevent silent `BIGINT` truncation past `2^53 - 1` (`mysql2`, `better-sqlite3` without `.safeIntegers(true)`, `pg` `setTypeParser(20, Number)`, Drizzle `mode: "number"`) and `node:sqlite` `RangeError` (`readBigInts: true`), `pg` string `int8`/`count(*)` and local-midnight `DATE` shifts, `NUMERIC`/`DECIMAL` float/JSON rounding, microsecond cursor truncation through JS `Date`, mixed local/UTC zoneless timestamps, case/collation uniqueness surprises (PG `lower(email)` vs MySQL `utf8mb4_0900_as_cs`), Postgres array `NULL` elements, and MySQL `utf8mb3` or non-strict overrides.
29. **Use sound dialect types and `snake_case` names** `[design]`: Prefer `TIMESTAMPTZ` `[PG]` / UTC `DATETIME(6)` `[MySQL]` / ISO-8601 UTC `[SQLite]`, `SQLite STRICT` for hand-written schemas, lowercase `snake_case` PG identifiers, and `IDENTITY` over `SERIAL`/`MONEY`.

### Indexing & SQL queries

30. **Keep predicates SARGable and escape `LIKE` wildcards** `[audit]`: Keep indexed columns bare in predicates, use expression indexes or range bounds, escape `LIKE` wildcards (`\`, `%`, `_`) instead of unindexed `strpos` (noting `starts_with` `[PG15+]` needs C/`text_pattern_ops`), use FTS/`pg_trgm` only when semantics match, and consider `jsonb_path_ops`, `BRIN`, and `UNION ALL` for cross-column `OR`s.
31. **Bound list queries and use keyset pagination** `[audit]`: Bound list endpoints with `LIMIT`; replace deep `OFFSET` with keyset pagination (tuple predicate on PG, expanded `OR` form on MySQL for `type: range` instead of `type: index`, with unique tiebreaker and explicit null policy).
32. **Index foreign keys and check prod stats before drops** `[audit]`: Index foreign-key columns used in joins/deletes `[PG/SQLite]`, order composite B-tree keys equality-first/range-last, and verify uniqueness, predicates, collation, opclass, and *production* stats before recommending index removal.
33. **Avoid `NOT IN (NULL)`, `BETWEEN`, and nullability traps** `[audit]`: Avoid `NOT IN` over nullable subqueries (state null policy when switching to `NOT EXISTS`), use null-safe inequality (`IS DISTINCT FROM` `[PG]`, `NOT (a <=> b)` `[MySQL]`, `IS NOT` `[SQLite]`), use half-open `[start, end)` timestamp ranges instead of `BETWEEN`, respect `LEFT JOIN` and empty-set aggregate nullability, and match cardinality checks to actual return shapes.
