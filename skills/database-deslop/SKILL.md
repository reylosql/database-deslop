---
name: database-deslop
description: Use before writing, reviewing, or refactoring SQL schemas, migrations, queries, or the TypeScript ORM and driver code around them, on Postgres, MySQL, or SQLite, even for a single-table change. Audits a codebase or PR diff for weak data models, unsafe migrations, missing transactions and races, unauthorized or cross-tenant access, unsafe retries and queues, round trips that grow with data size, lossy driver decoding, and dev databases that don't match production. Not for MongoDB, DynamoDB, or other document stores, warehouse tuning, or hosting setup.
license: MIT
argument-hint: "[audit|design] [path-or-diff]"
metadata:
  version: "0.2.0"
---

# Database Deslop

Database Deslop reviews and designs SQL schemas, migrations, queries, and TypeScript ORM and driver code on Postgres 14–18, MySQL 8 and later, and SQLite. The skill starts with the data model, because when the schema enforces the invariants, the code around it can only be so wrong. Each finding names a defect that can be shown to break integrity, concurrency, security, or scaling, and the smallest fix in the project's existing stack.

Load only the reference guides the task needs:

| Reference | Covers | Rules |
| --- | --- | --- |
| [modeling-and-primitives.md](references/modeling-and-primitives.md) | Invariants, single source of truth, `NULL` traps, polymorphism, `ON DELETE`, soft deletes, keys, and database primitives | 1–6, 8–11 |
| [migrations-and-ddl.md](references/migrations-and-ddl.md) | Custom SQL migrations, transaction wrapping by tool, pending DDL review, non-blocking Postgres DDL, expand-and-contract, and dev databases that match production | 12–16 |
| [access-and-tenancy.md](references/access-and-tenancy.md) | Authorizing by-id access, tenant identity, filters that widen queries, raw SQL, composite tenant foreign keys, and RLS | 17–22 |
| [transactions-and-concurrency.md](references/transactions-and-concurrency.md) | Transaction scope, guarded writes, check-then-act, quotas, upserts, retries and idempotency, queues, side effects, and pools | 23–31 |
| [dialects-and-indexing.md](references/dialects-and-indexing.md) | Decoding at the driver boundary, SQL null and range traps, index-usable predicates, keyset pagination, foreign-key indexes, and read-only diagnostics | 7, 32–35 |
| [orm-and-round-trips.md](references/orm-and-round-trips.md) | N+1 queries, write loops, sibling-collection joins, and single-statement SQL replacements | 36–37 |

