# Transactions, Concurrency, TypeScript ORMs & Round-Trip Hygiene

Audit and refactoring guide for Pillars 1, 2, and 3: transaction boundaries, concurrency control, TypeScript/JavaScript ORM and driver investigation leads, primitive-by-tool support, verified single-statement SQL patterns, and Node/serverless pooler hygiene.

## Contents

1. [Transactions, Concurrency & Production Safety](#1-transactions-concurrency--production-safety)
2. [TypeScript ORM, Query Builder & Driver Investigation Leads](#2-typescript-orm-query-builder--driver-investigation-leads)
3. [Primitive-by-Stack Support Matrix](#3-primitive-by-stack-support-matrix)
4. [Single-Statement SQL Replacements](#4-single-statement-sql-replacements)
5. [Connection, Transaction & Pooler Hygiene](#5-connection-transaction--pooler-hygiene)

## 1. Transactions, Concurrency & Production Safety

### Missing or misused transactions (`tx-missing-boundary`)

Two of the most frequent real-world bugs in TypeScript backends are multi-step mutations executed without a transaction and queries inside a transaction callback that accidentally reference the outer `db`/`pool`/`sql` instead of `tx`:

```ts
// Bad: second write runs on outer `db` outside the transaction — commits even if tx rolls back
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // BUG: uses outer db, not tx
});
```

Check every transaction boundary (Prisma `$transaction`, Drizzle `db.transaction`, Kysely `db.transaction().execute`, Knex `db.transaction` + `.transacting(trx)`, TypeORM `dataSource.transaction`, Sequelize `sequelize.transaction` + `{ transaction: t }`, `postgres.js` `sql.begin`, `pg` `pool.connect()`) to ensure every query inside uses the transactional handle.

### Schema auto-sync in production (`tx-auto-sync-prod`)

Never enable runtime schema auto-synchronization or destructive schema push against shared or production databases — it can drop columns, rebuild tables under locks, or race across app replicas:

- TypeORM: `synchronize: true`
- Sequelize: `sequelize.sync({ alter: true })` / `{ force: true }`
- MikroORM: `orm.schema.updateSchema()` at runtime in production
- Prisma / Drizzle: `prisma db push` or `drizzle-kit push` against shared/production databases

### Unsafe raw-SQL entry points (`sec-raw-sql-injection`)

When dropping to raw SQL, verify every interpolated value uses a bound parameter — never string concatenation or template interpolation in unsafe entry points:

- Prisma: `$queryRawUnsafe` / `$executeRawUnsafe` (use tagged `` $queryRaw`...` `` instead)
- Drizzle: `sql.raw(...)` with interpolated input (use `` sql`...` `` tagged template)
- Kysely: `sql.raw(...)` / `sql.lit(...)` with untrusted input (use `` sql`...` `` tagged template)
- Knex: `` knex.raw(`... ${x}`) `` instead of `knex.raw('... ?', [x])`
- TypeORM: `` manager.query(`... ${x}`) `` or `` .where(`email = '${x}'`) `` without parameter arrays/named params
- Sequelize: `` sequelize.query(`... ${x}`) `` without `replacements` or `bind`
- `postgres.js`: `` sql.unsafe(`... ${x}`) `` instead of tagged `` sql`...` `` or parameterized `sql.unsafe(query, params)`
- `pg` / `mysql2` / `better-sqlite3`: template strings concatenated into `.query(...)` / `.prepare(...)` without `$1` / `?` parameter arrays

### In-stack concurrency toolkit (`conc-lost-update`, `conc-lock-ordering-retries`)

Choose the lightest concurrency mechanism that enforces the invariant:

1. **Atomic SQL update (preferred for single-row counters/balances/state flips):** validate the precondition in `WHERE` (including `$amount > 0` so negative debits cannot credit!).
2. **Optimistic locking (version column):** for unit-of-work ORMs that read-modify-save, add `version INT NOT NULL DEFAULT 1` and require `WHERE id = $1 AND version = $2` with `SET version = version + 1` (0 rows updated → conflict error or whole-transaction retry).
3. **Pessimistic row locking (`SELECT ... FOR UPDATE`) with deterministic lock order:** when updating multiple rows (e.g., transfer from account A to B), always lock rows in consistent key order (`ORDER BY id FOR UPDATE`) so concurrent opposing transfers cannot deadlock.
4. **Isolation-level awareness & MySQL InnoDB gap locks:** Postgres defaults to `READ COMMITTED`; MySQL InnoDB defaults to `REPEATABLE READ`. Under InnoDB `REPEATABLE READ`, an unindexed `UPDATE`/`DELETE` scans and locks every examined row plus index gaps, and concurrent `SELECT ... FOR UPDATE` on missing rows or `INSERT ... ON DUPLICATE KEY UPDATE` place gap locks that frequently deadlock. Index write predicates and inspect lock waits under concurrency.
5. **Whole-transaction retries:** on serialization failure or deadlock (`40001`, `40P01` on Postgres; error `1213` on MySQL), retry the **entire transaction** with bounded exponential backoff + jitter — never retry a single failed statement mid-transaction, and never retry integrity violations (`23505`, `23503`, `23514`).
6. **SQLite write transactions (`BEGIN IMMEDIATE`):** under `WAL` mode, a deferred `BEGIN` that reads first and later upgrades to a write fails immediately with `SQLITE_BUSY` regardless of `busy_timeout`. Start write transactions with `BEGIN IMMEDIATE` (e.g., `db.transaction(fn).immediate()` in `better-sqlite3`).

## 2. TypeScript ORM, Query Builder & Driver Investigation Leads

Treat this table as **investigation leads**, not automatic verdicts. Always check the project's library version, actual emitted SQL, migrations/catalog, and whether a backing `UNIQUE` constraint exists before reporting a finding.

| Library | Investigation Lead (What to Inspect) | What to Verify & Real Risk | In-Stack Fix / SQL Escape Hatch |
| --- | --- | --- | --- |
| **Prisma** | `include` on hot/deep paths; `connectOrCreate`; nested writes; `upsert`; `$transaction(async tx => ...)` calling external I/O; `DateTime` without `@db.Timestamptz`; `String[]`; `new PrismaClient()` without `globalThis` guard | Default `include` uses bounded batched queries (not N+1), though deep trees add round trips (`relationJoins` is still Preview in 7.x and unsupported on SQLite); `connectOrCreate` is racy under concurrency; `upsert` is native `ON CONFLICT` only when one unique field is matched with the same value in `create`, one model, and no nested reads/writes; `DateTime` defaults to zoneless `timestamp(3)` on Postgres; dev HMR instantiates extra pools without a `globalThis` singleton | Keep `$transaction` DB-only; use `@db.Timestamptz` for UTC instants; cache singleton on `globalThis` in dev; replace racy `connectOrCreate` or measured multi-step write hotspots with parameterized `` $queryRaw`...` `` `INSERT ... ON CONFLICT ... RETURNING` |
| **Drizzle** | `text({ enum: [...] })` or `jsonb().$type<...>()` without SQL `CHECK`; `bigint({ mode: "number" })`; `relations()` without `.references()`; bare `timestamp()` on Postgres; `$onUpdate` hooks; `sql.raw()` | Verify migrations/catalog — without matching SQL constraints, invalid values pass non-Drizzle writers; `mode: "number"` truncates integers past `2^53 - 1` unless bounded; bare `timestamp()` omits time zone (fine only for civil local times); `$onUpdate` skips raw/bulk SQL | Add SQL `CHECK`, `.references()`, `bigint({ mode: "bigint" })` for unbounded 64-bit IDs, `{ withTimezone: true }` for instants, tagged `` sql`...` `` templates, and DB triggers for write-wide `updated_at` |
| **Reylo** | `.sql` statements with `NOT IN (NULL)`, `BETWEEN` on timestamps, non-SARGable predicates, unbounded `SELECT`s without `LIMIT`, `.run()` inside `for`/`Promise.all` loops, multi-write flows outside one transaction; missing DB constraints/indexes/RLS | Reylo infers TypeScript types from the live database schema and statement analysis — it reflects constraints and indexes that exist in SQL, so missing `CHECK`s, composite tenant FKs, RLS policies, or FK indexes still need to be authored in the schema/migrations | Add missing SQL constraints/indexes/RLS in schema migrations; collapse `.run()` loops into `UNNEST`/`jsonb_to_recordset`/set-based SQL; wrap multi-statement writes in one transaction; check driver pool/timeouts |
| **Kysely** | Hand-maintained `Database` TS types drifting from real schema/nullability; `db` used inside `db.transaction().execute(async trx => ...)`; `sql.raw()` / `sql.lit()`; flat multi-collection `leftJoin`s; loop `.insertInto()` | Hand-typed interfaces drift silently when migrations change unless generated (`kysely-codegen`) and checked in CI; referencing outer `db` escapes the transaction; flat sibling `leftJoin`s multiply rows | Run schema codegen + typecheck in CI; pass `trx` to every query inside transactions; use `jsonArrayFrom`/`jsonObjectFrom` or split queries instead of sibling `leftJoin`s; batch inserts with `.values(rows)` |
| **Knex** | Missing `.transacting(trx)` inside `knex.transaction`; `knex.raw()` template interpolation; per-request `knex({...})` creation; loop inserts/updates | Omitting `.transacting(trx)` on any query inside a transaction callback silently runs it on a separate pooled connection outside the transaction; raw interpolation causes SQLi | Pass `trx` directly (`trx('orders').insert(...)`) instead of `knex('orders').transacting(trx)`; bind parameters with `knex.raw('... ?', [val])`; batch with `knex.batchInsert()` |
| **TypeORM** | `synchronize: true`; `find({ relations: [...] })` with 2+ sibling 1:N relations; `lazy` promise relations in loops; `findOne()` + mutate + `.save()` without `@VersionColumn` | `synchronize: true` can drop or rewrite prod tables; flat `LEFT JOIN` across sibling collections multiplies rows M × N; lazy promises trigger N+1s; `.save()` without optimistic locking risks lost updates | Disable `synchronize` in prod; use `relationLoadStrategy: 'query'` or split queries for sibling collections; add `@VersionColumn` or targeted `QueryBuilder.update()` with precondition predicates |
| **Sequelize** | `include` with 2+ `hasMany` associations without `separate: true`; `sequelize.sync({ alter: true })`; `findOrCreate` without DB unique index; hooks skipped by `bulkCreate`/`update` | Flat `LEFT JOIN` across multiple `hasMany` relations causes Cartesian row explosion; runtime `sync` is unsafe in prod; `findOrCreate` races without a backing unique index | Pass `separate: true` on `hasMany` includes; use migrations instead of `sync()`; add DB unique indexes; project columns with `attributes` on wide tables |
| **MikroORM** | Shared global `orm.em` across requests; `populate` with `LoadStrategy.JOINED` on multiple 1:N collections; Unit of Work holding huge entity sets in batch loops | Using the root `EntityManager` across concurrent requests leaks identity-map state across users; joined loading on sibling collections multiplies rows; large identity maps bloat memory | Use `RequestContext` or `orm.em.fork()` per request; use `LoadStrategy.BALANCED` or `SELECT_IN`; call `em.clear()` between batch chunks |
| **`pg` (`node-postgres`)** | Missing `pool.on('error', ...)`; `new Pool()` / `new Client()` per request; `pool.connect()` without `try { ... } finally { client.release() }`; `setTypeParser(20, Number)`; `Promise.all` on one `PoolClient` | Unhandled pool errors crash Node on idle disconnects/failover; leaked `connect()` exhausts the pool permanently; parsing OID 20 (`int8`) as `Number` silently corrupts `BIGINT` > `2^53 - 1` | Keep one module-level `Pool` with an `'error'` listener; always release in `finally`; keep `int8` as string/`BigInt`; serialize queries on a single transaction client |
| **`postgres.js`** | Default named prepared statements behind PgBouncer/Supavisor transaction pooling; outer `sql` used inside `sql.begin(async tx => ...)`; `sql.unsafe()` with interpolation | Prepared statements collide across pooled sessions (`prepared statement already exists`); outer `sql` bypasses the transaction | Set `prepare: false` for transaction-mode poolers (unless PgBouncer 1.21+ `max_prepared_statements` is configured); pass `tx` through; use tagged `` sql`...` `` |
| **`mysql2`** | Default `supportBigNumbers: false`; `decimalNumbers: true`; `multipleStatements: true`; dynamic `IN (?, ?, ...)` passed to `.execute()` | `BIGINT` > `2^53 - 1` silently rounds into JS `number`; `decimalNumbers: true` converts `DECIMAL` to float; dynamic `.execute()` leaks server prepared statements | Enable `supportBigNumbers: true` + `bigNumberStrings: true` when handling 64-bit IDs; keep `decimalNumbers: false`; disable `multipleStatements`; use `JSON_TABLE` for variable-length lists |
| **`better-sqlite3` / `@libsql/client`** | Missing per-connection `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout`; deferred `BEGIN` on read-then-write txns; unindexed scans blocking Node's event loop; N+1 loops over remote Turso/libSQL HTTP | Foreign keys are silently off by default on SQLite; deferred transactions fail immediately with `SQLITE_BUSY` on write upgrade; remote HTTP round trips amplify N+1 latency | Run `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout = 5000` on every connection open; use `db.transaction(fn).immediate()` for writes; batch queries over remote libSQL |

## 3. Primitive-by-Stack Support Matrix

Use this matrix to recommend the **exact in-stack path** when adding database primitives in a TypeScript project:

| Tool | `CHECK` / Partial Unique Index | Generated Column (Read-Only Mapping) | Views / Triggers / RLS | Non-Transactional DDL (`CONCURRENTLY`) |
| --- | --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` (`partialIndexes` preview exists for partial indexes) | Custom SQL migration; omit from writes (`@default(dbgenerated(...))` can break `db pull`) | Custom SQL migration (`views` preview is read-only) | Put a single `CREATE INDEX CONCURRENTLY` statement alone in its own migration file |
| **Drizzle Kit** | Native `check()` and `.where(...)` on Postgres/SQLite; custom SQL via `drizzle-kit generate --custom` | Native `.generatedAlwaysAs(...)` on Postgres/MySQL/SQLite | Custom SQL via `--custom` | Drizzle's built-in migrator wraps migrations in a transaction; run `CONCURRENTLY` via a separate operational step/script |
| **Knex / Kysely** | `knex.schema.raw(...)` / `` sql`...`.execute(db) `` in migration files | Raw SQL in migration; mark field read-only (`Generated<T>` in Kysely) | Raw SQL in migration | Knex: `export const config = { transaction: false }`; Kysely: run outside `db.transaction()` |
| **TypeORM** | `@Check(...)` / `@Index({ where: ... })` or `queryRunner.query(...)` in migrations | `@Column({ generatedType: 'STORED', asExpression: ... })` or raw SQL | `queryRunner.query(...)` in migrations | Set `transaction = false` on the migration class |
| **Sequelize / MikroORM** | `queryInterface.sequelize.query(...)` / `this.addSql(...)` in migrations | Raw SQL in migration; mark attribute read-only | Raw SQL in migration | Disable per-migration transaction wrapper (`isTransactional(): boolean { return false; }` in MikroORM) |
| **SQL-first migrations** (Reylo Migrate, Atlas, dbmate, Goose, raw `.sql`) | Native SQL directly in schema/migration files | Native SQL directly | Native SQL directly | Run outside transaction block (e.g., `-- migrate:no-transaction`, `-- +goose NO TRANSACTION`, or standalone file) |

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

- **Instantiate one shared pool/client per process.** Flag creating a new `Pool`, `PrismaClient`, `DataSource`, or `Knex` instance inside request handlers or serverless invocations (exhausts DB connections under concurrency), and cache the dev singleton on `globalThis` in HMR frameworks like Next.js.
- **Keep transactions short and DB-only.** Move Stripe, email, LLM, and HTTP calls outside `BEGIN ... COMMIT` via a **Transactional Outbox** (store an idempotency key on the outbox row and design consumers for at-least-once delivery + stale-claim recovery).
- **Never fire concurrent queries on one transaction connection.** `Promise.all([tx.query(a), tx.query(b)])` on a single connection causes protocol errors or implicit serialization; `await` sequentially or combine when warranted.
- **Attach pool and client `'error'` listeners and release in `finally`.** Idle connections drop during failovers; unhandled `'error'` events crash Node processes (`pg`), and a missed `client.release()` permanently drains the pool.
- **Configure transaction-mode poolers (PgBouncer / Supavisor / Hyperdrive) explicitly.** Named prepared statements collide across pooled clients unless PgBouncer 1.21+ sets `max_prepared_statements` or the driver disables named prepares (`prepare: false` on `postgres.js`). Keep serverless per-instance `max` pool sizes small.
- **Configure explicit timeouts and SQLite pragmas cleanly.** Set `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` on Postgres (and `max_execution_time` on MySQL). On SQLite, remember `PRAGMA journal_mode = WAL` is a persistent concurrency mode (not a timeout), whereas `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout = 5000` (which bounds lock waiting, not query runtime) are **per-connection** and must run in the app's connection-open hook.
- **Stream large exports.** Use cursor/row streaming (`pg-cursor`, `pg-query-stream`, `mysql2` `.stream()`) for multi-megabyte exports and backfills rather than buffering all rows in JS heap memory.
