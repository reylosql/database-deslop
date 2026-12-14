---
name: database-deslop
description: Load BEFORE writing, reviewing, or refactoring SQL schemas, migrations, queries, or TypeScript/JavaScript ORM and database driver code across Postgres, MySQL, and SQLite — even for a single table change, migration, or query handler. Use to audit or deslop a TypeScript codebase or PR diff for weak data models, unsafe DDL, missing transactions, concurrency races, unauthorized or cross-tenant data access, unsafe retries and queues, scaling round trips, JS/TS driver type corruption, low-fidelity dev/CI databases, or planner regressions. Not for NoSQL or document-only databases such as MongoDB or DynamoDB, OLAP data-warehouse tuning, or cloud hosting setup.
license: MIT
argument-hint: "[audit|design] [path-or-diff]"
metadata:
  version: "0.2.0"
---

# Database Deslop

Database Deslop audits and guides SQL schemas, migrations, queries, and the TypeScript ORM and driver code around them, on Postgres 14–18, MySQL 8 and later, and SQLite. It starts with the data model, because when the schema enforces the invariants, the code around it can only be so wrong. Each finding names a defect that can be shown to break integrity, concurrency, security or scaling, and the smallest fix in the stack the project already uses.

Load only the reference files the task needs:

| Reference | Covers | Rules |
| --- | --- | --- |
| [modeling-and-primitives.md](references/modeling-and-primitives.md) | Invariants, single source of truth, `NULL` traps, polymorphism, `ON DELETE`, soft deletes, keys, and database primitives | 1–6, 8–11 |
| [migrations-and-ddl.md](references/migrations-and-ddl.md) | Custom SQL migrations, how each tool wraps transactions, pending DDL review, non-blocking Postgres DDL, expand-and-contract, and dev databases that match production | 12–16 |
| [access-and-tenancy.md](references/access-and-tenancy.md) | Authorizing by-id access, tenant identity, filters that widen, raw SQL, composite tenant foreign keys, and RLS | 17–22 |
| [transactions-and-concurrency.md](references/transactions-and-concurrency.md) | Transaction scope, guarded writes, check-then-act, quotas, upserts, retries and idempotency, queues, side effects, and pools | 23–31 |
| [dialects-and-indexing.md](references/dialects-and-indexing.md) | Decoding at the driver boundary, SQL null and range traps, index-usable predicates, keyset pagination, foreign-key indexes, and read-only diagnostics | 7, 32–35 |
| [orm-and-round-trips.md](references/orm-and-round-trips.md) | N+1 queries, write loops, sibling-collection joins, and single-statement SQL replacements | 36–37 |

Then load **only** the packs that match the repository's engine and dependencies. The core guides' examples are Postgres; on MySQL or SQLite, load that dialect's pack as well.

- **ORMs & query layers:** [orm/prisma.md](references/orm/prisma.md) · [orm/drizzle.md](references/orm/drizzle.md) · [orm/kysely.md](references/orm/kysely.md) · [orm/knex.md](references/orm/knex.md) · [orm/typeorm.md](references/orm/typeorm.md) · [orm/sequelize.md](references/orm/sequelize.md) · [orm/mikro-orm.md](references/orm/mikro-orm.md) · [orm/reylo.md](references/orm/reylo.md)
- **Drivers:** [driver/pg.md](references/driver/pg.md) · [driver/postgres-js.md](references/driver/postgres-js.md) · [driver/mysql2.md](references/driver/mysql2.md) · [driver/better-sqlite3.md](references/driver/better-sqlite3.md) · [driver/node-sqlite.md](references/driver/node-sqlite.md) · [driver/libsql.md](references/driver/libsql.md) · [driver/supabase-js.md](references/driver/supabase-js.md) · [driver/planetscale.md](references/driver/planetscale.md)
- **Dialects:** [dialect/mysql.md](references/dialect/mysql.md) · [dialect/sqlite.md](references/dialect/sqlite.md)
- **Runtimes & caching:** [runtime/runtimes.md](references/runtime/runtimes.md)

## Audit mode

