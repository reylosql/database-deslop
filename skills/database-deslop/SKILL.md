---
name: database-deslop
description: Load BEFORE writing, reviewing, or refactoring SQL schemas, migrations, queries, or TypeScript/JavaScript ORM and database driver code across Postgres, MySQL, and SQLite — even for a single table change, migration, or query handler. Use to audit or deslop a TypeScript codebase or PR diff for weak data models, unsafe DDL, missing transactions, concurrency races, unauthorized or cross-tenant data access, unsafe retries and queues, scaling round trips, JS/TS driver type corruption, low-fidelity dev/CI databases, or planner regressions. Not for NoSQL or document-only databases such as MongoDB or DynamoDB, OLAP data-warehouse tuning, or cloud hosting setup.
license: MIT
argument-hint: "[audit|design] [path-or-diff]"
metadata:
  version: "0.2.0"
---

# Database Deslop

Database Deslop audits and guides SQL schemas, migrations, queries, and TypeScript ORM and driver layers across Postgres 14–18, MySQL 8+, and SQLite. A sound data model is the first defense: when the schema enforces the invariants, the code around it can only be so wrong. Every finding names a verifiable integrity, concurrency, security, or scaling defect and the smallest native fix in the project's existing stack.

Load only the reference files the task needs:

| Reference | Covers | Rules |
| --- | --- | --- |
| [modeling-and-primitives.md](references/modeling-and-primitives.md) | Invariants, single source of truth, `NULL` traps, polymorphism, `ON DELETE`, soft deletes, keys, and DB primitives | 1–6, 8–11 |
| [migrations-and-ddl.md](references/migrations-and-ddl.md) | Custom SQL migrations, how each tool wraps transactions, pending DDL review, non-blocking Postgres DDL, expand-and-contract, and prod-parity dev DBs | 12–16 |
| [access-and-tenancy.md](references/access-and-tenancy.md) | Authorizing by-id access, tenant identity, filters that widen, raw SQL, composite tenant FKs, and RLS | 17–22 |
| [transactions-and-concurrency.md](references/transactions-and-concurrency.md) | Transaction scope, guarded writes, check-then-act, quotas, upserts, retries and idempotency, queues, side effects, and pools | 23–31 |
| [dialects-and-indexing.md](references/dialects-and-indexing.md) | Driver-boundary decoding, SQL null and range traps, SARGability, keyset pagination, FK indexes, and read-only diagnostics | 7, 32–35 |
| [orm-and-round-trips.md](references/orm-and-round-trips.md) | N+1, write loops, sibling-collection joins, and single-statement SQL replacements | 36–37 |

Then load **only** the packs matching the repository's engine and dependencies:

- **ORMs & query layers:** [orm/prisma.md](references/orm/prisma.md) · [orm/drizzle.md](references/orm/drizzle.md) · [orm/kysely.md](references/orm/kysely.md) · [orm/knex.md](references/orm/knex.md) · [orm/typeorm.md](references/orm/typeorm.md) · [orm/sequelize.md](references/orm/sequelize.md) · [orm/mikro-orm.md](references/orm/mikro-orm.md) · [orm/reylo.md](references/orm/reylo.md)
- **Drivers:** [driver/pg.md](references/driver/pg.md) · [driver/postgres-js.md](references/driver/postgres-js.md) · [driver/mysql2.md](references/driver/mysql2.md) · [driver/better-sqlite3.md](references/driver/better-sqlite3.md) · [driver/node-sqlite.md](references/driver/node-sqlite.md) · [driver/libsql.md](references/driver/libsql.md) · [driver/supabase-js.md](references/driver/supabase-js.md) · [driver/planetscale.md](references/driver/planetscale.md)
- **Dialects:** [dialect/mysql.md](references/dialect/mysql.md) · [dialect/sqlite.md](references/dialect/sqlite.md) (the core guides use Postgres as the reference dialect)
- **Runtimes & caching:** [runtime/runtimes.md](references/runtime/runtimes.md) (not needed for embedded SQLite with no pool)

## Audit mode

