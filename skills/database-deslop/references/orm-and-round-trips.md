# Transactions, Concurrency, ORMs & Round-Trip Hygiene

Audit and refactoring guide for Pillars 1, 2, and 3: transaction boundaries, concurrency control, cross-ecosystem ORM investigation leads, primitive-by-ORM support, verified single-statement SQL patterns, and connection/pooler hygiene.

## Contents

1. [Transactions, Concurrency & Production Safety](#1-transactions-concurrency--production-safety)
2. [Cross-Ecosystem ORM Investigation Leads](#2-cross-ecosystem-orm-investigation-leads)
3. [Primitive-by-ORM Support Matrix](#3-primitive-by-orm-support-matrix)
4. [Single-Statement SQL Replacements](#4-single-statement-sql-replacements)
5. [Connection, Transaction & Pooler Hygiene](#5-connection-transaction--pooler-hygiene)

## 1. Transactions, Concurrency & Production Safety

### Missing or misused transactions (`tx-missing-boundary`)

Two of the most frequent real-world bugs in application code are multi-step mutations executed without a transaction and queries inside a transaction callback that accidentally reference the global `db`/`pool` instead of `tx`:

```ts
// Bad: second write runs on global `db` outside the transaction — commits even if tx rolls back
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // BUG: uses global db, not tx
});
```

Check every transaction callback (Prisma `$transaction`, Drizzle `db.transaction`, Knex `db.transaction`, GORM `db.Transaction`, SQLAlchemy `session.begin()`, Django `transaction.atomic()`) to ensure every query inside uses the transactional handle.

### Schema auto-sync in production (`tx-auto-sync-prod`)

Never enable runtime schema auto-synchronization in production — it can drop columns, rebuild tables under locks, or race across app replicas:

- TypeORM: `synchronize: true`
- GORM: `db.AutoMigrate(...)` on startup in production
- Hibernate / JPA: `hibernate.hbm2ddl.auto=update` or `create`
- Sequelize: `sequelize.sync({ alter: true })` / `{ force: true }`
- EF Core: `Database.EnsureCreated()` in production apps using migrations
- Prisma / Drizzle: `prisma db push` or `drizzle-kit push` against shared/production databases

### Unsafe raw-SQL entry points (`sec-raw-sql-injection`)

When dropping from an ORM to SQL, verify every interpolated value uses a bound parameter — never string concatenation or template interpolation in unsafe entry points:

- Prisma: `$queryRawUnsafe` / `$executeRawUnsafe` (use tagged `$queryRaw\`...\`` instead)
- Drizzle: `sql.raw(...)` with interpolated input (use `sql\`...\`` tagged template)
- ActiveRecord: `where("email = '#{email}'")`, `order(params[:sort])`
- Eloquent: `whereRaw`, `selectRaw`, `orderByRaw` without bindings array
- Django: `Manager.raw()` / `extra()` / `RawSQL` with f-strings or `%` formatting
- EF Core: `FromSqlRaw` / `ExecuteSqlRaw` with interpolated strings (use `FromSql` / `FromSqlInterpolated`)
- GORM: `db.Raw(fmt.Sprintf(...))`, `db.Where(fmt.Sprintf(...))`
- SQLAlchemy: `text(f"...")` without `:param` bindparams

### In-stack concurrency toolkit (`conc-lost-update`, `conc-lock-ordering-retries`)

Choose the lightest concurrency mechanism that enforces the invariant:

1. **Atomic SQL update (preferred for single-row counters/balances/state flips):** validate the precondition in `WHERE` (including `$amount > 0` so negative debits cannot credit!).
2. **Optimistic locking (version column):** for unit-of-work ORMs that read-modify-save, add `version INT NOT NULL DEFAULT 1` and require `WHERE id = $1 AND version = $2` with `SET version = version + 1` (0 rows updated → conflict error or whole-transaction retry).
3. **Pessimistic row locking (`SELECT ... FOR UPDATE`) with deterministic lock order:** when updating multiple rows (e.g., transfer from account A to B), always lock rows in consistent key order (`ORDER BY id FOR UPDATE`) so concurrent opposing transfers cannot deadlock.
4. **Isolation-level awareness & MySQL InnoDB gap locks:** Postgres defaults to `READ COMMITTED`; MySQL InnoDB defaults to `REPEATABLE READ`. Under InnoDB `REPEATABLE READ`, an unindexed `UPDATE`/`DELETE` scans and locks every examined row plus index gaps, and concurrent `SELECT ... FOR UPDATE` on missing rows or `INSERT ... ON DUPLICATE KEY UPDATE` place gap locks that frequently deadlock. Index write predicates and inspect lock waits under concurrency.
5. **Whole-transaction retries:** on serialization failure or deadlock (`40001`, `40P01` on Postgres; error `1213` on MySQL), retry the **entire transaction** with bounded exponential backoff + jitter — never retry a single failed statement mid-transaction, and never retry integrity violations (`23505`, `23503`, `23514`).
6. **SQLite write transactions (`BEGIN IMMEDIATE`):** under `WAL` mode, a deferred `BEGIN` that reads first and later upgrades to a write fails immediately with `SQLITE_BUSY` regardless of `busy_timeout`. Start write transactions with `BEGIN IMMEDIATE`.

## 2. Cross-Ecosystem ORM Investigation Leads

Treat this table as **investigation leads**, not automatic verdicts. Always check the project's ORM version, actual emitted SQL, migrations/catalog, and whether a backing `UNIQUE` constraint exists before reporting a finding.

| Library | Investigation Lead (What to Inspect) | What to Verify & Real Risk | In-Stack Fix / SQL Escape Hatch |
| --- | --- | --- | --- |
| **Prisma** (TS/JS) | `include` on hot/deep paths; `connectOrCreate`; nested writes; `upsert`; `$transaction(async tx => ...)` calling external I/O; `DateTime` without `@db.Timestamptz`; `String[]` | Default `include` uses bounded batched queries (not N+1), though deep trees add round trips (`relationJoins` is still Preview in 7.x and unsupported on SQLite); `connectOrCreate` is racy under concurrency; `upsert` is native `ON CONFLICT` only when one unique field is matched with the same value in `create`, one model, and no nested reads/writes; `DateTime` defaults to zoneless `timestamp(3)` on Postgres | Keep `$transaction` DB-only; use `@db.Timestamptz` for UTC instants; replace racy `connectOrCreate` or measured multi-step write hotspots with parameterized `$queryRaw` `INSERT ... ON CONFLICT ... RETURNING` |
| **Drizzle** (TS/JS) | `text({ enum: [...] })` or `jsonb().$type<...>()` without SQL `CHECK`; `bigint({ mode: "number" })`; `relations()` without `.references()`; bare `timestamp()` on Postgres; SQLite `$onUpdate` hooks | Verify migrations/catalog — without matching SQL constraints, invalid values pass non-Drizzle writers; `mode: "number"` truncates integers past `2^53` unless bounded; bare `timestamp()` omits time zone (fine only for civil local times); `$onUpdate` skips raw/bulk SQL | Add SQL `CHECK`, `.references()`, `bigint({ mode: "bigint" })` for unbounded 64-bit IDs, `{ withTimezone: true }` for instants, and DB triggers for write-wide `updated_at` |
| **TypeORM** (TS/JS) | `find({ relations: [...] })` with 2+ sibling 1:N relations; `lazy` promise relations in loops; `findOne()` + mutate + `.save()` without `@VersionColumn` | Flat `LEFT JOIN` across sibling collections multiplies rows $M \times N$; lazy promises trigger N+1s; `.save()` without optimistic locking risks lost updates | Check `relationLoadStrategy: 'query'` or split queries for sibling collections; add `@VersionColumn` or use targeted `QueryBuilder.update()` with precondition predicates |
| **Sequelize** (TS/JS) | `include` with 2+ `hasMany` associations without `separate: true`; `sequelize.sync({ alter: true })`; hooks skipped by bulk ops | Flat `LEFT JOIN` across multiple `hasMany` relations causes Cartesian row explosion; runtime `sync` is unsafe in prod | Pass `separate: true` on `hasMany` includes; use migrations instead of `sync()`; check `attributes` projections on wide tables |
| **MikroORM** (TS/JS) | `populate` with `LoadStrategy.JOINED` on multiple 1:N collections; Unit of Work holding huge entity sets in batch loops | Joined loading on sibling collections multiplies rows; large identity maps bloat memory | Use `LoadStrategy.BALANCED` (to-one joins, to-many select-in) or `SELECT_IN`; call `em.clear()` between batch chunks |
| **SQLAlchemy** (Python) | Default `lazy='select'` relationships traversed in loops or serializers; `session.flush()` / `commit()` inside write loops; `expire_on_commit=True` post-commit attribute reads | Silent N+1 round trips; per-iteration flush defeats SQLAlchemy 2.0's automatic insert batching (note MySQL doesn't batch `RETURNING`) | Configure `lazy='raise'` on relationships to catch unintended lazy loads; use `selectinload()`/`joinedload()`; flush per batch, or use dialect-specific `postgresql.insert(...).on_conflict_do_update()` / `sqlite.insert(...)` / `mysql.insert(...).on_duplicate_key_update()` |
| **Django ORM** (Python) | FK/M2M accessed in templates or DRF serializers; `get_or_create`/`update_or_create` without a backing `UniqueConstraint`; `len(qs)` when rows aren't iterated; `auto_now` alongside `.update()`; `atomic()` wrapping HTTP | N+1 query cascades; `get_or_create` is race-safe *only* when backed by a DB unique constraint (flag the missing constraint, not the helper!); `auto_now` is skipped by `.update()` | Use `select_related()`/`prefetch_related()` + `.only()`/`.values()`; add the DB `UniqueConstraint`; use `.exists()`/`.count()` when rows aren't needed; note `bulk_create(update_conflicts=True)` overwrites existing rows and skips `save()`/signals |
| **ActiveRecord** (Ruby/Rails) | Association reads in views/serializers without `includes`/`preload`; `find_or_create_by` without a DB unique index; `.present?`/`.blank?`/`.length` on unloaded relations (`.any?` runs `SELECT 1 LIMIT 1`); `records.each(&:save)` loops | N+1 queries; Rails 7.1+ `find_or_create_by` retries on `RecordNotUnique` *only* if a DB unique index exists; `.present?`/`.length` hydrate every row; loop saves issue N round trips | Enable `strict_loading_by_default = true` in dev/test; add DB unique indexes; use `.exists?`/`.any?`; use `insert_all`/`upsert_all`/`update_all` when skipping callbacks/validations/timestamps is intentional |
| **Hibernate / JPA** (Java/Kotlin) | `spring.jpa.open-in-view=true` triggering view-layer lazy queries; default `FetchType.EAGER` on `@ManyToOne`/`@OneToOne`; `JOIN FETCH` on 2+ collections; `GenerationType.IDENTITY` with bulk insert loops | Hidden view-layer N+1s (and check actual connection release mode); surprise fetch cascades; Cartesian multiplication (`MultipleBagFetchException`); Hibernate disables JDBC insert batching for `IDENTITY` | Disable OSIV (`open-in-view=false`); default associations to `LAZY`; use DTO projections + `@EntityGraph` or `@BatchSize`; use `SEQUENCE` (pooled) when JDBC insert batching is required |
| **EF Core** (C#/.NET) | Lazy-loading proxies; multiple sibling collection `.Include()`s without `.AsSplitQuery()`; missing `.AsNoTracking()` on read-only queries; `.ToList()` before `.Where()`; `SaveChangesAsync()` inside loops | Silent N+1s; sibling-collection Cartesian explosion; change-tracker overhead; app-side filtering; N round trips | Project to DTOs with `.Select()`; add `.AsNoTracking()` on reads; use `.AsSplitQuery()` on sibling collections (noting separate-snapshot trade-off); use `.ExecuteUpdateAsync()`/`.ExecuteDeleteAsync()` noting they bypass change tracking and concurrency tokens |
| **GORM** (Go) | Loop calling `db.Model(&u).Association("Orders").Find(...)`; `FirstOrCreate` under concurrency; `db.Save(&row)` overwriting untouched columns; `AutoMigrate` in prod | N+1 queries; `FirstOrCreate` races without `OnConflict`; `Save()` writes all fields, clobbering concurrent updates to sibling columns | Use `Preload("Orders")` for 1:N (use `Joins` for 1:1); use `Clauses(clause.OnConflict{...})` for atomic upserts; use explicit `Select(...)` + targeted `Updates(...)` or optimistic locking |
| **Eloquent** (PHP/Laravel) | Accessing `$model->relation` in loops/Resources without `with()`; `firstOrCreate` without a DB unique index; `Model::all()->filter(...)`; `morphTo` without FK guarantees; `'strict' => false` in MySQL config | N+1 queries; Laravel 10.29+ `firstOrCreate` recovers from duplicate-key races *only* with a DB unique index (`updateOrCreate` still separates the update); full-table hydration for app-side filtering | Call `Model::preventLazyLoading(!app()->isProduction())`; eager-load with `with('posts:id,user_id,title')`; ensure unique indexes exist; verify `'strict' => true` on MySQL |

## 3. Primitive-by-ORM Support Matrix

Use this matrix to recommend the **exact in-stack path** when adding database primitives:

| ORM / Migration Tool | `CHECK` / Partial Unique Index | Generated Column (Read-Only Mapping) | Views / Triggers / RLS | Non-Transactional DDL (`CONCURRENTLY`) |
| --- | --- | --- | --- | --- |
| **Prisma** | Custom SQL via `prisma migrate dev --create-only` (`partialIndexes` preview exists for partial indexes) | Custom SQL migration; omit from writes (`@default(dbgenerated(...))` can break `db pull`) | Custom SQL migration (`views` preview is read-only) | Put a single `CREATE INDEX CONCURRENTLY` statement alone in its own migration file |
| **Drizzle Kit** | Native `check()` and `.where(...)` on Postgres/SQLite; custom SQL via `drizzle-kit generate --custom` | Native `.generatedAlwaysAs(...)` on Postgres/MySQL/SQLite | Custom SQL via `--custom` | Drizzle's migrator wraps migrations in a transaction; run `CONCURRENTLY` via a separate operational step/script |
| **Rails (ActiveRecord)** | Native `add_check_constraint`, `add_index ..., where:` | Native `t.virtual ..., stored: true` | Switch `config.active_record.schema_format = :sql` (`db/structure.sql`), otherwise triggers, views, and RLS vanish from test DBs | Add `disable_ddl_transaction!` at the top of the migration class |
| **Django** | Native `CheckConstraint`, `UniqueConstraint(condition=...)` | Native `GeneratedField` (Django 5.0+) | `migrations.RunSQL(...)` | Set `atomic = False` on the `Migration` class |
| **SQLAlchemy / Alembic** | Native `CheckConstraint`, `Index(..., postgresql_where=...)` | Native `Computed(...)` | `op.execute(...)` | Use `with op.get_context().autocommit_block():` |
| **EF Core** | Native `HasCheckConstraint`, `HasFilter(...)` | Native `HasComputedColumnSql(..., stored: true)` | `migrationBuilder.Sql(...)` | Pass `suppressTransaction: true` to `migrationBuilder.Sql(...)` |
| **GORM / Goose / Atlas / Flyway** | Raw SQL migrations (never `AutoMigrate` in prod) | Tag struct field `gorm:"->"` (read-only) so `Create`/`Save` omit it | Raw SQL migrations | Goose: `-- +goose NO TRANSACTION`; Flyway: `executeInTransaction=false` |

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

- **Instantiate one shared pool/client per process.** Flag creating a new `Pool`, `PrismaClient`, `Engine`, or `gorm.DB` inside request handlers or serverless invocations (exhausts DB connections under concurrency).
- **Keep transactions short and DB-only.** Move Stripe, email, LLM, and HTTP calls outside `BEGIN ... COMMIT` via a **Transactional Outbox** (store an idempotency key on the outbox row and design consumers for at-least-once delivery + stale-claim recovery).
- **Never fire concurrent queries on one transaction connection.** `Promise.all([tx.query(a), tx.query(b)])` on a single connection causes protocol errors or implicit serialization; `await` sequentially or combine when warranted.
- **Attach pool and client `'error'` listeners.** Idle connections drop during failovers; unhandled `'error'` events crash Node processes (`pg`).
- **Configure transaction-mode poolers (PgBouncer / Supavisor) explicitly.** Named prepared statements collide across pooled clients unless PgBouncer 1.21+ sets `max_prepared_statements` or the driver disables named prepares (`prepare: false` on postgres.js).
- **Configure explicit timeouts and SQLite pragmas cleanly.** Set `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` on Postgres (and `max_execution_time` on MySQL). On SQLite, remember `PRAGMA journal_mode = WAL` is a persistent concurrency mode (not a timeout), whereas `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout = 5000` (which bounds lock waiting, not query runtime) are **per-connection** and must run in the app's connection-open hook.
- **Stream large exports.** Use cursor/row streaming for multi-megabyte exports and backfills rather than buffering all rows in app memory.