Audit read-only. Report before editing anything, never read `.env` secrets, and never run a destructive operation (`DROP`, `TRUNCATE`, `migrate reset`, `db push --accept-data-loss`) without explicit approval. Run the catalog and plan queries in [dialects-and-indexing.md](references/dialects-and-indexing.md) only when invited to, against a database you were given: plain `EXPLAIN` by default, never `EXPLAIN ANALYZE` on a write, and never a recommendation to drop an index on the evidence of dev or staging statistics.

1. **Set the scope.** Audit a PR, a branch (`git diff <base>...HEAD`), a migration or a handler, together with the schema and config it touches.
   - Everything the diff adds, whether a table, column, constraint, index or migration, gets the full standard, `[design]` rules included. New schema is where modeling is cheapest to get right.
   - Existing schema gets the `[audit]` rules. Two kinds of existing code get the full standard as well: a column the new code starts to depend on, and every writer of a column whose meaning the diff changes, such as a new enum state or a new rule that one column implies another.
   - Hand-run SQL scripts, scheduler definitions (`cron.schedule`), and the migration helpers a new migration calls are in scope like migrations.
2. **Take inventory.** Record the stack and whatever the repository already does to protect itself, and state your assumptions where table size or traffic is unknown.
   - The engine and version, the migration tool and how it wraps transactions, the connection URL migrations use (direct or pooled) and whether they set `lock_timeout`, the dev and CI databases, the runtime, the pooler, and the timeouts.
   - Every place a client is constructed (an ORM client, a query builder, a pool), with its extensions and settings, and which code paths reach which driver. An extension or middleware holds only on the client that installs it. A library adapter gets one entry per connection mode it supports, such as a local file, in-memory, a replica and a remote server.
   - The repository's own rules and tripwires: `.deslop.md`, `DATABASE.md`, `AGENTS.md` or `CLAUDE.md`, database skills, migration lints, runtime checks, and legacy baselines. Audit the files a baseline grandfathers first.