Most guide sections end with **Find** (what to search for) and **Clear** (patterns that look like the defect but aren't).

Load only the stack packs that match the repository's engine and dependencies. The core guides use Postgres examples, so on MySQL or SQLite load that dialect's pack too.

- **ORMs & query layers:** [orm/prisma.md](references/orm/prisma.md) · [orm/drizzle.md](references/orm/drizzle.md) · [orm/kysely.md](references/orm/kysely.md) · [orm/knex.md](references/orm/knex.md) · [orm/typeorm.md](references/orm/typeorm.md) · [orm/sequelize.md](references/orm/sequelize.md) · [orm/mikro-orm.md](references/orm/mikro-orm.md) · [orm/reylo.md](references/orm/reylo.md)
- **Drivers:** [driver/pg.md](references/driver/pg.md) · [driver/postgres-js.md](references/driver/postgres-js.md) · [driver/mysql2.md](references/driver/mysql2.md) · [driver/better-sqlite3.md](references/driver/better-sqlite3.md) · [driver/node-sqlite.md](references/driver/node-sqlite.md) · [driver/libsql.md](references/driver/libsql.md) · [driver/supabase-js.md](references/driver/supabase-js.md) · [driver/planetscale.md](references/driver/planetscale.md)
- **Dialects:** [dialect/mysql.md](references/dialect/mysql.md) · [dialect/sqlite.md](references/dialect/sqlite.md)
- **Runtimes & caching:** [runtime/runtimes.md](references/runtime/runtimes.md)

## Audit mode

An audit is read-only. Report what you find before editing any file, leave `.env` files unread, and don't run destructive commands (`DROP`, `TRUNCATE`, `migrate reset`, or `db push --accept-data-loss`) without sign-off.

Run the catalog and query-plan checks in [dialects-and-indexing.md](references/dialects-and-indexing.md) only when asked and given a database for them. Use plain `EXPLAIN`; `EXPLAIN ANALYZE` actually executes the statement and isn't safe on writes. Don't recommend dropping an index from dev or staging statistics, which don't reflect production traffic.

1. **Set the scope.** Audit a PR, a branch (`git diff <base>...HEAD`), a migration, or a handler, plus the schema and config it touches.
   - Apply all rules, including `[design]` rules, to any table, column, constraint, index, or migration the diff adds. New schema is the cheapest place to fix modeling problems.
   - Apply `[audit]` rules to existing schema. Two cases still get all rules: an existing column that new code starts relying on, and writers for a column whose meaning the diff changes. Adding a new enum value or making one column imply another both fall into that second group.
   - Hand-run SQL scripts, `cron.schedule` jobs, and helpers called by a new migration count as migrations.
2. **Take inventory.** Write down the stack and the safeguards the repository already has, and state your assumptions where a table's size or traffic is unknown.
   - Note the database engine and version, dev and CI databases, runtime, pooler, and timeouts. For migrations, record the tool, its transaction behavior, whether migrations connect directly or through a pooler, and whether they set `lock_timeout`.
   - List every place the code creates an ORM client, query builder, or pool, with its extensions, settings, and calling paths. An extension or middleware applies only to the client it's installed on. For a library, list every connection mode it supports, such as a local file, an in-memory database, a replica, or a remote server.
   - Note the repository's rules and checks in `.deslop.md`, `DATABASE.md`, `AGENTS.md`, or `CLAUDE.md`, and check for database skills, migration lints, runtime checks, and baselines. Start with the files a baseline exempts.
3. **Decide which migrations are pending, and say how you decided.** Audit DDL safety on pending migrations only, and judge modeling on the schema they produce. See [migrations-and-ddl.md](references/migrations-and-ddl.md#3-reviewing-pending-ddl-13) for how to decide across merged PRs, self-hosted installs, custom runners, startup DDL, and deploy requests.
4. **Know where to look first.** In a diff, start with new schema changes and migrations. In a full codebase audit, start with code that resolves identity or moves money and state (webhooks, billing, tokens, crons, and queues), then transactions, then list endpoints, then the schema. On a busy repository, commit history on the migrations directory usually finds recent schema changes faster than recent PRs do. Compare each path with a sibling that does the same job correctly. When several adapters share a single definition, compare their constraints side by side.
5. **Grade and filter findings.**
   - Use `(confirmed)` when a concrete input or interleaving proves the bug, or when a cost grows with data size, like an unbounded list or an N+1 loop (state how it scales). A race is confirmed when nothing in the code or schema prevents it; state the trigger, such as two concurrent requests or overlapping cron runs.
   - Use `(lead)` when confirming the defect needs `EXPLAIN`, production traffic, or table sizes, or when a schema safeguard is missing while every current writer still enforces the rule. Never estimate round-trip counts from source alone; it takes `EXPLAIN` or query logs.
   - Add `· rare` when triggering the bug also requires a fault, like a lost `COMMIT` acknowledgement or a handler outliving its lease. Add `· minor` when the impact is small. In a diff audit, add `· pre-existing` to any defect the diff didn't introduce.
   - Report a stack-wide setting like Prisma's `relationMode = "prisma"` once instead of on every relation. Report schema-wide gaps once too, naming the first tables to fix. Don't report a convention the repository follows consistently; flag a writer that breaks it.
   - Skip vendored code, generated code, and choices documented as intentional unless the documented behavior is a known failure. Skip applied DDL too, but not the state it may have left behind: an `INVALID` index or an unvalidated `NOT VALID` constraint is a lead, reported with the catalog query that finds it.
   - Skip tables owned by libraries, such as `_prisma_migrations`, Drizzle's journal, Supabase's `auth`, `storage`, `cron`, and `supabase_migrations` schemas, and auth or queue library internals. If a diff creates a library table, audit only what the repository controls there (indexes, defaults, unique constraints, and foreign-key actions). When correctness depends on a library's queue or lock, read its claim and completion code once at the lockfile-pinned version.
   - Credit safeguards the repository already enforces. Check once that a tripwire, lint, or CI job covers a rule, then mark that rule cleared instead of auditing every call site.
   - Flag round trips only when they grow with data size, create a race, or sit on a measured hot path. If you find no demonstrable defect, say so and don't pad the report with nits.
6. **Write it up** in the [report format](#report-format) below. Keep each finding short with file and line links, and end with a Coverage ledger listing what was and wasn't checked. Audits of multiple PRs in the same repository share a single Stack Inventory.

## Design mode

1. State the data invariant, the null policy, and the main access pattern before choosing tables or types.
2. Pick the simplest representation the target database version and TypeScript stack support.
3. Write constraints, indexes, and primitives through the project's migration tool, using custom SQL migrations where the ORM's schema language lacks a feature.
4. Pair each claimed invariant with one **accept** test and one **reject** test on a scratch database with production's engine and major version. When changing an existing table, add an upgrade test over realistic legacy rows.
5. Note rolling-deploy compatibility whenever a migration alters or removes a column or constraint that running code uses.

Hand back the migration, its accept and reject tests, and the rolling-deploy note, written for the project's existing tools.

## Rules

Rules tagged `[audit]` apply to all code in scope. Rules tagged `[design]` apply in design mode and to schema added by a diff (step 1 of Audit mode), not as defects in existing tables. The reference guides and stack packs hold the exact SQL, dialect equivalents, and fixes for each stack.

### Schema & modeling

1. **Enforce invariants in SQL, not in TypeScript or ORM hooks** `[audit]`: Put uniqueness, enums, ranges, and foreign keys in the schema. TypeScript annotations such as `$type<>()` or Drizzle's `text({ enum })`, hand-written Kysely interfaces, and relations without foreign keys emit no constraints. ORM hooks, middleware, and query extensions leave the schema unconstrained too, and bulk writes, raw SQL, and other clients bypass them.
2. **Keep each fact in one place** `[audit]`: Remove application-maintained totals (`total_cents`, `full_name`), flag pairs that can contradict each other (`is_verified` beside `verified_at`), duplicate encodings of a state, and copies of mutable parent columns. Flag rules implemented twice too, such as a JavaScript normalizer beside the SQL expression it must match. Compute derived values in a query, view, or generated column, or bind paired columns with a `CHECK`. Named point-in-time snapshots are exempt.
3. **Guard `CHECK` and `UNIQUE` against `NULL` and collation** `[audit]`: A `CHECK (x > 0)` passes `NULL` unless the column is `NOT NULL`. Plain `UNIQUE` constraints admit multiple `NULL`s; use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index when `NULL` shouldn't repeat. Postgres text comparison is case-sensitive, while MySQL's default collation ignores case and accents. That matters for emails, short codes, and slugs, not for long random ids.
4. **Constrain polymorphic rows** `[audit]`: When a row can belong to a user, team, or org through nullable columns, or carries per-variant fields, add a `CHECK` so exactly one owner, or one variant's fields, is set. A `target_type` and `target_id` pair without a foreign key loses referential integrity. Use exclusive-arc foreign keys or a shared parent table instead, except in audit logs and library-owned tables.
5. **Choose every `ON DELETE` deliberately** `[audit]`: Declare an explicit `ON DELETE` action on every foreign key. Never cascade deletes from catalog, config, or user rows into payments, invoices, ledgers, or audit records; deleting a parent would erase history. Use `RESTRICT` or `SET NULL` instead.
6. **Judge soft deletes by what they break** `[audit]`: Soft-deleted rows still occupy plain `UNIQUE` constraints, so the same person can't sign up again. They also leak into queries that omit the filter and keep personal data indefinitely. Don't flag `deleted_at` just for existing; report the defects it causes (the blocked re-signup, the leaks, and the retention), or recommend hard-deleting into an archive table.
7. **Decode values losslessly at the driver boundary** `[audit]`: JavaScript's `Number` silently rounds integers past `2^53 - 1`, and `Date` drops the microseconds keyset cursors need. Driver defaults also turn `numeric` into strings or floats and `DATE` into local midnight. Check the layer that decodes the result. Custom per-query parsers override the driver only for the types they map. Columns that can't reach `2^53` are fine as `number`.
8. **Enforce First Normal Form** `[design]`: Replace comma-separated lists and numbered columns (`tag1`, `tag2`) with a child or junction table. Use a Postgres array only when the elements won't need foreign keys or extra attributes. Partition large tables rather than creating a table per month or per tenant.
9. **Declare unique join pairs and increasing keys** `[design]`: Give join tables a composite primary key or `UNIQUE (a_id, b_id)` so duplicate pairs can't be inserted. On engines that cluster rows by primary key, prefer increasing keys like `IDENTITY` or UUIDv7, generated in application code or by `uuidv7()` on Postgres 18.
10. **Prefer database primitives over ORM hooks** `[design]`: Use generated columns, `security_invoker` views, partial and expression indexes, exclusion constraints `[PG]`, and `LANGUAGE sql STABLE` functions `[PG]` wherever an ORM hook would do the same job less reliably. Keep triggers small and single-purpose. Never catch errors in a trigger that maintains another table; a swallowed error leaves that table out of date with no trace.
11. **Use sound dialect types and `snake_case` names** `[design]`: Store instants as `TIMESTAMPTZ` on Postgres, UTC `DATETIME(6)` on MySQL, and ISO-8601 UTC text on SQLite. Declare hand-written SQLite tables `STRICT`. Use `IDENTITY` over `SERIAL` and `NUMERIC` over `MONEY`. Keep Postgres identifiers lowercase `snake_case` unless the repository already follows another convention (such as TypeORM's quoted camelCase).

### Migrations & DDL

12. **Write in SQL what the ORM can't declare** `[audit]`: When an ORM schema language can't declare a `CHECK`, partial or expression index, generated column, exclusion constraint, trigger, view, or RLS policy, write it in a custom SQL migration instead of dropping the invariant. Keep those SQL-only objects intact across introspection and push cycles, which rebuild the schema from the ORM's definition.
13. **Read every pending migration's SQL** `[audit]`: Watch for lossy casts, renames generated as `DROP` and `ADD` (which lose data), and full-table rewrites, such as adding a `STORED` generated column. Check for MariaDB-only syntax on MySQL, unsupported Postgres `IF NOT EXISTS` clauses (`ADD CONSTRAINT`, `CREATE POLICY`, and `CREATE TYPE`), and enum values used in the same transaction that adds them. Check whether the migration tool runs one transaction per file, one across all pending files, or none.
14. **Build indexes and constraints without blocking writes** `[audit]`: On large live tables, build Postgres indexes `CONCURRENTLY`, and add `CHECK` and foreign-key constraints `NOT VALID` before validating them later. Set `lock_timeout` on blocking DDL. Run backfills in batches outside DDL transactions, and expand and contract live column changes so old writers drain before the backfill.
15. **Change schema only through versioned, immutable migrations** `[audit]`: Automatic schema sync can drop columns, rebuild tables under locks, and race across replicas, so never run `synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, `prisma db push`, or `drizzle-kit push` against a shared or production database. Write a new migration instead of editing one that's already applied. Run DDL over a direct connection, and guard destructive commands by checking the target database rather than a `CI` flag.
16. **Test against production's engine** `[audit]`: Run dev and CI on production's database engine and major version, with the same extensions and non-superuser roles. Using SQLite in tests against Postgres in production is a defect, and mocking the database is one too when no test on a real engine covers constraint-dependent logic. Test pending upgrades on realistic legacy rows.

### Access & tenancy

17. **Authorize every id a request names** `[audit]`: Scope reads, updates, and deletes by id to the session's user, team, or tenant. Authorize any tenant id the client sends against the session too. An earlier ownership check on the same id in the handler or middleware counts. A shared cache in front of the query must include the tenant in its key, or it serves one tenant's rows to another.
18. **Resolve tenants from immutable ids** `[audit]`: Look up tenants by an immutable, unique provider id, matching every id on the path to the tenant. For example, match both the repository id and its owner id, not the repository id alone. Never look up a tenant by login, slug, or name, since those can be renamed or reused. Avoid `LIMIT 1` over a non-unique natural key, which can return the wrong tenant.
19. **Never let a missing value widen a query** `[audit]`: Prisma drops `undefined` filters at any depth unless `strictUndefinedChecks` is on. Drizzle ignores `.where(undefined)` and all-`undefined` `and()` calls; Kysely drops a `.where()` whose return value is discarded. Validate scoping values before building the query. Never pass a request object straight to `where:` or `data:`, since callers can inject filter operators or overwrite fields like `role` and `tenantId`.
20. **Parameterize every raw-SQL entry point** `[audit]`: Bind query values as parameters. Check dynamic identifiers like an `ORDER BY` column against a fixed allowlist. Before flagging an escape hatch (`$queryRawUnsafe`, `sql.raw(...)`, `sql.unsafe(...)`, or an interpolated `knex.raw()` or `query()`), trace what it interpolates; constants, allowlisted identifiers, and validated values are fine.
21. **Put the tenant in child foreign keys** `[audit]`: Make a child and its parent share a tenant with a composite foreign key on `(tenant_id, parent_id)`. When the parent column is nullable, use `ON DELETE SET NULL (parent_id)` `[PG15+]` so `tenant_id` stays set. Pairs kept as deliberate snapshots that must survive a transfer are exempt.
22. **Harden Postgres RLS, views, and `SECURITY DEFINER`** `[audit]`: Where RLS is used, enable it on each table, add `FORCE ROW LEVEL SECURITY` when the application connects as the table owner, and connect as a role that is neither a superuser nor `BYPASSRLS`. Every policy's `WITH CHECK` must pin the tenant (`FOR ALL` and `FOR UPDATE` policies reuse `USING` if `WITH CHECK` is omitted), and policies must cover all client operations, including `UPDATE` for upserts. Read the tenant via `NULLIF(current_setting(..., true), '')` with `SET LOCAL`. Create views over RLS tables `WITH (security_invoker = true)` `[PG15+]`, and lock down all `SECURITY DEFINER` helpers.

### Transactions & concurrency

23. **Run each unit of work in one transaction on one connection** `[audit]`: Wrap writes that belong together in one transaction. Never use the outer `db`, `pool`, or `sql` handle inside it; queries on it commit even if the transaction rolls back. A helper that starts a second transaction inside an active one commits independently and takes a second connection, which can deadlock a small pool. Don't use `forEach(async ...)` inside a transaction, and don't swallow Postgres errors inside one without a `SAVEPOINT`.
24. **Guard state changes in the write itself** `[audit]`: Put the precondition in the write for counters, balances, and status changes (such as cancels, confirms, and reschedules): an `UPDATE ... WHERE <precondition>` with a checked row count, an optimistic `WHERE version = $v`, or `SELECT ... FOR UPDATE`. Consume one-time credentials like reset or invite tokens, backup codes, and TOTP steps with `WHERE used_at IS NULL` and a checked row count.
25. **Run checks inside the transaction they guard** `[audit]`: Run any permission, lock, or existence check a write depends on inside the writing transaction, under the same row or advisory lock the writers hold. Pass the transaction handle into check helpers. Never lift a check above the transaction to avoid the outer handle, because that reopens the race window before the write.
26. **Serialize set invariants and quotas** `[audit]`: Set invariants and quotas have no single row to lock. For rules like "no overlapping bookings" or "at most N per day", use an exclusion constraint `[PG]`, take `pg_advisory_xact_lock(<key>)` before counting, or update a counter row with `WHERE n < cap`.
27. **Back find-or-create with unique constraints** `[audit]`: Back every `findOrCreate`, `connectOrCreate`, `upsert`, and check-then-insert with a `UNIQUE` constraint. Match `ON CONFLICT` targets to the exact partial or expression index. Handle empty results from `DO NOTHING RETURNING` on conflict. Never use `INSERT OR REPLACE` or `REPLACE INTO` on a parent table with cascading children; both delete the old row first.
28. **Retry only what is safe to retry** `[audit]`: Retry the whole transaction on `40001`, `40P01`, and `1213`, or when the connection drops before `COMMIT` is sent. A connection lost during `COMMIT` may have committed already, so retry that case only behind an idempotency key stored in the same transaction as the effect. Lock multiple rows in a fixed key order so concurrent transactions can't deadlock.
29. **Claim queue work atomically and fence leases** `[audit]`: Claim a job in one statement (`FOR UPDATE SKIP LOCKED` or `DELETE ... RETURNING`) with a lease so a crashed worker's job can be reclaimed. Fence completions, reschedules, and releases on the claim, such as `WHERE id = $1 AND attempts = $claimed`; zero rows updated means the lease was lost. Redis streams, cron batches, and hosted queues need the same claim, lease, and fence. Guard crons that can outrun their interval against overlapping runs.
30. **Keep side effects after the durable write** `[audit]`: Don't call external HTTP APIs (such as Stripe, email services, or LLMs) inside `BEGIN ... COMMIT`. Never send a webhook or email before the write it announces has committed; if the write fails or loses a race, the message has already gone out. Run side effects after commit with an idempotency key, or use a transactional outbox when crash safety matters. The one exception is a lock held across a single bounded call that must not run twice at once, such as rotating a refresh token.
31. **Share pools, handle errors, and set timeouts** `[audit]`: Reuse one pool per process, except on Cloudflare Workers, which need a client per request inside `fetch`. Attach an `'error'` listener to the pool, and release checked-out clients in `finally`. Never set `rejectUnauthorized: false`, which disables TLS certificate checks. Set connection, statement, and idle-in-transaction timeouts, and apply per-connection settings to every connection the pool opens.

### Queries & scale

32. **Avoid `NULL` and range traps in predicates** `[audit]`: A `NOT IN` subquery returns no rows if the subquery yields even one `NULL`; use `NOT EXISTS` and decide what a `NULL` outer value should do. Compare nullable columns with a null-safe operator (`IS DISTINCT FROM` on Postgres, `NOT (a <=> b)` on MySQL, or `IS NOT` on SQLite). Write timestamp ranges as half-open `[start, end)` intervals instead of `BETWEEN`. Treat columns from the nullable side of a `LEFT JOIN`, scalar subqueries, and aggregates over an empty set as nullable.
33. **Keep indexed columns bare, and escape `LIKE` wildcards** `[audit]`: Keep indexed columns bare in `WHERE` clauses; if you need a transformation, back it with an expression index or rewrite the predicate as a range. Escape `\`, `%`, and `_` in user input passed to `LIKE`. Literal substring tests like `strpos` or `position` are right where wildcards would be misread; they can't use an index, which matters only on a large table.
34. **Bound every list and page by keyset** `[audit]`: Put an upper `LIMIT` on every list endpoint. Replace deep `OFFSET` pagination with a keyset seek on a unique tiebreaker and a stated policy for `NULL` sort keys. A cursor over a sequence (`seq > $cursor`) on a table still taking inserts skips rows, because transactions don't always commit in sequence order.
35. **Index the joins and filters you run** `[audit]`: Index foreign-key columns used in joins and parent deletes; Postgres and SQLite don't create them automatically. In a composite B-tree, put equality columns first and the range column last.
36. **Keep round trips constant as data grows** `[audit]`: Replace queries in loops, per-item resolvers, and `Promise.all(ids.map(findOne))` with a bounded eager load or a set-based query. Collapse per-row writes into a batched statement, and note which per-row ORM hooks the batch skips. Push filtering, sorting, and aggregation into SQL rather than pulling a table into JavaScript.
37. **Split sibling-collection Cartesian joins** `[audit]`: A flat `LEFT JOIN` across two to-many relations of the same parent multiplies their rows, as TypeORM's multi-`relations` loads, Sequelize's `hasMany` includes without `separate: true`, and MikroORM's `LoadStrategy.JOINED` do. Split them into separate queries, use `LATERAL`, or aggregate each relation in a separate subquery.

## Report format

Use this structure for audit reports:

```text
### Stack Inventory
Engine & version · ORM/driver & version per client · Migration tool & how it wraps transactions · CI DB · Pooler/timeouts · Tripwires observed

### Findings (ordered by demonstrated impact)
Verdict: <one line on the data model's overall soundness>
- `path/to/file:line` (#N, confirmed | lead [· rare] [· minor] [· pre-existing]) — **<Rule title>**: Triggering input or interleaving → consequence → smallest in-stack fix → verification.
- `query.sql:line ← caller.ts:line` (#N+#M, confirmed) — **<Rule title>**: …
- `path:line` (#—, lead · pre-existing) — **<Defect no rule names>**: …

### Coverage
- Scanned: <files or diff range>
- Full standard applied to: <tables and columns the diff adds>; audit rules only: <existing tables touched>
- Library code read: <package@version → files>, or none
- Pending migrations: <which, and how you decided>
- Inspected & cleared: <specific decoys and sites checked>
- Cleared by tripwire: <rule → the lint, runtime check, or CI job that enforces it>
- Pattern sweep only: <rules covered by search rather than reading>
- Unknowns that could change verdicts: <none, or the exact missing fact>
```

Findings that span several files can break their details into a sub-list. Put multi-statement fixes in a SQL block under the finding, and name the shared helper when a fix belongs in one.
