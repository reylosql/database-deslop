# Core SQL, Concurrency & Security Patterns

Verified: 2026-12-09 · Applies across Postgres 14–18, MySQL 8+, and SQLite in TypeScript applications.

## 1. Tenant isolation & input boundaries

- **Scope every by-id read, update, and delete (`unscoped-id`).** A handler with `session.orgId` that runs `WHERE id = $1` (or `findUnique({ where: { id } })`) without `AND org_id = $2` leaks or mutates other tenants' rows. Composite tenant FKs protect referential writes, not reads.
- **Guard `undefined` filters (`undefined-filter`).** Prisma (absent `strictUndefinedChecks`) and Drizzle `.where(undefined)` drop `undefined` clauses silently — validate required filter keys before calling `update`/`delete` and never construct optional filter objects that can collapse to `{}`.
- **Audit non-parameterizable SQL & ORM injection (`raw-sql-injection`).** Parameters cannot bind column names, table names, or `ASC`/`DESC` directions — map dynamic sort/filter identifiers through an explicit allowlist. Reject raw `req.body` spread into ORM `where:` (Prisma operator objects like `{ not: "" }`) or `data:` (mass-assigning `role`/`orgId`).
- **Flag disabled TLS verification (`tls-disabled`).** `ssl: { rejectUnauthorized: false }` disables certificate validation; pin the CA cert or fix the trust store instead.
- **Composite tenant foreign keys (`composite-tenant-fk`, design / high-isolation).** Add `UNIQUE (tenant_id, id)` on parent tables and `FOREIGN KEY (tenant_id, parent_id) REFERENCES parent (tenant_id, id)` on child tables so a child row cannot link across tenants. Caveat: `ON DELETE SET NULL` on a composite FK nulls **`tenant_id` too** and fails `NOT NULL` — on Postgres 15+ use `ON DELETE SET NULL (parent_id)`; on older versions/MySQL/SQLite use `ON DELETE RESTRICT` or `CASCADE` intentionally.

## 2. Transactions, concurrency & replay

- **Follow every handle and promise inside transactions (`tx-escape`).** Flag:
  1. Using outer `db`/`pool`/`sql` inside a transaction callback (`tx`).
  2. Unawaited promises or `array.forEach(async ...)` inside a transaction callback (work runs after `COMMIT`/`ROLLBACK`).
  3. Swallowing DB errors inside a `try/catch` in a Postgres transaction (transaction enters aborted state; `COMMIT` silently rolls back while handler returns 200) or MySQL (only the failed statement rolls back while the rest commits).
  4. Async callbacks passed to synchronous drivers (`better-sqlite3` throws, rolls back writes before `await`, and **commits writes after `await`**).
- **Atomic preconditions for read-modify-write (`lost-update`).** A plain transaction does not prevent two concurrent readers from seeing the same balance. Use conditional SQL (`UPDATE accounts SET balance_cents = balance_cents - $1 WHERE id = $2 AND $1 > 0 AND balance_cents >= $1 RETURNING balance_cents`), explicit optimistic version predicates (`WHERE id = $1 AND version = $2` checking `rowCount === 1`), or deterministic `ORDER BY id FOR UPDATE` locks.
- **Whole-transaction retries & post-commit replay (`replay-idempotency`).** Retry serialization/deadlock errors (`40001`, `40P01`, MySQL `1213`) around the **entire transaction** with bounded jittered backoff. Distinguish "known rollback" from "client timed out *after* commit": accept an idempotency key stored in the same transaction so a replayed request returns the original result instead of double-charging (a bare `23505` error is not a successful replay).
- **Keep external I/O out of transactions (`tx-external-io`).** Never call Stripe, email, LLM, or HTTP APIs inside `BEGIN ... COMMIT`. Smallest fix: call after `COMMIT` with a deterministic idempotency key; escalate to a Transactional Outbox when crash-after-commit recovery is required.
- **Upsert & replace hazards (`upsert-mismatch`).**
  - `ON CONFLICT (col)` fails at runtime if the backing unique index is partial (`WHERE ...`) or expression-based (`lower(email)`) unless the conflict target repeats the exact expression and predicate.
  - `INSERT ... ON CONFLICT DO NOTHING RETURNING id` returns **0 rows** when a row already exists — indexing `rows[0].id` throws.
  - `INSERT OR REPLACE` (SQLite) and `REPLACE INTO` (MySQL) **delete and re-insert** conflicting rows, silently firing `ON DELETE CASCADE` on child tables and resetting omitted columns to defaults. Use `ON CONFLICT (...) DO UPDATE` / `ON DUPLICATE KEY UPDATE`.
  - Every `findOrCreate` / `connectOrCreate` / webhook dedupe requires a real DB `UNIQUE` constraint.