3. **Decide which migrations are pending, and say how you decided.** Audit DDL safety on pending migrations only, and judge modeling on the schema they produce. [migrations-and-ddl.md](references/migrations-and-ddl.md#3-reviewing-pending-ddl-13) covers how to decide, including merged PRs, self-hosted installs, bespoke runners, startup DDL and deploy requests.
4. **Know where to look first.** In a diff, start with the new schema and migrations. In a whole repository, start with the entry points that resolve identity or move money and state (webhooks, billing, tokens, crons, queues), then transactions, then lists, then the schema; on a busy repository, find recent schema changes from the commits on the migrations path rather than the latest PRs. Compare each path with a sibling that does the same job correctly, and where several adapters are built from one shared definition, compare each one's constraints with its siblings'. Most sections of the reference guides end with **Find** (what to search for) and **Clear** (what looks like the defect but isn't).
5. **Grade and filter findings.**
   - Mark a finding `(confirmed)` when a concrete input or interleaving shows the bug. A race is confirmed when nothing in the code or schema prevents it; state what it needs to happen, such as two concurrent requests, two overlapping cron runs, or a user turning on an optional provider. Add `· rare` when it also needs a fault, such as a lost `COMMIT` acknowledgement or a handler that outlives its lease, and `· minor` when the consequence is small. A cost that grows with the data, such as an unbounded list or an N+1 loop, is confirmed, with how it scales stated.
   - Mark it `(lead)` when proving it needs `EXPLAIN`, production traffic or table sizes, or when a schema safeguard is missing but every current writer enforces the rule anyway. Never estimate round-trip counts from source alone. In a diff audit, add `· pre-existing` to a defect the diff didn't introduce.
   - Report a choice made for the whole stack, such as Prisma's `relationMode = "prisma"`, once rather than once per relation. Do the same for a gap across the whole schema, such as every enum without a `CHECK`, naming the first tables to fix. A convention the whole repository follows isn't a finding, but a writer that breaks it is.
   - Skip vendored and generated code. Skip applied DDL too, but not the state it left behind: an `INVALID` index or a `NOT VALID` constraint that was never validated is a lead, reported with the catalog query that finds it. Skip a choice the repository documents as intentional, unless what it documents is a known failure.
   - Skip tables a library owns: `_prisma_migrations`, Drizzle's journal, Supabase's `auth`, `storage`, `cron` and `supabase_migrations` schemas, and the internals of auth and queue libraries. When the diff itself creates a library's table, audit what the repository controls there: indexes, defaults, unique constraints and foreign-key actions. When correctness rests on a library's queue or lock, read its claim and completion code once, at the version the lockfile pins.
   - Credit what the repository enforces. Check once that a tripwire, lint or CI job covers a rule, then list the rule as cleared instead of re-auditing every call site.
   - Flag round trips only when their number grows with the data, when they open a race, or when they sit on a measured hot path. If no defect can be shown, say so rather than reporting nits.
6. **Write it up** in the [report format](#report-format) at the end of this file. Keep findings short and linked to their lines, with no preamble, and end with a Coverage ledger that says what was and wasn't checked. Audits of several PRs in one repository share one Stack Inventory.

## Design mode

1. State the data invariant, the null policy, and the main access pattern before choosing tables or types.
2. Pick the simplest representation the target database version and TypeScript stack support.
3. Write constraints, indexes, and primitives through the project's migration tool, using custom SQL migrations where the ORM's schema language lacks a feature.
4. Pair each claimed invariant with one **accept** test and one **reject** test, on a scratch database with production's engine and major version. When changing an existing table, add an upgrade test over realistic legacy rows.
5. Note rolling-deploy compatibility whenever a migration alters or removes a column or constraint that running code uses.

Hand back the migration, its accept and reject tests, and the rolling-deploy note, written for the project's own tools.

## Rules

Rules tagged `[audit]` apply to all code in scope. Rules tagged `[design]` apply in design mode and to what a diff adds (step 1 of Audit mode); in existing schema they aren't defects. The reference guides and packs hold the exact SQL, the dialect equivalents, and the fix for each stack.

### Schema & modeling

1. **Enforce invariants in SQL, not in TypeScript or ORM hooks** `[audit]`: Put uniqueness, enums, ranges and foreign keys in the schema. A TypeScript type such as `$type<>()` or Drizzle's `text({ enum })`, a relation with no foreign key, or a hand-written Kysely interface emits no constraint. Neither does an ORM hook, middleware or query extension, and bulk writes, raw SQL and other clients go straight past all of them.
2. **Keep each fact in one place** `[audit]`: Remove totals the application maintains (`total_cents`, `full_name`), flag pairs that can contradict each other (`is_verified` beside `verified_at`), two encodings of one state, copies of mutable parent columns, and rules implemented twice, such as a JavaScript normalizer beside the SQL expression it must match. Compute the value in a query, a view or a generated column, or bind a pair with a `CHECK`. A named point-in-time snapshot is not a copy.
3. **Guard `CHECK` and `UNIQUE` against `NULL` and collation** `[audit]`: `CHECK (x > 0)` passes a `NULL` unless the column is `NOT NULL`, and a plain `UNIQUE` admits any number of `NULL`s. Use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index. Postgres compares text case-sensitively, while MySQL's default collation ignores case and accents, which matters for emails, short codes and slugs but not for long random ids.
4. **Constrain polymorphic rows** `[audit]`: When a row can belong to a user, a team or an org through three nullable columns, or carries per-variant fields, add a `CHECK` that exactly one owner, or one variant's fields, is set. A `target_type` and `target_id` pair with no foreign key loses referential integrity. Use exclusive-arc foreign keys or a shared parent table instead, except for audit logs and tables a library owns.
5. **Choose every `ON DELETE` deliberately** `[audit]`: Declare each foreign key with an explicit action. Never cascade from a catalog, config or user row onto payments, invoices, ledgers or audit records. Use `RESTRICT` or `SET NULL` there, so that deleting a parent can't erase history.
6. **Judge soft deletes by what they break** `[audit]`: A soft-deleted row still occupies a plain `UNIQUE` constraint, so the same person can't sign up again. Deleted rows also leak into queries that forget the filter, and their personal data is kept forever. Report those defects, or hard-delete into an archive table, rather than flagging `deleted_at` on sight.
7. **Decode values losslessly at the driver boundary** `[audit]`: JavaScript's `Number` rounds integers past `2^53 - 1` without an error, a `Date` drops the microseconds a keyset cursor needs, and driver defaults turn `numeric` into strings or floats and `DATE` into local midnight. Judge the layer that decodes: one that passes its own parsers with each query overrides the driver only for the types it maps. A column whose values can never reach `2^53` is fine as a `number`.
8. **Enforce First Normal Form** `[design]`: Replace comma-separated lists and numbered columns (`tag1`, `tag2`) with a child or junction table. Use a Postgres array only when the values never need foreign keys or data of their own. Partition a large table rather than creating one table per month or per tenant.
9. **Declare unique join pairs and increasing keys** `[design]`: Give a join table a composite primary key or `UNIQUE (a_id, b_id)`, so the same pair can't be inserted twice. Prefer keys that increase, such as `IDENTITY` or a UUIDv7 (made by the application, or by `uuidv7()` on Postgres 18), on engines that cluster rows by primary key.
10. **Prefer database primitives over ORM hooks** `[design]`: Use generated columns, `security_invoker` views, partial and expression indexes, exclusion constraints `[PG]` and `LANGUAGE sql STABLE` functions `[PG]` where an ORM hook would do the same job less reliably. Keep each trigger small and single-purpose, and never catch errors in a trigger that maintains another table, because a swallowed error leaves that table out of date with no trace.
11. **Use sound dialect types and `snake_case` names** `[design]`: Store instants as `TIMESTAMPTZ` on Postgres, as UTC `DATETIME(6)` on MySQL, and as ISO-8601 UTC text on SQLite. Declare hand-written SQLite tables `STRICT`. Use `IDENTITY` rather than `SERIAL`, and `NUMERIC` rather than `MONEY`. Keep Postgres identifiers lowercase `snake_case`, unless the repository has settled on another convention, such as TypeORM's quoted camelCase.

### Migrations & DDL

12. **Write in SQL what the ORM can't declare** `[audit]`: When the ORM's schema language can't declare a `CHECK`, a partial or expression index, a generated column, an exclusion constraint, a trigger, a view or an RLS policy, write it in a custom SQL migration rather than dropping the invariant. Keep those objects intact across introspection and push cycles, which rebuild the schema from the ORM's definition.
13. **Read every pending migration's SQL** `[audit]`: Look for a rename generated as `DROP` and `ADD`, which loses the column's data, lossy casts, full-table rewrites (adding a `STORED` generated column is one), `IF NOT EXISTS` on statements Postgres doesn't accept it on (`ADD CONSTRAINT`, `CREATE POLICY`, `CREATE TYPE`), enum values used in the transaction that adds them, and MariaDB-only syntax on MySQL. Know how the tool runs migrations: one transaction per file, one for every pending file, or none.
14. **Build indexes and constraints without blocking writes** `[audit]`: On a large table that is in use, create Postgres indexes `CONCURRENTLY`, and add `CHECK` and foreign-key constraints as `NOT VALID` before validating them. Set `lock_timeout` on any DDL that blocks, and backfill in batches outside the DDL transaction. To change a column that is in use, expand and contract, and let the old writers drain before backfilling.
15. **Change schema only through versioned, immutable migrations** `[audit]`: Never run `synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, `prisma db push` or `drizzle-kit push` against a shared or production database, and never edit a migration that has been applied. Run DDL over a direct connection, and guard destructive commands by checking which database they target, not by a `CI` flag.
16. **Test against production's engine** `[audit]`: Run dev and CI on production's engine and major version, with its extensions and its non-superuser roles. SQLite in tests against Postgres in production is a defect. So is a mocked database, when no test on a real engine covers logic that depends on a constraint. Test pending upgrades on realistic legacy rows.

### Access & tenancy

17. **Authorize every id a request names** `[audit]`: Scope every read, update and delete by id to the session's user, team or tenant. A tenant id the client sends, such as a `teamId` in the input, has to be authorized against the session as well. An ownership check on the same id earlier in the handler or in middleware counts. A shared cache in front of the query needs the tenant in its key, or one tenant's rows are served to the next.
18. **Resolve tenants from immutable ids** `[audit]`: Look a tenant up by an immutable, unique id from its provider, and match every id on the path to it: the repository's id and its owner's id, not the repository's id alone. Never look a tenant up by a login, slug or name, which can be renamed or reused. A `LIMIT 1` over a natural key that isn't unique can return the wrong tenant.
19. **Never let a missing value widen a query** `[audit]`: Prisma drops a filter whose value is `undefined`, at any depth, unless `strictUndefinedChecks` is on. Drizzle drops a `.where(undefined)`, and `and()` of nothing but `undefined`. Kysely drops a `.where()` whose result is discarded. Validate the values that scope a query before building it, and never pass a request object straight to `where:` or `data:`.
20. **Parameterize every raw-SQL entry point** `[audit]`: Bind every value, and check dynamic identifiers such as an `ORDER BY` column against a fixed list. Before flagging an escape hatch (`$queryRawUnsafe`, `sql.raw(...)`, `sql.unsafe(...)`, an interpolated `knex.raw()` or `query()`), trace what it interpolates; a constant, an allowlisted identifier or a validated value is fine.
21. **Put the tenant in child foreign keys** `[audit]`: Make a child and its parent share a tenant with a composite foreign key on `(tenant_id, parent_id)`. When the parent column is nullable, use `ON DELETE SET NULL (parent_id)` `[PG15+]`, so that `tenant_id` stays set. A pair kept as a deliberate snapshot, which has to survive a transfer, is exempt.
22. **Harden Postgres RLS, views, and `SECURITY DEFINER`** `[audit]`: Where RLS is used, enable it on each table, and add `FORCE ROW LEVEL SECURITY` where the application connects as the table's owner. Make every policy's `WITH CHECK` pin the tenant (a `FOR ALL` or `FOR UPDATE` policy reuses its `USING` when `WITH CHECK` is left out), cover every operation each client performs (an upsert needs an `UPDATE` policy), and connect as a role that is neither a superuser nor `BYPASSRLS`. Read the tenant setting through `NULLIF(current_setting(..., true), '')` with `SET LOCAL`, create views over RLS tables `WITH (security_invoker = true)` `[PG15+]`, and lock down every `SECURITY DEFINER` helper.

### Transactions & concurrency

23. **Run each unit of work in one transaction on one connection** `[audit]`: Wrap writes that belong together in one transaction, and never use the outer `db`, `pool` or `sql` handle inside it. A helper that opens its own transaction while its caller is already in one commits on its own, even if the caller rolls back, and holds a second connection, which can deadlock a small pool. Don't use `forEach(async ...)` inside a transaction, and don't swallow errors inside a Postgres transaction.
24. **Guard state changes in the write itself** `[audit]`: Counters, balances and status changes such as cancel, confirm and reschedule need the precondition in the write: an `UPDATE ... WHERE <precondition>` whose affected-row count is checked, an optimistic `WHERE version = $v`, or `SELECT ... FOR UPDATE`. A one-time credential, such as a reset or invite token, a backup code or a TOTP step, is consumed the same way, with `WHERE used_at IS NULL` and a checked row count.
25. **Run checks inside the transaction they guard** `[audit]`: A permission, lock or existence check that a write depends on must run inside the writing transaction, under the same row or advisory lock the writers take. Pass the transaction into check helpers. Never move a check above the transaction to keep the outer handle out of it.
26. **Serialize set invariants and quotas** `[audit]`: Rules such as "no overlapping bookings", "at most N per day" and an hourly cap have no single row to lock. Enforce them with an exclusion constraint `[PG]`, with `pg_advisory_xact_lock(<key>)` taken before the count, or with a counter row updated `WHERE n < cap`.
27. **Back find-or-create with unique constraints** `[audit]`: Every `findOrCreate`, `connectOrCreate`, `upsert` and check-then-insert dedupe needs a `UNIQUE` constraint behind it. Match each `ON CONFLICT` target to the exact partial or expression index, and handle the empty result `DO NOTHING RETURNING` gives on a conflict. Never use `INSERT OR REPLACE` or `REPLACE INTO` on a parent table with cascading children: both delete the old row first.
28. **Retry only what is safe to retry** `[audit]`: Retry the whole transaction on `40001`, `40P01` and `1213`, and when the connection was lost before `COMMIT` was sent. A connection lost during `COMMIT` may have committed, so retry that only behind an idempotency key, and commit an effect and its idempotency record in the same transaction. When a transaction locks several rows, lock them in a fixed key order, so two transactions can't deadlock each other.
29. **Claim queue work atomically and fence leases** `[audit]`: Claim a job in one statement (`FOR UPDATE SKIP LOCKED`, `DELETE ... RETURNING`) and give it a lease, so that a crashed worker's job can be reclaimed. Fence each completion, reschedule and release on the claim, as in `WHERE id = $1 AND attempts = $claimed`; zero rows updated means the lease was lost. Redis streams, cron batches and hosted queues need the same claim, and a cron that runs longer than its interval overlaps itself.
30. **Keep side effects after the durable write** `[audit]`: Don't call Stripe, an email service, an LLM or any other HTTP API inside `BEGIN ... COMMIT`, and never send a webhook or email before the write it announces has committed. Call them after the commit with an idempotency key, or use a transactional outbox when crash safety matters. The one exception is a lock held across a single bounded call that must not run twice at once, such as rotating a refresh token.
31. **Share pools, handle errors, and set timeouts** `[audit]`: Reuse one pool per process, except on Cloudflare Workers, which need a client per request inside `fetch`. Attach an `'error'` listener to the pool, release each checked-out client in `finally`, and refuse `rejectUnauthorized: false` on TLS. Set connection, statement and idle-in-transaction timeouts, and apply per-connection settings to every connection the pool opens.

### Queries & scale

32. **Avoid `NULL` and range traps in predicates** `[audit]`: `NOT IN` over a subquery returns no rows at all once the subquery returns a `NULL`; use `NOT EXISTS`, and decide what a `NULL` outer value should do. Compare nullable columns with a null-safe operator (`IS DISTINCT FROM` on Postgres, `NOT (a <=> b)` on MySQL, `IS NOT` on SQLite), and write timestamp ranges as half-open `[start, end)` rather than `BETWEEN`. Treat columns from the nullable side of a `LEFT JOIN`, scalar subqueries, and aggregates over an empty set as nullable.
33. **Keep indexed columns bare, and escape `LIKE` wildcards** `[audit]`: Keep an indexed column bare in a `WHERE` clause, or back the wrapped expression with an expression index or rewrite it as a range. Escape `\`, `%` and `_` in user input passed to `LIKE`. A literal substring test such as `strpos` or `position` is correct where wildcards would be misread; it can't use an index, which matters only on a large table.
34. **Bound every list and page by keyset** `[audit]`: Put an upper `LIMIT` on every list endpoint. Replace a deep `OFFSET` with a keyset seek on a unique tiebreaker, with a stated policy for `NULL` sort keys. A cursor over a sequence (`seq > $cursor`) on a table still being inserted into skips rows, because transactions don't commit in the order they took their numbers.
35. **Index the joins and filters you run** `[audit]`: Index the foreign-key columns used in joins and in parent deletes; Postgres and SQLite don't do it for you. In a composite B-tree, put the equality columns first and the range column last.
36. **Keep round trips constant as data grows** `[audit]`: Replace queries in loops, resolvers that query per item, and `Promise.all(ids.map(findOne))` with one bounded eager load or one set-based query. Collapse per-row writes into a batched statement, and say which per-row ORM hooks the batch skips. Push filtering, sorting and aggregation into SQL rather than pulling a table into JavaScript.
37. **Split sibling-collection Cartesian joins** `[audit]`: A flat `LEFT JOIN` across two to-many relations of the same parent multiplies their rows, as TypeORM's multi-`relations` loads, Sequelize's `hasMany` includes without `separate: true` and MikroORM's `LoadStrategy.JOINED` do. Split them into separate queries, use `LATERAL`, or aggregate each relation in its own subquery.

## Report format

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

A finding that spans several files may break its body into a sub-list. A fix of more than one statement goes in a SQL block under its finding, and when the fix belongs in a shared helper, name the helper.
