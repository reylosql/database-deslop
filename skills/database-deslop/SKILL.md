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
| [modeling-and-primitives.md](references/modeling-and-primitives.md) | Integrity constraints, polymorphism, keys, soft deletes, composite tenant FKs, RLS, and DB primitives | 1–10, 32–33 |
| [migrations-and-ddl.md](references/migrations-and-ddl.md) | Custom SQL migrations, pending DDL safety, non-blocking Postgres DDL, expand-and-contract, and prod-parity dev DBs | 12–16 |
| [dialects-and-indexing.md](references/dialects-and-indexing.md) | JS/TS driver-boundary precision, SARGability, keyset pagination, SQL traps, and read-only diagnostics | 11, 17–20 |
| [orm-and-round-trips.md](references/orm-and-round-trips.md) | Transactions, concurrency, primitive-by-stack matrix, single-statement SQL, and pooler hygiene | 21–31 |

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

## Rules

Rules tagged `[audit]` apply in both modes. Rules tagged `[design]` are defaults for new tables and queries, not audit defects on existing schemas. Load the mapped reference file and matching stack pack above for exact SQL, dialect equivalents, and TypeScript stack fixes.

### Schema & modeling

1. **Enforce invariants in SQL, not just TypeScript** `[audit]`: Put uniqueness, enums, ranges, and foreign keys in the schema. TypeScript casts (`$type<>()`, Drizzle `text({ enum })`, FK-less ORM relations, hand-written Kysely interfaces) emit zero SQL constraints.
2. **Replace derived columns and redundant flags** `[audit]`: Cut app-maintained totals (`total_cents`, `full_name`) and contradictory flag pairs (`is_verified` + `verified_at`). Compute them in queries, views, or generated columns (`VIRTUAL` `[PG18+]` unindexed, `STORED` indexed), or bind flag pairs with a `CHECK`.
3. **Don't copy mutable parent columns** `[audit]`: Join to the parent table instead of copying mutable fields onto children. Keep copies only for intentional point-in-time snapshots like invoice prices.
4. **Guard `CHECK` and `UNIQUE` against `NULL`** `[audit]`: `CHECK (x > 0)` passes `NULL` unless the column is `NOT NULL`. Standard `UNIQUE` allows multiple `NULL`s too; use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index `[PG/SQLite]`.
5. **Enforce First Normal Form** `[audit]`: Replace comma-separated lists and numbered columns (`tag1, tag2`) with child or junction tables. Use native arrays `[PG]` only when the values never need foreign keys or per-element metadata.
6. **Use sound polymorphism patterns** `[audit]`: Skip FK-less `target_type` + `target_id` bags (except audit logs and library tables). For variant payloads without outbound FKs, use nullable columns with a per-type `CHECK`, a JSON Schema `oneOf` `CHECK` (`pg_jsonschema` / `JSON_SCHEMA_VALID` `[MySQL 8.0.17+]`), or null-safe JSON `CHECK`s. For polymorphic references needing real FKs, use exclusive-arc FKs (noting MySQL `CHECK` allows `RESTRICT`/`CASCADE` but rejects `ON DELETE SET NULL`) or a shared parent table.
7. **Declare real FKs, join uniqueness, and monotonic keys** `[design]`: Declare foreign keys with explicit `ON DELETE` actions (`better-sqlite3` 13+ and `node:sqlite` already enable `foreign_keys = 1`). Prevent duplicate join rows with a composite PK or `UNIQUE (a_id, b_id)`. Prefer monotonic keys (`IDENTITY` or `UUIDv7` `[PG18+]`) on clustered-PK engines, and partition instead of creating per-month or per-tenant tables.
8. **Fix uniqueness and PII retention on soft deletes** `[audit]`: Soft deletes break plain `UNIQUE` constraints on re-signup, leak deleted rows into queries, and retain PII forever. Audit those defects directly (or hard-delete into an archive table) instead of flagging `deleted_at` on sight.
9. **Prefer database primitives over ORM hooks** `[design]`: Use generated columns, `security_invoker` views, partial and expression indexes, exclusion constraints `[PG]`, `LANGUAGE sql STABLE` functions `[PG]`, and `SKIP LOCKED` queues instead of brittle ORM hooks. Keep triggers surgical: session-bypass on PG, column-scoped `AFTER UPDATE OF ...` on SQLite (safe under stale saves and `recursive_triggers`), and native `ON UPDATE CURRENT_TIMESTAMP(6)` on MySQL.
10. **Use sound dialect types and `snake_case` names** `[design]`: Use `TIMESTAMPTZ` `[PG]`, UTC `DATETIME(6)` `[MySQL]`, and ISO-8601 UTC `[SQLite]`. Add `STRICT` on hand-written SQLite tables, keep Postgres identifiers lowercase `snake_case`, and pick `IDENTITY` over `SERIAL` or `MONEY`.
11. **Prevent `BIGINT`, decimal, and timestamp truncation** `[audit]`: JS `Number` silently rounds 64-bit IDs past `2^53 - 1` (`mysql2`, `better-sqlite3` without `.safeIntegers(true)`, `pg` `setTypeParser(20, Number)`, Drizzle `mode: "number"`) and throws `RangeError` in `node:sqlite` without `readBigInts: true`. Watch `pg` string `int8`/`count(*)`, `pg` local-midnight `DATE` shifts, float rounding on `NUMERIC`, JS `Date` microsecond cursor truncation, zoneless timestamps, PG `lower(email)` vs MySQL collation uniqueness, PG array `NULL`s, and MySQL `utf8mb3`.