1. **Set the scope.** Audit a PR, branch (`git diff <base>...HEAD`), migration, or handler with the schema and config it touches. Report before editing, and never run destructive operations (`DROP`, `TRUNCATE`, `migrate reset`, `db push --accept-data-loss`) without explicit approval.
   - Everything the diff **adds** (tables, columns, constraints, indexes, migrations) gets the full standard, `[design]` rules included: new schema is where modeling is cheapest to get right.
   - Existing schema gets the `[audit]` rules, plus the full standard for an existing column the new code starts to depend on, and for every writer of a column whose meaning the diff changes (a new enum state or "X implies Y" invariant).
   - Hand-run SQL scripts, scheduler definitions (`cron.schedule`), and the migration helpers a new migration calls are in scope like migrations.
   - To find recent schema changes, list commits on the migrations path (`gh api repos/<o>/<r>/commits?path=<dir>`); a page of recent PRs can span only days.
2. **Inventory the stack and its guards.** Never read `.env` secrets. State assumptions when table size or traffic is unknown.
   - The engine and version, the migration tool and how it wraps transactions, the URL migrations use (direct or pooler) and whether they set `lock_timeout`, the dev/CI database, runtime, pooler, and timeouts.
   - Every client construction site (ORM client, query builder, pool) with its extensions and settings, and which code paths reach which driver: a guard holds only on the client that installs it. A library adapter gets one row per connection mode (local file, in-memory, replica, remote).
   - The repo's own rules and guards: `.deslop.md`, `DATABASE.md`, `AGENTS.md`/`CLAUDE.md`, database skills, migration lints, runtime tripwires, and legacy baselines (audit the grandfathered files first).
3. **Decide which migrations are pending, and say how.** Audit DDL safety on pending migrations only, and judge modeling on the resulting schema.
   - With database access, compare the migration table with the files. Without it, files the diff adds are pending, and a branch that deploys on merge has applied everything on it.
   - A PR already merged, or applied by hand before merge (a SQL editor, an MCP apply), is judged as of the PR; fixes go in new migrations.
   - In software users upgrade themselves (self-hosted apps, release trains), a merged migration is still pending for some installs: judge it as pending, and fix in the helpers or a later repairing migration.
   - Bespoke runner steps (upgrade commands, per-tenant steps) and a library adapter's startup DDL (`init()`) are migrations: check each step is guarded and that two processes starting at once can't both run a non-idempotent one.
   - With no migration files (PlanetScale deploy requests), DDL is reviewed in the deploy request: record its id, or that the repository can't show it.