## 3. Data integrity, null semantics & scaling

- **Constraints in SQL, not only TypeScript (`sql-invariant`).** Enforce ranges, enums, uniqueness, and foreign keys in SQL rather than trusting TS casts (`$type<>()`, Drizzle `text({ enum })`, hand-written interfaces, `as User[]`).
- **`NULL` in `CHECK` and `UNIQUE` (`null-constraints`).** `CHECK (price_cents > 0)` passes `NULL` unless paired with `NOT NULL`. Standard `UNIQUE (tenant_id, external_id)` allows unlimited `(1, NULL)` rows — use `UNIQUE NULLS NOT DISTINCT` `[PG15+]` or a partial unique index (`WHERE external_id IS NULL`) `[PG/SQLite]`.
- **Text uniqueness & collation (`text-collation`).** Postgres `email text unique` is **case-sensitive** (`Ada@x.com` and `ada@x.com` create two accounts) — enforce `CREATE UNIQUE INDEX ... ON users (lower(email))` or normalize + `CHECK (email = lower(email))`. MySQL's default `utf8mb4_0900_ai_ci` is **case- and accent-insensitive** (`'AbC' = 'abc'`, `'resume' = 'résumé'`) — use `utf8mb4_0900_as_cs` or `utf8mb4_bin` on case-sensitive tokens and slugs.
- **Soft deletes (`soft-delete`).** Flag broken consequences — a global `UNIQUE (email)` blocking re-signup, queries omitting `deleted_at IS NULL`, or missing PII purge/anonymization when a retention policy exists — rather than the column's existence. Never add a blind `to_jsonb(old)` delete-archive trigger onto PII tables.
- **Choose referential actions intentionally (`referential-action`).** Agents default every FK to `ON DELETE CASCADE`; verify whether deleting a user/parent should cascade, restrict (e.g., paid invoices/ledger rows), or `SET NULL`.
- **Cost proportional to N (`scaling-queries`).** Do not nitpick 2–3 constant queries. Flag loops issuing queries (`for`/`Promise.all(ids.map(...))`), sibling-collection `LEFT JOIN`s multiplying rows `M × N`, row-by-row write loops (batch with `UNNEST`/multi-row `VALUES`/`createMany`), and unbounded list queries missing `LIMIT` (use keyset pagination with a unique tiebreaker when deep pages matter, and `ORDER BY` whenever `LIMIT 1` is used).
- **Avoid `NOT IN` over nullable subqueries (`not-in-null`).** A single `NULL` in a `NOT IN (SELECT ...)` subquery causes the predicate to return 0 rows; rewrite to `NOT EXISTS` and confirm the desired policy when the outer key is `NULL`. Treat `LEFT JOIN` right-side columns and ungrouped `SUM`/`MIN`/`MAX`/`AVG` on empty sets as nullable in TypeScript types.

## 4. Rollouts & dev/test parity

- **Expand-and-contract with a writer-drain barrier (`expand-contract`).** When retyping or replacing a live column: (1) add the new nullable column, (2) deploy dual-writing code, (3) **wait until all old-version binaries have drained** (otherwise old writers still mutate the old column after backfill chunks!), (4) backfill in committed batches guarding against fresher writes, (5) verify parity, (6) switch reads and retire old writes, (7) contract in a later deploy.
- **Dev/test database parity (`dev-parity`).** Flag SQLite standing in for Postgres/MySQL in integration tests, major-version or extension drift (`pg_jsonschema`, `pg_trgm`, `btree_gist`), and tests that mock the DB module (`vi.mock("../db")`) instead of running real SQL against PGlite or a same-engine disposable container.
- **Never auto-sync schemas in production (`auto-sync-prod`).** Flag `synchronize: true`, `sequelize.sync({ alter: true })`, `orm.schema.updateSchema()`, and `prisma db push` / `drizzle-kit push` targeting shared or production databases.
