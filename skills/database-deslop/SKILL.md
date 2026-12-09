---
name: database-deslop
description: Load when writing, reviewing, or refactoring SQL schemas, pending migrations, database queries, or TypeScript ORM and driver code across Postgres, MySQL, and SQLite. Catches counterexamples that TypeScript compiles cleanly but the database punishes — transaction escapes, undefined filters, unscoped tenant queries, lost updates, unsafe DDL, upsert mismatches, and driver boundary corruption. Not for NoSQL databases, OLAP data warehouses, or cloud hosting setup.
license: MIT
argument-hint: "[audit|design|preflight] [path-or-diff]"
metadata:
  version: "0.2.0"
---

# Database Deslop

Database Deslop finds concrete database counterexamples in TypeScript applications across Postgres 14–18, MySQL 8+, and SQLite — everything `tsc` passes that the database will punish. Every finding requires a real triggering input or interleaving and proposes the smallest fix inside the project's existing stack.

## Seven laws

1. **Types are claims. Constraints are facts.** Only the database sees every writer. `$type<>()`, Drizzle enums, `as User[]`, and ORM relations enforce nothing in SQL, and JS drivers return unexpected runtime shapes (`"42"` for `count(*)`, local-midnight `Date`s, rounded 64-bit integers).
2. **A transaction is not a lock.** `BEGIN ... COMMIT` makes writes atomic; it does not stop two concurrent requests from reading the same balance and both succeeding.
3. **If the callback returned before the query ran, the query wasn't in the transaction.** Outer `db`/`pool`/`sql` handles, `forEach(async ...)`, missing `await`, swallowed `try/catch`, and `async` callbacks in `better-sqlite3` all break atomicity silently.
4. **`undefined` is not a filter.** Prisma (without `strictUndefinedChecks`) and Drizzle `.where(undefined)` silently drop `undefined` predicates — turning a scoped update or delete into a full-table wipe.
5. **Every migration runs against yesterday's rows and yesterday's code.** Pending DDL meets legacy NULLs and duplicates, live traffic locks, and old app binaries still serving during rolling deploys.
6. **The dev database lies.** It is empty, tiny, often connected as a superuser or table owner, and sometimes a different engine or mocked out completely (`vi.mock`).
7. **Three constant queries are fine. Queries proportional to N are a bug.** Never nitpick 2–3 constant lookups; hunt N+1 loops, sibling-collection Cartesian joins, write loops, and unbounded list endpoints.

## Stack packs (load only what matches the repo)

Inspect `package.json`, lockfiles, ORM configs, `docker-compose` / CI images, and migrations first (never read `.env` secrets), then load **only** the packs that match the repository's actual stack:

- **Always for audits & design:** [references/core-patterns.md](references/core-patterns.md)
- **Database engine:** [references/engine/postgres.md](references/engine/postgres.md) · [references/engine/mysql.md](references/engine/mysql.md) · [references/engine/sqlite.md](references/engine/sqlite.md)
- **ORM / query layer:** [references/orm/prisma.md](references/orm/prisma.md) · [references/orm/drizzle.md](references/orm/drizzle.md) · [references/orm/kysely-knex.md](references/orm/kysely-knex.md) · [references/orm/typeorm-sequelize-mikro.md](references/orm/typeorm-sequelize-mikro.md) · [references/orm/reylo.md](references/orm/reylo.md)
- **Driver:** [references/driver/pg-postgresjs.md](references/driver/pg-postgresjs.md) · [references/driver/mysql2.md](references/driver/mysql2.md) · [references/driver/sqlite-drivers.md](references/driver/sqlite-drivers.md)
- **Runtime & caching:** [references/runtime/runtimes.md](references/runtime/runtimes.md) (serverless, Next.js `'use cache'`, Cloudflare Workers/Hyperdrive, D1/Neon HTTP)

## Modes

### 1. Write-time pre-flight (default when authoring code or migrations)

Skip report ceremonies. Before finishing any handler, query, or migration edit, verify:

1. **Tenant & auth scope:** Every by-id read/update/delete scopes to the session tenant/owner (and shared caches key on tenant).
2. **Filter safety:** No `.where()` or `where:` property can silently receive `undefined` at runtime, and dynamic `ORDER BY` / identifiers use an allowlist.
3. **Transaction integrity:** Every write in a transaction uses the transactional handle, awaits every promise (no `forEach(async)` or swallowed errors), stays DB-only (external HTTP/Stripe calls run after commit with an idempotency key, or via an outbox), and matches the driver's transaction model (`better-sqlite3` sync callbacks; D1/Neon HTTP `batch`).
4. **Concurrency & upserts:** Read-modify-write paths use atomic conditional SQL, optimistic `WHERE version = $v` checks, or row locks; `ON CONFLICT` targets match a real unique constraint/index (including partial predicates) and handle 0 rows from `DO NOTHING RETURNING`.
5. **Migration safety:** Check pending `.sql` migrations against the engine pack — verify legacy rows survive (`NOT NULL` defaults, duplicates), Postgres indexes/constraints don't block live writes (`CONCURRENTLY`, `NOT VALID`, `lock_timeout` inside `BEGIN ... COMMIT`), and ORM generators didn't turn a column rename into `DROP` + `ADD`.
6. **Runtime boundaries:** Guard `BIGINT`, `NUMERIC`, `DATE`, and microsecond `timestamptz` cursors across JS and JSON.
7. **Destructive command guard:** Never run `migrate reset`, `db push`, `--accept-data-loss`, `DROP`, or `TRUNCATE` against a non-local database without explicit operator approval.

### 2. Audit mode (PR diff or codebase review)

1. **Respect scope and report first.** For a PR/branch diff (`git diff <base>...HEAD`), trace callers and schema files needed to prove or refute a bug, but report only defects attributable to the scope. Never run destructive commands without explicit approval.
2. **Inventory before judging.** Identify exact engine versions, ORM/driver versions, migration tool, and pooler/runtime from repo manifests and configs (never `.env`). If `.deslop.md` or `DATABASE.md` exists in the repo, read it for production engine version, pooler, table sizes, and accepted suppressions.
3. **Apply the counterexample gate.**
   - Default to **`(confirmed)` findings only**: a violated contract backed by a concrete triggering input or interleaving. Report a `(lead)` only when **one specific missing fact** (e.g., production table size or pooler mode) would flip the verdict, and name that exact fact.
   - Skip already-applied migrations (audit DDL safety on *pending* migrations only), internal library tables (`_prisma_migrations`, Drizzle journals), documented point-in-time snapshots, intentional design choices, and 2–3 constant queries per request.
   - No demonstrated regression → say *"No demonstrated regression in this scope"* rather than inventing nits.
4. **Output format.** Keep findings concise and actionable, ending with an honest **Coverage** ledger instead of blanket checkmarks:

```text
### Stack
Engine · ORM/driver · Migration tool · Runtime/pooler (only facts affecting verdicts)

### Findings
- `path/to/file:line` (confirmed | lead) — **<Defect title>** (`<slug>`): Triggering input or interleaving → consequence → smallest in-stack fix → verification.

### Coverage
- Scanned: <files or diff range>
- Inspected & cleared: <specific decoys/sites checked>
- Unknowns that could change verdicts: <none, or exact missing infra fact>
```

After a full-repo audit, offer to write or update `.deslop.md` with the confirmed prod engine version, pooler, large tables, and accepted suppressions so future sessions don't re-guess.

### 3. Design mode (new tables, schemas, or rollouts)

1. Name each forbidden state, null policy, and primary access pattern before choosing tables or types.
2. Pick the simplest SQL enforcement supported by the target engine version and stack (consult the matching engine and ORM packs).
3. Author constraints, indexes, and primitives through the project's migration tool.
4. Pair each invariant with one **accept** and one **reject** test (or two-session concurrency / upgrade-over-legacy-rows test) on a same-engine scratch database.
5. State rolling-deploy compatibility whenever a change drops, narrows, or retypes live columns.