4. **Hunt where the defects live.** In a diff, start with the new schema and migrations. In a whole repository, start with entry points that resolve identity or move money and state (webhooks, billing, tokens, crons, queues), then transactions, lists, and schema. Compare each path with a sibling that does the same job correctly. Each reference section carries **Find** recipes and **Clear** guards.
5. **Apply the noise gate.**
   - `(confirmed)`: a concrete triggering input or interleaving proves the bug. A race is confirmed when nothing in code or schema prevents it; state its precondition (concurrent requests, overlapping crons, a user enabling an optional provider). Tag `· rare` when it needs a fault (a lost `COMMIT` acknowledgement, a handler outliving its lease) and `· minor` when its consequence is small. A cost that scales with data (unbounded list, N+1) is confirmed with the size dependence stated.
   - `(lead)`: verification needs `EXPLAIN`, production traffic, or table size, or a schema safeguard is missing while every current writer enforces it. Never invent round-trip counts from source alone.
   - Report a stack-wide choice (`relationMode = "prisma"`) or a schema-wide gap (every enum without a `CHECK`) once, naming the first tables to fix. A repository-wide convention (unit-less epochs, paired `amount` + `raw_amount`) is no finding; a writer that breaks it is. In a family of adapters built from one definition, compare each one's constraints with its siblings'.
   - Skip applied DDL except the state it leaves (an `INVALID` index, a never-validated `NOT VALID` constraint: a lead with its catalog query), vendored or generated code, and documented intentional choices (a documented known failure is still a finding).
   - Skip library-owned tables (`_prisma_migrations`, Drizzle journals, Supabase's `auth`, `storage`, `cron`, and `supabase_migrations`, auth and queue internals). When the diff creates a library's table, audit what the repository controls (indexes, defaults, uniques, FK actions). When correctness rests on a library queue or lock, read its claim and completion logic once at the locked version.
   - Credit enforced guards: verify once that a tripwire, lint, or CI job covers the rule, then list it as cleared instead of re-auditing every call site.
   - Flag round trips only when the count scales with data, creates a race, or sits on a measured hot path. If no defect is demonstrated, say so instead of inventing nits.
6. **Keep live diagnostics opt-in and strictly read-only.** Run catalog or plan queries from [dialects-and-indexing.md](references/dialects-and-indexing.md) only when invited against a database. Default to plain `EXPLAIN`; never run `EXPLAIN ANALYZE` on a write, and never recommend dropping indexes from dev or staging statistics.
7. **Output format.** Keep findings terse, clickable, and free of preamble, and end with an honest **Coverage** ledger. Blocks for several PRs in one repository share one Stack Inventory, and a finding that spans files may break its body into a sub-list:

```text
### Stack Inventory
Engine & version · ORM/driver & version per client · Migration tool & how it wraps transactions · CI DB · Pooler/timeouts · Guards observed

### Findings (ordered by demonstrated impact)
Verdict: <one line on the data model's overall soundness>
- `path/to/file:line` (#N, confirmed | confirmed · rare | lead) — **<Rule title>**: Triggering input or interleaving → consequence → smallest in-stack fix → verification.
- `query.sql:line ← caller.ts:line` (#N+#M, confirmed) — **<Rule title>**: …
- `path:line` (#—, lead · pre-existing) — **<Defect no rule names>**: … (a multi-statement fix goes in a SQL block under the finding; name the fix site when it is a shared helper)

### Coverage
- Scanned: <files or diff range>
- Full standard applied to: <tables and columns the diff adds>; audit rules only: <existing tables touched>
- Library code read: <package@version → files>, or none
- Pending migrations: <which, and the method used to decide>
- Inspected & cleared: <specific decoys and sites checked>
- Cleared by guard: <rule → the tripwire, lint, or CI job that enforces it>
- Pattern sweep only: <rules covered by search rather than reading>
- Unknowns that could change verdicts: <none, or exact missing infra fact>
```

## Design mode

1. State the data invariant, null policy, and primary access pattern before choosing tables or types.
2. Pick the simplest representation supported by the target database version and TypeScript stack.
3. Author constraints, indexes, and primitives through the project's migration tool, using custom SQL migrations where the ORM DSL lacks a feature.
4. Pair each claimed invariant with one **accept** test and one **reject** test on a scratch database matching production's engine and major version, plus an upgrade test over realistic legacy rows when changing an existing table.
5. Note rolling-deploy compatibility whenever a migration alters or removes live columns or constraints.

## Rules

Rules tagged `[audit]` apply to all code in scope. Rules tagged `[design]` apply in design mode and to every table, column, and query a diff adds, but are not defects on existing schema. Load the mapped reference and matching packs for exact SQL, dialect equivalents, and stack fixes.

### Schema & modeling

1. **Enforce invariants in SQL, not in TypeScript or ORM hooks** `[audit]`: Put uniqueness, enums, ranges, and foreign keys in the schema. TypeScript casts (`$type<>()`, Drizzle `text({ enum })`, FK-less ORM relations, hand-written Kysely interfaces) and ORM hooks, middleware, or query extensions emit no constraint, and bulk writes, raw SQL, and other clients bypass them.
2. **Keep each fact in one place** `[audit]`: Cut app-maintained totals (`total_cents`, `full_name`), contradictory flag pairs (`is_verified` + `verified_at`), two encodings of one state, copies of mutable parent columns, and one rule implemented twice (a JS normalizer beside the SQL expression it must match). Compute them in queries, views, or generated columns, or bind a pair with a `CHECK`. Named point-in-time snapshots are not copies.
3. **Guard `CHECK` and `UNIQUE` against `NULL` and collation** `[audit]`: `CHECK (x > 0)` passes `NULL` unless the column is `NOT NULL`, and standard `UNIQUE` allows many `NULL`s; use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index. Postgres `UNIQUE (email)` is case-sensitive while MySQL's default collation is case- and accent-insensitive; that matters for emails, short codes, and slugs, not random ids of 20 or more characters.
4. **Bind variant and owner columns with a `CHECK`** `[audit]`: Nullable owner or variant columns (`user_id` / `team_id` / `org_id`, per-channel fields) need a `CHECK` that exactly one owner or one variant's fields are set. FK-less `target_type` + `target_id` pairs lose referential integrity; use exclusive-arc FKs or a shared parent table (audit logs and library tables excepted).
5. **Choose every `ON DELETE` deliberately** `[audit]`: Declare foreign keys with an explicit action. Never cascade from a catalog, config, or user row onto payments, invoices, ledgers, or audit records; use `RESTRICT` or `SET NULL` so deleting a parent cannot erase history.
6. **Fix uniqueness and PII retention on soft deletes** `[audit]`: Soft deletes break plain `UNIQUE` constraints on re-signup, leak deleted rows into queries, and retain PII forever. Audit those defects directly (or hard-delete into an archive table) instead of flagging `deleted_at` on sight.
7. **Decode values losslessly at the driver boundary** `[audit]`: JS `Number` silently rounds 64-bit values past `2^53 - 1` (`mysql2`, `better-sqlite3` without `.safeIntegers(true)`, `pg` `setTypeParser(20, Number)`, Drizzle `mode: "number"`), `pg` returns `int8` and `numeric` as strings and `DATE` as local midnight, and JS `Date` truncates microsecond cursors. Judge the layer that actually decodes: an ORM adapter or typed SQL layer that passes per-query parsers replaces the driver's defaults, and a domain that can never pass `2^53` is fine as a `number`.
8. **Enforce First Normal Form** `[design]`: Replace comma-separated lists and numbered columns (`tag1, tag2`) with child or junction tables. Use native arrays `[PG]` only when the values never need foreign keys or per-element metadata.
9. **Declare join uniqueness and monotonic keys** `[design]`: Prevent duplicate join rows with a composite PK or `UNIQUE (a_id, b_id)`. Prefer monotonic keys (`IDENTITY` or `UUIDv7` `[PG18+]`) on clustered-PK engines, and partition instead of creating per-month or per-tenant tables.
10. **Prefer database primitives over ORM hooks** `[design]`: Use generated columns, `security_invoker` views, partial and expression indexes, exclusion constraints `[PG]`, and `LANGUAGE sql STABLE` functions `[PG]` instead of brittle ORM hooks. Keep triggers surgical, and make trigger-maintained tables fail loudly rather than swallow errors.
11. **Use sound dialect types and `snake_case` names** `[design]`: Use `TIMESTAMPTZ` `[PG]`, UTC `DATETIME(6)` `[MySQL]`, and ISO-8601 UTC `[SQLite]` for instants. Add `STRICT` on hand-written SQLite tables, keep Postgres identifiers lowercase `snake_case` unless the repository has an established convention (TypeORM's quoted camelCase), and pick `IDENTITY` over `SERIAL` or `MONEY`.

### Migrations & DDL

12. **Author missing primitives in custom SQL migrations** `[audit]`: When the ORM DSL cannot declare a `CHECK`, partial or expression index, generated column, exclusion constraint, trigger, view, or RLS policy, write it in a custom SQL migration rather than dropping the invariant. Keep those objects intact across introspection and push cycles.
13. **Read every pending migration's SQL** `[audit]`: Catch silent `DROP` + `ADD` renames, lossy casts, full-table rewrites (including `STORED` generated columns), invalid Postgres `IF NOT EXISTS` forms (`ADD CONSTRAINT`, `CREATE POLICY`, `CREATE TYPE`), same-transaction enum values, and MariaDB-only syntax on MySQL. Know how the tool wraps transactions: one transaction per file, one for every pending file, or none.
14. **Build indexes and constraints without blocking writes** `[audit]`: On large live Postgres tables, create indexes `CONCURRENTLY`, add `CHECK` and FK constraints `NOT VALID` and then `VALIDATE`, set `lock_timeout` on blocking DDL, and backfill in batches outside DDL transactions. Use expand-and-contract with a writer-drain barrier before backfilling.
15. **Change schema only through versioned, immutable migrations** `[audit]`: Never run `synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, `prisma db push`, or `drizzle-kit push` against shared or production databases, and never edit an applied migration (`db push` to a PlanetScale development branch shipped through a deploy request is that platform's versioned flow). Run DDL over direct connections, and guard destructive commands by target identity rather than a `CI` flag.
16. **Test against production's engine** `[audit]`: Mirror production's engine, major version, extensions, and non-superuser roles in dev and CI. SQLite-in-test against Postgres-in-prod is a defect, and so is a mocked database when no real-engine tier tests the logic that depends on a constraint. Test pending upgrades on realistic legacy rows.

### Access & tenancy

17. **Authorize every id a request names** `[audit]`: Scope every by-id read, update, and delete to the session's user, team, or tenant, and authorize a tenant id the client sends (`teamId` in the input) against the session too. An ownership check on the same id earlier in the handler or in middleware counts. Shared cache keys must include the tenant.
18. **Resolve tenants from immutable ids** `[audit]`: Look tenants up by an immutable, unique provider id, and key every id on the path to the tenant (repository id **and** owner id), never a login, slug, or name that can be renamed or reused. A `LIMIT 1` over a non-unique natural key is a tenant-confusion bug.
19. **Never let a missing value widen a query** `[audit]`: An `undefined` filter drops its predicate in Prisma (without `strictUndefinedChecks`, nested and `OR` branches included) and in Drizzle `and()` / `.where(undefined)`, and a discarded Kysely `.where()` drops its filter. Validate required scope inputs before building the query, and never spread request objects into `where:` or `data:`.
20. **Parameterize every raw-SQL entry point** `[audit]`: Bind every value and allowlist dynamic identifiers (`ORDER BY`). Trace each raw escape hatch (`$queryRawUnsafe`, `sql.raw(...)`, `sql.unsafe(...)`, interpolated `knex.raw()` / `query()`) to a constant, allowlist, or validator before flagging it.
21. **Enforce co-tenancy with composite FKs** `[audit]`: Enforce that a child and its parent share a tenant with composite foreign keys `(tenant_id, parent_id)`, using `ON DELETE SET NULL (parent_id)` `[PG15+]` when nullable so `tenant_id` stays intact. A deliberate snapshot pair that must survive a transfer is exempt.
22. **Harden Postgres RLS, views, and `SECURITY DEFINER`** `[audit]`: Where RLS is used, enable it, add `FORCE ROW LEVEL SECURITY` where the application connects as the table owner, write both `USING` and `WITH CHECK`, cover every operation each client performs (an upsert needs an `UPDATE` policy), and run under a non-superuser, non-`BYPASSRLS` role. Read tenant settings via `NULLIF(current_setting(..., true), '')` with `SET LOCAL`, mark views over RLS tables `WITH (security_invoker = true)` `[PG15+]`, and lock down `SECURITY DEFINER` helpers.

### Transactions & concurrency

23. **Run each unit of work in one transaction on one connection** `[audit]`: Wrap multi-write units in one transaction, and never use the outer `db`, `pool`, or `sql` handle inside it. A helper that opens its own transaction inside a caller's commits independently and holds a second connection, which can deadlock a small pool. Skip `forEach(async ...)` and swallowed errors inside Postgres transactions, keep `better-sqlite3` callbacks synchronous, and use `batch()` on stateless HTTP drivers.
24. **Guard state changes in the write itself** `[audit]`: Counters, balances, and status transitions (cancel, confirm, reschedule) need an atomic `UPDATE ... WHERE <precondition>` with an affected-row check, an optimistic `WHERE version = $v`, or `SELECT ... FOR UPDATE`. TypeORM `@VersionColumn` does not check the previous version on `.save()`. Consume one-time credentials (reset and invite tokens, backup codes, TOTP steps) the same way: `WHERE used_at IS NULL`, checked. On SQLite, open write transactions with `BEGIN IMMEDIATE`.
25. **Re-check guards inside the writing transaction** `[audit]`: A permission, lock, or existence check that guards a write must run inside the writing transaction, under the same row or advisory lock the writers take. Pass `tx` into check helpers; never hoist a check above the transaction to keep the outer handle out of it.
26. **Serialize set invariants and quotas** `[audit]`: "No overlapping bookings", "at most N per day", and hourly caps have no single row to lock. Enforce them with an exclusion constraint `[PG]`, `pg_advisory_xact_lock(<key>)` taken before the count, or a counter row updated with `WHERE n < cap`.
27. **Back find-or-create with unique constraints** `[audit]`: Every `findOrCreate`, `connectOrCreate`, `upsert`, and check-then-insert dedupe needs a real `UNIQUE` constraint behind it. Match `ON CONFLICT` targets to exact partial or expression indexes, handle empty results from `DO NOTHING RETURNING`, and never use `INSERT OR REPLACE` or `REPLACE INTO` on parent tables with cascading children.
28. **Retry only what is safe to retry** `[audit]`: Retry the whole transaction on `40001`, `40P01`, and `1213`, and on a connection lost before `COMMIT` was sent. A connection lost during `COMMIT` may have committed, so retry it only behind an idempotency key. Commit an effect and its idempotency record in the same transaction, and lock multiple rows in a fixed key order.
29. **Claim queue work atomically and fence leases** `[audit]`: Claim jobs in one statement (`FOR UPDATE SKIP LOCKED`, `DELETE ... RETURNING`) with a lease for crash recovery. Fence every completion, reschedule, and release on the claim (`WHERE id = $1 AND attempts = $claimed`); zero rows updated means the lease was lost. The same holds for any consumer (Redis streams, cron batches, hosted queues): a cron that runs longer than its interval overlaps itself, and an `ON DELETE` action that changes a column a claim reads moves jobs between states. Say what the losing writer's work becomes: a client that discards unsynced edits on a rejected generation loses user data.
30. **Keep side effects after the durable write** `[audit]`: Never call Stripe, email, LLM, or HTTP APIs inside `BEGIN ... COMMIT`, and never send a webhook or email before the write it announces is committed. Call them after commit with an idempotency key, or use a Transactional Outbox when crash safety matters. State another component derives from the write (permission rules, entitlement caches, search indexes) is a side effect too, and so is marking a webhook's object done before the effect it gates. A bounded single-flight lock around one call (rotating refresh tokens) is the exception.
31. **Share pools, handle errors, and set timeouts** `[audit]`: Reuse one pool per process, except on Cloudflare Workers, which need a per-request client inside `fetch`. Attach `'error'` listeners, release checked-out clients in `finally`, reject `rejectUnauthorized: false` TLS, set `prepare: false` behind a transaction pooler without prepared-statement support, configure connection, statement, and idle-in-transaction timeouts, and apply per-connection settings (`PRAGMA`s, session variables) on every connection a pool opens.

### Queries & scale

32. **Avoid `NOT IN (NULL)`, `BETWEEN`, and nullability traps** `[audit]`: `NOT IN` over a nullable subquery returns zero rows when any value is `NULL`; use `NOT EXISTS` with an explicit null policy. Use null-safe inequality (`IS DISTINCT FROM` `[PG]`, `NOT (a <=> b)` `[MySQL]`, `IS NOT` `[SQLite]`), half-open `[start, end)` timestamp ranges, and check `LEFT JOIN`, empty-set aggregate, and cardinality nullability.
33. **Keep predicates SARGable and escape `LIKE` wildcards** `[audit]`: Keep indexed columns bare in `WHERE` clauses, or back wrapped expressions with expression indexes or range bounds. Escape `\`, `%`, and `_` in user input passed to `LIKE`. A literal substring test (`strpos`, `position`) is correct where wildcards would be misread, and only a scaling concern on large unindexed scans.
34. **Bound every list and page by keyset** `[audit]`: Put an upper `LIMIT` on every list endpoint. Replace deep `OFFSET` with a keyset seek on a unique tiebreaker with an explicit null policy. A cursor over a sequence (`seq > $cursor`) on live inserts skips rows that commit out of order.
35. **Index foreign keys and check prod stats before drops** `[audit]`: Index foreign-key columns used in joins and parent deletes `[PG/SQLite]`. Order composite B-tree keys equality-first, range-last. Verify uniqueness, predicates, collation, opclass, and *production* stats before ever recommending an index drop.
36. **Keep round trips constant as data grows** `[audit]`: Replace loop queries, resolver cascades, and `Promise.all(ids.map(findOne))` with bounded eager loads or one set-based query, collapse per-row write loops into batched statements, and push filtering, sorting, and aggregation into SQL instead of pulling tables into JS. Note any bypassed ORM hooks.
37. **Split sibling-collection Cartesian joins** `[audit]`: Flat `LEFT JOIN`s across sibling to-many relations multiply rows (TypeORM multi-`relations`, Sequelize `hasMany` without `separate: true`, MikroORM `LoadStrategy.JOINED`). Split them into separate queries, `LATERAL`, or aggregated subqueries.