### Migrations & DDL

12. **Add missing SQL primitives via custom migrations** `[audit]`: When your ORM DSL lacks `CHECK` constraints, partial or expression indexes, generated columns, exclusion constraints, triggers, views, or RLS, author them in custom SQL migrations. Keep them intact across introspection and push cycles.
13. **Build Postgres indexes and constraints non-blockingly** `[audit]`: On large live Postgres tables, create indexes `CONCURRENTLY` (never `IF NOT EXISTS` on retries). Add `CHECK` and FK constraints `NOT VALID`, repair stragglers, then `VALIDATE` (using a `CHECK` bridge for `NOT NULL` on `[PG12–17]`). Batch backfills outside DDL transactions, and use expand-and-contract with a writer-drain barrier before backfilling.
14. **Audit pending DDL for renames, casts, and rewrites** `[audit]`: Read every pending migration before running it. Catch silent `DROP`+`ADD` renames, lossy casts, full-table rewrites (including `STORED` generated columns; PG 18 `VIRTUAL` columns cannot be indexed), missing `lock_timeout` inside `BEGIN ... COMMIT`, invalid Postgres `IF NOT EXISTS` forms (`ADD CONSTRAINT`, `CREATE POLICY`, `CREATE TYPE`), same-tx PG enum values, MariaDB-only MySQL syntax (`RETURNING`, `CREATE INDEX IF NOT EXISTS`), and MySQL implicit DDL commits.
15. **Keep migrations immutable and mirror prod in dev** `[audit]`: Never edit an applied migration. Mirror production's engine, major version, extensions, and non-superuser roles in dev and CI — no SQLite-in-test vs. Postgres-in-prod swaps or mocked DB tests. Test pending upgrades on realistic legacy rows, guard destructive commands by target identity, and run DDL over direct connections.
16. **Disable schema auto-sync in production** `[audit]`: Never run `synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, `prisma db push`, or `drizzle-kit push` against shared or production databases. Deploy versioned SQL migrations instead.

### Queries & indexing

17. **Avoid `NOT IN (NULL)`, `BETWEEN`, and nullability traps** `[audit]`: `NOT IN` over a nullable subquery returns zero rows when any value is `NULL`; use `NOT EXISTS` with an explicit null policy. Use null-safe inequality (`IS DISTINCT FROM` `[PG]`, `NOT (a <=> b)` `[MySQL]`, `IS NOT` `[SQLite]`), half-open `[start, end)` timestamp ranges instead of `BETWEEN`, and check `LEFT JOIN`, empty-set aggregate, and cardinality nullability.
18. **Keep predicates SARGable and escape `LIKE` wildcards** `[audit]`: Keep indexed columns bare in `WHERE` clauses, or back wrapped expressions with expression indexes or range bounds. Escape `LIKE` wildcards (`\`, `%`, `_`) instead of unindexed `strpos` (`starts_with` `[PG15+]` needs C/`text_pattern_ops`). Use FTS or `pg_trgm` only when semantics match, and consider `jsonb_path_ops`, `BRIN`, and `UNION ALL` for cross-column `OR`s.
19. **Bound list queries and use keyset pagination** `[audit]`: Put an upper `LIMIT` on every list endpoint. Replace deep `OFFSET` with keyset seek using a unique tiebreaker and explicit null policy — tuple predicates on PG, expanded `OR` on MySQL for `type: range` instead of `type: index`.
20. **Index foreign keys and check prod stats before drops** `[audit]`: Index foreign-key columns used in joins and parent deletes `[PG/SQLite]`. Order composite B-tree keys equality-first, range-last. Verify uniqueness, predicates, collation, opclass, and *production* stats before ever recommending an index drop.
21. **Eliminate N+1 query loops** `[audit]`: Replace loop queries, serializer or GraphQL resolver cascades, and `Promise.all(ids.map(findOne))` with bounded eager loads or a single set-based query.
22. **Split multi-collection Cartesian joins** `[audit]`: Flat `LEFT JOIN`s across sibling to-many relations multiply rows exponentially (TypeORM multi-`relations`, Sequelize `hasMany` without `separate: true`, MikroORM `LoadStrategy.JOINED`). Split them into separate queries, `LATERAL`, or aggregated subqueries.
23. **Batch row-by-row write loops** `[audit]`: Collapse per-row insert and update loops into batched statements (`UNNEST`, `jsonb_to_recordset`, `createMany`, `bulkCreate`, multi-row `.values()`). Note any bypassed ORM hooks or validations.
24. **Filter, sort, and aggregate in SQL** `[audit]`: Push filtering, sorting, and aggregation on large tables into the database instead of pulling whole tables into JS memory. Stream multi-megabyte exports.

### Transactions & concurrency

25. **Wrap multi-write units in a transaction** `[audit]`: Wrap multi-write units in one transaction. Never pass the outer `db`, `pool`, or `sql` handle inside a `tx` callback. Skip `forEach(async ...)` and swallowed errors inside Postgres transactions, keep `better-sqlite3` callbacks synchronous, and use `batch()` on stateless HTTP drivers (D1, Neon HTTP).
26. **Prevent lost updates on read-modify-write** `[audit]`: Guard read-modify-write flows with atomic `UPDATE ... WHERE ...`, explicit optimistic `WHERE version = $v` checks (TypeORM `@VersionColumn` does not check the previous version on `.save()`), or `SELECT ... FOR UPDATE`. On SQLite, open write transactions with `BEGIN IMMEDIATE`.
27. **Back find-or-create with unique constraints** `[audit]`: Every `findOrCreate`, `connectOrCreate`, and `upsert` needs a real `UNIQUE` constraint behind it. Match `ON CONFLICT` targets to exact partial or expression indexes, handle empty results from `DO NOTHING RETURNING`, and never use `INSERT OR REPLACE` or `REPLACE INTO` on parent tables with cascading children.
28. **Order multi-row locks and retry whole transactions** `[audit]`: Lock multiple rows in deterministic key order to avoid deadlocks, and watch InnoDB gap locks under `REPEATABLE READ` `[MySQL]`. Retry transient `40001`, `40P01`, and `1213` failures around the whole transaction with bounded attempts, and use transaction-scoped idempotency keys for post-commit retries.
29. **Keep external I/O out of transactions** `[audit]`: Never call Stripe, email, LLM, or HTTP APIs inside `BEGIN ... COMMIT`. Call them after commit with an idempotency key, or use a Transactional Outbox with lease recovery when crash safety matters.
30. **Share pools, handle errors, and set timeouts** `[audit]`: Reuse one pool per Node process — except on Cloudflare Workers, which require a per-request client inside `fetch` (and Hyperdrive supports prepared statements). Attach `'error'` listeners, release checked-out clients in `finally`, reject `rejectUnauthorized: false` TLS, set `prepare: false` on PgBouncer when needed, and configure explicit timeouts.

### Security & multi-tenancy

31. **Parameterize every raw-SQL entry point** `[audit]`: Parameterize every value and allowlist dynamic identifiers (`ORDER BY`). Never spread raw request objects into ORM `where:` or `data:`, guard `undefined` filters on Prisma and Drizzle, and audit raw escape hatches (`$queryRawUnsafe`, `sql.raw(...)`, `sql.unsafe(...)`, interpolated `knex.raw()` / `query()`).
32. **Enforce multi-tenancy with composite FKs** `[audit]`: Scope every by-id read, update, delete, and shared cache key to the session tenant. Enforce co-tenancy in the schema with composite foreign keys `(tenant_id, parent_id)`, using `ON DELETE SET NULL (parent_id)` `[PG15+]` when nullable so `tenant_id` stays intact.
33. **Harden Postgres RLS, views, and `SECURITY DEFINER`** `[audit]`: Enable **and** `FORCE ROW LEVEL SECURITY` (owners bypass RLS without `FORCE`), write both `USING` and `WITH CHECK`, and run under a non-superuser/non-`BYPASSRLS` role. Read tenant settings via `NULLIF(current_setting(..., true), '')` with `SET LOCAL`, mark views over RLS tables `WITH (security_invoker = true)` `[PG15+]`, and lock down `SECURITY DEFINER` helpers (`SET search_path = ''`, private schema, `REVOKE EXECUTE`).
