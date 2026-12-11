# Transactions, Concurrency, TypeScript ORMs & Round-Trip Hygiene

Audit and refactoring guide for transactions, concurrency, TypeScript/JavaScript ORM and driver investigation leads, primitive-by-tool support, verified single-statement SQL patterns, and Node/serverless pooler hygiene (Rules 1–2, 7, 10–18).

## Contents

1. [Transactions, Concurrency & Production Safety](#1-transactions-concurrency--production-safety)
2. [TypeScript ORM, Query Builder & Driver Stack Packs](#2-typescript-orm-query-builder--driver-stack-packs)
3. [Primitive-by-Stack Support Matrix](#3-primitive-by-stack-support-matrix)
4. [Single-Statement SQL Replacements](#4-single-statement-sql-replacements)
5. [Connection, Transaction & Pooler Hygiene](#5-connection-transaction--pooler-hygiene)

## 1. Transactions, Concurrency & Production Safety

### Missing or misused transactions

Two of the most frequent real-world bugs in TypeScript backends are multi-step mutations executed without a transaction and queries inside a transaction callback that accidentally reference the outer `db`/`pool`/`sql` instead of `tx`:

```ts
// Bad: second write runs on outer `db` outside the transaction — commits even if tx rolls back
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // BUG: uses outer db, not tx
});
```

Check every transaction boundary (Prisma `$transaction`, Drizzle `db.transaction`, Kysely `db.transaction().execute`, Knex `db.transaction` + `.transacting(trx)`, TypeORM `dataSource.transaction`, Sequelize `sequelize.transaction` — checking CLS config first, `postgres.js` `sql.begin`, `pg` `pool.connect()`, Reylo `.run(tx, ...)`) for four silent failure modes:

1. **Outer handle inside `tx`:** referencing `db`/`pool`/`prisma`/`sql` instead of `tx`.
2. **Unawaited writes:** `items.forEach(async ...)` or unawaited promises inside a transaction callback execute *after* `COMMIT`/`ROLLBACK`.
3. **Swallowed errors inside Postgres transactions:** catching a DB error inside `BEGIN ... COMMIT` without a `SAVEPOINT` leaves Postgres in aborted state (`25P02`) while the handler may still return 200.
4. **Driver transaction model mismatches:** passing an `async` callback to `better-sqlite3`'s synchronous `db.transaction(...)` throws, rolls back pre-`await` writes, and **auto-commits post-`await` writes**; stateless HTTP drivers (Cloudflare D1, Neon HTTP) lack interactive transactions and require `batch()`.

### Schema auto-sync in production

Never enable runtime schema auto-synchronization or destructive schema push against shared or production databases — it can drop columns, rebuild tables under locks, or race across app replicas:

- TypeORM: `synchronize: true`
- Sequelize: `sequelize.sync({ alter: true })` / `{ force: true }`
- MikroORM: `orm.schema.updateSchema()` at runtime in production
- Prisma / Drizzle: `prisma db push` or `drizzle-kit push` against shared/production databases

### Unsafe raw-SQL entry points

When dropping to raw SQL, verify every interpolated value uses a bound parameter — never string concatenation or template interpolation in unsafe entry points:

- Prisma: `$queryRawUnsafe` / `$executeRawUnsafe` (use tagged `` $queryRaw`...` `` instead)
- Drizzle: `sql.raw(...)` with interpolated input (use `` sql`...` `` tagged template)
- Kysely: `sql.raw(...)` / `sql.lit(...)` with untrusted input (use `` sql`...` `` tagged template)
- Knex: `` knex.raw(`... ${x}`) `` instead of `knex.raw('... ?', [x])`
- TypeORM: `` manager.query(`... ${x}`) `` or `` .where(`email = '${x}'`) `` without parameter arrays/named params
- Sequelize: `` sequelize.query(`... ${x}`) `` without `replacements` or `bind`
- `postgres.js`: `` sql.unsafe(`... ${x}`) `` instead of tagged `` sql`...` `` or parameterized `sql.unsafe(query, params)`
- `pg` / `mysql2` / `better-sqlite3`: template strings concatenated into `.query(...)` / `.prepare(...)` without `$1` / `?` parameter arrays
- **Non-parameterizable identifiers & ORM filter traps:** allowlist dynamic `ORDER BY` columns/directions; reject raw `req.body` spread into Prisma `where:` (operator objects like `{ not: "" }`) or `data:` (mass assignment); guard `undefined` filters on Prisma (without `strictUndefinedChecks`) and Drizzle `.where(undefined)`, which silently drop the `WHERE` predicate.

### In-stack concurrency toolkit

Choose the lightest concurrency mechanism that enforces the invariant:

1. **Atomic SQL update (preferred for single-row counters/balances/state flips):** validate the precondition in `WHERE` (including `$amount > 0` so negative debits cannot credit!).
2. **Optimistic locking (version column):** for unit-of-work ORMs that read-modify-save, add `version INT NOT NULL DEFAULT 1` and require `WHERE id = $1 AND version = $2` with `SET version = version + 1` (0 rows updated → conflict error or whole-transaction retry).
3. **Pessimistic row locking (`SELECT ... FOR UPDATE`) with deterministic lock order:** when updating multiple rows (e.g., transfer from account A to B), always lock rows in consistent key order (`ORDER BY id FOR UPDATE`) so concurrent opposing transfers cannot deadlock.
4. **Isolation-level awareness & MySQL InnoDB gap locks:** Postgres defaults to `READ COMMITTED`; MySQL InnoDB defaults to `REPEATABLE READ`. Under InnoDB `REPEATABLE READ`, an unindexed `UPDATE`/`DELETE` scans and locks every examined row plus index gaps, and concurrent `SELECT ... FOR UPDATE` on missing rows or `INSERT ... ON DUPLICATE KEY UPDATE` place gap locks that frequently deadlock. Index write predicates and inspect lock waits under concurrency.
5. **Whole-transaction retries & replay idempotency:** on serialization failure or deadlock (`40001`, `40P01` on Postgres; error `1213` on MySQL), retry the **entire transaction** with bounded exponential backoff + jitter — never retry a single failed statement mid-transaction, and never retry integrity violations (`23505`, `23503`, `23514`). Store an idempotency key in the same transaction when clients may retry after a post-commit timeout.
6. **Upsert & replace hazards:** verify `ON CONFLICT` targets match an actual unique constraint/index (including partial predicates or expressions), handle 0 rows returned by `ON CONFLICT DO NOTHING RETURNING`, and never use SQLite `INSERT OR REPLACE` or MySQL `REPLACE INTO` on parent tables with cascading children (they `DELETE` + `INSERT`, firing `ON DELETE CASCADE` and resetting omitted columns).
7. **SQLite write transactions (`BEGIN IMMEDIATE`):** under `WAL` mode, a deferred `BEGIN` that reads first and later upgrades to a write fails immediately with `SQLITE_BUSY` regardless of `busy_timeout`. Start write transactions with `BEGIN IMMEDIATE` (e.g., `db.transaction(fn).immediate()` in `better-sqlite3`).

## 2. TypeScript ORM, Query Builder & Driver Stack Packs

Load **only** the dedicated stack pack(s) matching the repository's dependencies — each pack carries version-verified counterexamples and false-positive guards:

| Layer | Dedicated Stack Packs |
| --- | --- |
| **ORMs & query layers** | [orm/prisma.md](orm/prisma.md) · [orm/drizzle.md](orm/drizzle.md) · [orm/kysely.md](orm/kysely.md) · [orm/knex.md](orm/knex.md) · [orm/typeorm.md](orm/typeorm.md) · [orm/sequelize.md](orm/sequelize.md) · [orm/mikro-orm.md](orm/mikro-orm.md) · [orm/reylo.md](orm/reylo.md) |
| **Drivers** | [driver/pg.md](driver/pg.md) · [driver/postgres-js.md](driver/postgres-js.md) · [driver/mysql2.md](driver/mysql2.md) · [driver/better-sqlite3.md](driver/better-sqlite3.md) · [driver/node-sqlite.md](driver/node-sqlite.md) · [driver/libsql.md](driver/libsql.md) |
| **Runtimes & caching** | [runtime/runtimes.md](runtime/runtimes.md) (Cloudflare Workers/Hyperdrive, PgBouncer, D1/Neon HTTP, Next.js `'use cache'`, serverless) |

## 3. Primitive-by-Stack Support Matrix

Use this matrix to recommend the **exact in-stack path** when adding database primitives in a TypeScript project:

| Tool | `CHECK` / Partial Unique Index | Generated Column (Read-Only Mapping) | Views / Triggers / RLS | Non-Transactional DDL (`CONCURRENTLY`) |
| --- | --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` (`partialIndexes` preview exists for partial indexes) | Custom SQL migration; omit from writes (`@default(dbgenerated(...))` can break `db pull`) | Custom SQL migration (`views` preview is read-only) | `prisma migrate deploy` runs every migration inside a transaction with no per-file opt-out; run `CONCURRENTLY` in a separate non-transactional SQL step |
| **Drizzle Kit** | Native `check()` and `.where(...)` on Postgres/SQLite; custom SQL via `drizzle-kit generate --custom` | Native `.generatedAlwaysAs(...)` on Postgres/MySQL/SQLite | Custom SQL via `--custom` | Drizzle's built-in migrator wraps migrations in a transaction; run `CONCURRENTLY` via a separate operational step |
| **Knex / Kysely** | `knex.schema.raw(...)` / `` sql`...`.execute(db) `` in migration files | Raw SQL in migration; use `GeneratedAlways<T>` (not `Generated<T>`) in Kysely for read-only DB-generated columns | Raw SQL in migration | Knex: `export const config = { transaction: false }`; Kysely: `Migrator` owns the transaction on Postgres (disable transactions on the migrator or run in a separate non-transactional step) |
| **TypeORM** | `@Check(...)` / `@Index({ where: ... })` or `queryRunner.query(...)` in migrations | `@Column({ generatedType: 'STORED', asExpression: ... })` or raw SQL | `queryRunner.query(...)` in migrations | Set `transaction = false` on the migration class **and** set `migrationsTransactionMode: 'each'` or `'none'` (default `'all'` ignores it) |
| **Sequelize / MikroORM** | `queryInterface.sequelize.query(...)` / `this.addSql(...)` in migrations | Raw SQL in migration; mark attribute read-only | Raw SQL in migration | Disable per-migration transaction wrapper (`isTransactional(): boolean { return false; }` in MikroORM) |
| **SQL-first migrations** (Atlas, dbmate, Goose, raw `.sql`) | Native SQL directly in schema/migration files | Native SQL directly | Native SQL directly | Run outside transaction block (e.g., `-- migrate:no-transaction`, `-- +goose NO TRANSACTION`, or standalone file) |

## 4. Single-Statement SQL Replacements

Collapse multiple queries into one SQL statement when round trips **scale with data**, create a **race**, or sit on a **measured hot path** — do not blindly merge 2–3 constant queries if the combined statement produces a worse query plan.

### Nested parent + children without N+1 or Cartesian multiplication

Postgres (`LATERAL` + `jsonb_agg`, casting unbounded 64-bit IDs to `::text` for JS/JSON consumers):

```sql
select
  u.id::text as id,
  u.name,
  coalesce(p.posts, '[]'::jsonb) as posts,
  latest.last_login_at
from users u
left join lateral (
  select jsonb_agg(
    jsonb_build_object('id', p.id::text, 'title', p.title, 'created_at', p.created_at)
    order by p.created_at desc
  ) as posts
  from posts p
  where p.author_id = u.id
) p on true
left join lateral (
  select l.occurred_at as last_login_at
  from logins l
  where l.user_id = u.id
  order by l.occurred_at desc
  limit 1
) latest on true
where u.id = $1;
```

Note on MySQL and SQLite: MySQL's `JSON_ARRAYAGG(...)` does not guarantee element ordering (sort in an outer query or app code if order matters); SQLite's `json_group_array(json_object(...))` over a `LEFT JOIN` yields `[{"id":null}]` on zero children unless wrapped in a correlated subquery or filtered with `FILTER (WHERE p.id IS NOT NULL)`.

### Multi-metric counts in one pass

Only combine counts when scanning the same table benefits from one pass — do not replace two selective index-only probes with a full table scan:

```sql
-- Postgres: FILTER (WHERE ...)
select
  count(*) filter (where published and created_at >= $1) as new_published,
  count(*) filter (where not published) as drafts
from posts;
```

On MySQL 8+ (which lacks `FILTER`), use `SUM(published AND created_at >= ?)` and `SUM(NOT published)` (wrapped in `COALESCE(..., 0)` so an empty table returns `0` instead of `NULL`).

### Atomic state transition & structured error handling

Always validate positive amounts (`$1 > 0`) so a negative debit cannot credit the balance:

```sql
update accounts
set balance_cents = balance_cents - $1
where id = $2
  and $1 > 0
  and balance_cents >= $1
returning id, balance_cents;
```

Zero rows returned tells the caller the account was missing, the amount was invalid, or funds were insufficient without a race window. When catching structured constraint errors (`23505`, `23503`, `23P01` on Postgres; `ER_DUP_ENTRY` on MySQL; `SQLITE_CONSTRAINT_UNIQUE` on SQLite), remember that on Postgres **any error inside an open transaction aborts the transaction** — use `INSERT ... ON CONFLICT` or a `SAVEPOINT` rather than catching `23505` directly inside a live transaction.

### Fill-only-empty updates & optional JSON patches

```sql
-- Atomic fill-only-empty without overwriting concurrent writers
update orders
set
  ships_on = coalesce(ships_on, $1),
  receipt = coalesce(receipt, $2)
where id = $3
  and (ships_on is null or receipt is null)
returning id, ships_on, receipt;
```

When a Postgres `PATCH` needs omitted-key-keeps-current vs. explicit-JSON-`null`-clears semantics, `jsonb_populate_record` can do it in one statement — **only** with an explicit `SET (col1, col2)` allowlist and boundary validation, because `jsonb_populate_record` silently ignores mis-cased/unknown keys and coerces JSON numbers into text columns:

```sql
update users u
set (name, bio) = (
  select p.name, p.bio
  from jsonb_populate_record(u, $1::jsonb) as p
)
where u.id = $2
returning u.id, u.name, u.bio;
```

### Set-based list membership & bulk inserts

Avoid dynamically generating `IN ($1, $2, ..., $5000)`, which busts prepared-statement caches and hits parameter limits. **Never `JOIN` directly against an unpacked list** — duplicate inputs like `[7, 7]` return duplicate rows; use `IN (SELECT ...)` or `EXISTS`:

```sql
-- Postgres: 1 array parameter, deduplicated membership semantics
select id, email from users where id = any($1::bigint[]);

-- Postgres: 1-round-trip bulk insert (ON CONFLICT DO NOTHING RETURNING returns ONLY newly inserted rows)
insert into posts (author_id, title)
select p.author_id, p.title
from jsonb_to_recordset($1::jsonb) as p(author_id bigint, title text)
on conflict (author_id, title) do nothing
returning id;
```

On MySQL and SQLite, unpack a single JSON array parameter inside `IN (SELECT ...)` so duplicate input values never duplicate output rows:

```sql
-- MySQL 8+: 1 JSON array parameter, duplicate-safe membership
select u.id, u.email
from users u
where u.id in (
  select ids.id
  from json_table(?, '$[*]' columns (id bigint path '$')) as ids
);

-- SQLite: 1 JSON array parameter, duplicate-safe membership
select u.id, u.email
from users u
where u.id in (
  select cast(ids.value as integer)
  from json_each(?1) as ids
);
```

### Gapless time-series buckets (`[PG]`)

Specify the reporting time zone explicitly (never rely on ambient session `TimeZone`), and exclude the upper bound to preserve half-open `[start, end)` semantics:

```sql
-- Postgres: daily buckets in a defined reporting timezone over [start_date, end_date)
with bounds as (
  select
    ($1::date)::timestamp as start_local,
    ($2::date)::timestamp as end_local,
    $3::text as tz
),
days as (
  select
    d::date as bucket_date,
    (d at time zone b.tz) as bucket_start,
    ((d + interval '1 day') at time zone b.tz) as bucket_end
  from bounds b,
       generate_series(b.start_local, b.end_local - interval '1 day', interval '1 day') as d
)
select
  days.bucket_date,
  count(o.id) as orders
from days
left join orders o
  on o.placed_at >= days.bucket_start
 and o.placed_at <  days.bucket_end
group by days.bucket_date
order by days.bucket_date;
```

## 5. Connection, Transaction & Pooler Hygiene

- **Instantiate one shared pool/client per process (except Cloudflare Workers).** Flag creating a new `Pool`, `PrismaClient`, `DataSource`, or `Knex` instance inside Node request handlers (exhausts DB connections under concurrency), and cache the dev singleton on `globalThis` in HMR frameworks like Next.js. **Exception:** Cloudflare Workers require a per-request client inside `fetch` (see [runtime/runtimes.md](runtime/runtimes.md)).
- **Keep transactions short and DB-only.** Move Stripe, email, LLM, and HTTP calls outside `BEGIN ... COMMIT` (smallest fix: call after `COMMIT` with an idempotency key; escalate to a **Transactional Outbox** with stale-claim recovery when crash-after-commit recovery is required).
- **Never fire concurrent queries on one transaction connection.** `Promise.all([tx.query(a), tx.query(b)])` on a single connection causes protocol errors or implicit serialization; `await` sequentially or combine when warranted.
- **Attach pool and client `'error'` listeners, release in `finally`, and validate TLS.** Idle connections drop during failovers; unhandled `'error'` events crash Node processes (`pg`), a missed `client.release()` permanently drains the pool, and `ssl: { rejectUnauthorized: false }` disables TLS certificate validation.
- **Configure transaction-mode poolers (PgBouncer / Supavisor) explicitly.** Named prepared statements collide across pooled sessions unless PgBouncer 1.21+ enables `max_prepared_statements` or the driver sets `prepare: false`. **Exception:** Cloudflare Hyperdrive natively supports named prepared statements — do not disable them there (see [runtime/runtimes.md](runtime/runtimes.md)). Keep serverless per-instance `max` pool sizes small.
- **Configure explicit timeouts and SQLite pragmas cleanly.** Set `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` on Postgres (and `max_execution_time` on MySQL). On SQLite, `PRAGMA journal_mode = WAL` persists on the file, while `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout` are per-connection (note `better-sqlite3` 13+ and `node:sqlite` already enable `foreign_keys = 1` by default).
- **Stream large exports.** Use cursor/row streaming (`pg-cursor`, `pg-query-stream`, `mysql2` `.stream()`) for multi-megabyte exports and backfills rather than buffering all rows in JS heap memory.
