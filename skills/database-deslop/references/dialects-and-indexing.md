# Dialect Soundness, Indexing, SQL Correctness & Live Diagnostics

Reference guide for JS/TS driver-boundary type soundness, query planner & SQL correctness hygiene (Rules 11, 17–20), and optional strictly read-only live database diagnostics.

## Contents

1. [Driver-Boundary & Dialect Type-Corruption Traps](#1-driver-boundary--dialect-type-corruption-traps)
2. [Query Planner & Indexing Rules](#2-query-planner--indexing-rules)
3. [SQL Correctness Footguns](#3-sql-correctness-footguns)
4. [Optional Live Database Diagnostics (Read-Only)](#4-optional-live-database-diagnostics-read-only)

## 1. Driver-Boundary & Dialect Type-Corruption Traps

Audit schemas, driver parsers, and JSON serializers for silent precision loss and type mismatches:

| Trap | Where It Bites | Silent Failure Mode | Fix |
| --- | --- | --- | --- |
| **`BIGINT` / `COUNT(*)` precision & string shape** | `mysql2` and `better-sqlite3` (return JS `number` by default), `node:sqlite` (throws `RangeError` without `readBigInts: true`), `pg` (returns `int8`/`count(*)` as strings — hand-typed `count: number` yields `"421"` on `count + 1`; `setTypeParser(20, Number)` silently rounds), Drizzle `bigint({ mode: "number" })`, `JSON.stringify` on `BigInt` | Values past `Number.MAX_SAFE_INTEGER` (`2^53 - 1` = `9007199254740991`) silently round (`9007199254740993` → `9007199254740992`) or throw; raw string counts break arithmetic | Keep unbounded 64-bit integers as `bigint` or exact strings (`p.id::text` in JSON); enable `supportBigNumbers` + `bigNumberStrings` on `mysql2`, `.safeIntegers(true)` on `better-sqlite3`, and `readBigInts: true` on `node:sqlite`; cast bounded counts (`count(*)::int`) |
| **`pg` `DATE` local-midnight shift** | `pg` OID 1082 (`DATE`) default parser | Parses `'2026-03-01'` as local midnight `new Date(2026, 2, 1)`, shifting to `'2026-02-28T15:00:00.000Z'` in UTC+9 when serialized | Override OID 1082 parser to return raw `'YYYY-MM-DD'` strings or select `col::text` |
| **`NUMERIC` / `DECIMAL` decoded as float or raw JSON number** | `mysql2` with `decimalNumbers: true`, `Number(row.amount)`, Postgres `jsonb_build_object` → `JSON.parse` | Monetary amounts lose cent precision when parsed as IEEE-754 `number` | Use `NUMERIC`/`DECIMAL` or integer minor units (`bigint` cents); decode as exact string/`Decimal`; cast exact decimals to `::text` inside built JSON |
| **Microsecond `timestamptz` truncated by JS `Date` or `Date.parse()`** | Postgres `timestamptz` (6 fractional digits) → JS `Date` / `Date.parse()` (3 ms digits) | Truncates microseconds, breaking keyset pagination (`WHERE created_at > $cursor`); raw string comparison of 3-digit `toISOString()` against 6-digit DB strings misorders | Pass opaque ISO-8601 strings returned by the DB directly back as cursors, compare/sort in SQL, or use an RFC 3339 nanosecond-capable parser |
| **Zoneless `TIMESTAMP` storing UTC instants** | Prisma PG `DateTime` (`timestamp(3)`), Drizzle bare PG `timestamp()`, MySQL `TIMESTAMP` (2038 cap) | Non-UTC server `TimeZone` writes local time on `DEFAULT now()` while app writes UTC, mixing two time zones in one column (note: zoneless `timestamp` + IANA zone column *is* valid for future civil local times) | Use `TIMESTAMPTZ` `[PG]`, UTC `DATETIME(6)` with `DEFAULT (UTC_TIMESTAMP(6))` `[MySQL]`, or ISO-8601 UTC `TEXT` `[SQLite]` for instants |
| **`timestamptz` inside Postgres `jsonb_build_object()`** | Postgres JSON builders | Serializes with session offset (`-08:00`) while top-level columns often use `Z`; raw string comparisons misorder | Sort in SQL or parse instants consistently with an RFC 3339 parser |
| **Postgres array `NULL` elements** | Postgres `TEXT[] NOT NULL` mapped to TypeScript `string[]` | Postgres allows `ARRAY['a', NULL]` in a `NOT NULL` array column, breaking code that assumes non-null `string[]` elements | Add `CHECK (array_position(tags, NULL) IS NULL)` when TypeScript types forbid null elements |
| **SQLite non-`STRICT` tables & unitless epochs (`[design]`)** | Hand-written SQLite schemas; Drizzle/Prisma SQLite modes | Dynamic affinity lets `'abc'` enter an `INTEGER` column; unnamed Unix seconds passed to `new Date(sec)` silently become 1970 | In hand-written SQLite schemas, use `STRICT` (`INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, `ANY` only — note `STRICT` rejects `BOOLEAN`/`DATETIME`/`VARCHAR`/`NUMERIC` emitted by Prisma; use `INTEGER NOT NULL CHECK (active IN (0, 1))` for booleans) and explicit epoch units (`*_s`/`*_ms`) or ISO-8601 UTC text |
| **Case & collation uniqueness traps** | Postgres `UNIQUE (email)` (case-sensitive by default) vs. MySQL default `utf8mb4_0900_ai_ci` (case- and accent-insensitive) | Postgres permits `'Ada@x.com'` and `'ada@x.com'` as two distinct accounts; MySQL treats `'AbC123' = 'abc123'` and `'resume' = 'résumé'` as equal on tokens/slugs | On Postgres enforce `CREATE UNIQUE INDEX ... (lower(email))`; on MySQL declare `COLLATE utf8mb4_0900_as_cs` or `utf8mb4_bin` for case-sensitive tokens and slugs |
| **MySQL overrides & legacy tables** | Explicit `sql_mode=''`, legacy `utf8mb3` or MyISAM tables (MySQL 8 already defaults to `utf8mb4`, `InnoDB`, and strict mode) | 4-byte UTF-8 (emoji, CJK) fails or truncates; invalid dates/overflows coerce to `0` or `'0000-00-00'`; MyISAM ignores FKs and transactions | Audit driver connection options and `information_schema.TABLES`/`COLUMNS` for non-strict overrides, `utf8mb3`, or MyISAM |
| **Postgres legacy types & quoted identifiers (`[design]`)** | New Postgres schemas; Prisma/TypeORM quoted `"Users"` / `"userId"` | `SERIAL` leaks sequence permission quirks; `MONEY` is locale-dependent; `CHAR(n)` pads spaces; `TIMETZ` breaks across DST; quoted mixed-case identifiers force quoting forever | Prefer `BIGINT GENERATED BY DEFAULT AS IDENTITY` over `SERIAL`, `NUMERIC`/minor units over `MONEY`, `TEXT` (+ `CHECK (length(col) <= n)`) over `CHAR(n)` (keep `VARCHAR(n)` on MySQL), `TIME` + IANA zone name over `TIMETZ`, and lowercase `snake_case` identifiers |

## 2. Query Planner & Indexing Rules

### Keep predicates SARGable (index-usable)

Keep indexed columns bare on one side of comparisons — avoid wrapping them in functions or arithmetic:

```sql
-- Bad: function or arithmetic on indexed column disables B-tree lookup
select id from orders where extract(year from created_at) = 2026;
select id from products where price_cents * 1.1 > 10000;

-- Good: half-open range (matching the intended timezone — EXTRACT uses session TZ) and bare column
select id from orders
where created_at >= '2026-01-01T00:00:00Z'
  and created_at <  '2027-01-01T00:00:00Z';

select id from products
where price_cents > 10000 / 1.1;
```

For case-insensitive lookups, pair `CREATE INDEX users_email_lower_idx ON users (lower(email))` with `WHERE lower(email) = lower($1)` (or use a generated column). When an `OR` across two different indexed columns (`WHERE author_id = $1 OR reviewer_id = $1`) degrades to a sequential scan, test rewriting as `UNION ALL` (deduplicating if both conditions can match the same row).

### Escaped `LIKE` vs. `strpos` / `starts_with` / FTS

User input concatenated into `LIKE $1 || '%'` treats `%` and `_` inside the input as wildcards. **Do not** replace `LIKE` with Postgres `strpos()` on indexed columns — `strpos()` cannot use `pg_trgm` or B-tree indexes and forces a sequential scan. Keep `LIKE` and escape `\`, `%`, and `_` in app code or SQL:

```sql
-- Postgres: escaped prefix search stays B-tree usable (with C collation or text_pattern_ops)
-- and escaped substring search stays pg_trgm index usable
where code like replace(replace(replace($1, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
```

On `[PG15+]`, `starts_with(code, $1)` is a clean literal prefix alternative, requiring the same `C` collation or `text_pattern_ops` B-tree index as `LIKE` (on Postgres 14 it cannot use an index). Remember that full-text search (`tsvector` + GIN, MySQL `FULLTEXT`, SQLite FTS5) performs **token/stem** matching, not arbitrary substring matching — only switch from `LIKE '%...%'` when token semantics match the user requirement; otherwise use `pg_trgm` GIN/GiST.

### Keyset pagination over deep `OFFSET`

Deep `OFFSET` forces the engine to scan and discard all preceding rows and drifts when rows are inserted or deleted between pages (bounded small offsets on low-volume admin lists are not defects). Keyset seeking avoids discarding preceding pages, requires a matching index, a deterministic unique tiebreaker (`id`), preserved timestamp precision, and an explicit policy for nullable sort keys (a nullable `created_at` can be skipped by tuple comparisons unless `NOT NULL` or handled explicitly):

```sql
-- Postgres: tuple seek backed by index (created_at desc, id desc) on NOT NULL created_at
select id, title, created_at
from posts
where (created_at, id) < ($1::timestamptz, $2::bigint)
order by created_at desc, id desc
limit 20;
```

On **MySQL 8.4**, the row-value tuple form `(created_at, id) < (?, ?)` degrades to an ordered full index walk (`type: index`) with filtering rather than an index range seek; write the expanded `OR` predicate so InnoDB performs a true `type: range` scan:

```sql
-- MySQL 8+: index range scan backed by (created_at desc, id desc)
select id, title, created_at
from posts
where created_at < ?
   or (created_at = ? and id < ?)
order by created_at desc, id desc
limit 20;
```

Enforce an upper `LIMIT` on every list endpoint.

### Index discipline

- **Index foreign keys used in joins or parent deletes (`[PG / SQLite]`).** Postgres and SQLite do not auto-index FK columns (MySQL InnoDB creates one automatically if absent). Tiny tables need not be flagged.
- **Composite B-tree column order:** equality predicates first, range/sort column last; use `INCLUDE (...)` (`[PG11+]`) for covering index-only scans.
- **Specialized Postgres indexes:** use `GIN (payload jsonb_path_ops)` (2–3× smaller than default `jsonb_ops`) when queries only use `@>` containment; consider `BRIN` for huge append-only time-series tables; use partial indexes (`WHERE status = 'pending'`) for skewed subsets.
- **Verify before recommending index removal.** A narrower `UNIQUE` index is *not* redundant just because a wider non-unique index shares its leading column. Check uniqueness, partial predicates, column order, collation, operator class, constraint ownership, and **production** primary + replica usage before suggesting a drop.

## 3. SQL Correctness Footguns

- **`NOT IN` over a nullable subquery:** In SQL three-valued logic, `2 NOT IN (1, 2, NULL)` evaluates to **`FALSE`**, while a non-match `3 NOT IN (1, 2, NULL)` evaluates to **`UNKNOWN`** — so a `NOT IN` subquery containing even one `NULL` can never return any row. Rewrite to `NOT EXISTS (SELECT 1 FROM ... WHERE ...)` and **explicitly state the null policy** for the outer column (`NOT EXISTS` includes rows where the outer key is `NULL`, whereas `NOT IN` excluded them).
- **Null-safe inequality:** `WHERE status != 'archived'` silently drops rows where `status IS NULL`. Use `status IS DISTINCT FROM 'archived'` (`[PG]`), `NOT (status <=> 'archived')` (`[MySQL]`), or `status IS NOT 'archived'` (`[SQLite 3.37+]`).
- **Half-open timestamp ranges:** Never use `BETWEEN` on timestamps (inclusive endpoints double-count or miss boundary instants). Always write `ts >= $start AND ts < $end`.
- **Nullability and cardinality:** Treat columns from the nullable side of a `LEFT JOIN`, scalar subqueries, and ungrouped `SUM`/`MIN`/`MAX`/`AVG` on empty sets as nullable (unlike `COUNT`). Match application checks to actual return shapes (avoid `if (!rows)` on array results).

## 4. Optional Live Database Diagnostics (Read-Only)

Run live queries **only when explicitly invited** against a target database, and follow the safety rules strictly.

### Query plans (strictly read-only by default)

- **Default to plain `EXPLAIN <query>`** — it plans without executing.
- **Never run `EXPLAIN ANALYZE` on any write statement** (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, or a `SELECT` containing a data-modifying CTE): `EXPLAIN ANALYZE` **executes** the query and triggers cascades/side effects.
- Only run `EXPLAIN (ANALYZE, BUFFERS)` (or MySQL `[MySQL 8.0.18+]` `EXPLAIN ANALYZE`) on an inspected, side-effect-free `SELECT` inside a read-only transaction with a short timeout:

```sql
-- Postgres: inspected SELECT only
begin read only;
set local statement_timeout = '5s';
explain (analyze, buffers, format text)
select ...;
rollback;
```

Watch for `Seq Scan` on large tables, `Rows Removed by Filter` dwarfing returned rows, and `Sort Method: external merge Disk` (treat estimated-vs-actual row mismatches as a lead to investigate predicates/correlations, not automatic proof of stale `ANALYZE`).

### Production-only Postgres statistics (`pg_stat_statements` & unused indexes)

**Never run these against dev or staging and recommend dropping indexes** — low-traffic environments report virtually every index as unused. On production, verify `pg_stat_statements` is installed and visible, check `pg_stat_database.stats_reset` age, and inspect **both primary and read replicas** (plus infrequent batch/reporting jobs) before acting.

```sql
-- Check stats reset age first
select datname, stats_reset from pg_stat_database where datname = current_database();

-- Top call-count / total-time candidates (correlate with request traces: 1M single-row PK lookups across 1M requests is not N+1)
select
  calls,
  round(total_exec_time::numeric, 1) as total_ms,
  round(mean_exec_time::numeric, 2) as mean_ms,
  rows,
  left(query, 120) as query
from pg_stat_statements
order by total_exec_time desc
limit 20;
```

For unused-index candidates on production, exclude primary keys, unique indexes, and every constraint-backed index (including exclusion constraints):

```sql
select
  s.relname as table_name,
  s.indexrelname as index_name,
  pg_size_pretty(pg_relation_size(s.indexrelid)) as index_size,
  s.idx_scan
from pg_stat_user_indexes s
join pg_index i on i.indexrelid = s.indexrelid
where s.idx_scan = 0
  and not i.indisunique
  and not i.indisprimary
  and not exists (select 1 from pg_constraint c where c.conindid = i.indexrelid)
order by pg_relation_size(s.indexrelid) desc
limit 20;
```

### Postgres: find unindexed foreign-key candidates

This query checks only key columns (`indnkeyatts`, excluding `INCLUDE` columns), treats multi-column FK prefixes as a set (accepting `(b, a)` for FK `(a, b)`), and reports whether a partial index exists for manual predicate review rather than falsely flagging `WHERE fk_col IS NOT NULL` as missing:

```sql
select
  c.conrelid::regclass as table_name,
  c.conname as fk_name,
  array_agg(a.attname order by u.ord) as fk_columns,
  exists (
    select 1
    from pg_index i
    where i.indrelid = c.conrelid
      and i.indisvalid
      and i.indpred is not null
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:least(i.indnkeyatts, array_length(c.conkey, 1))] @> c.conkey
  ) as has_partial_index_to_review
from pg_constraint c
join lateral unnest(c.conkey) with ordinality as u(attnum, ord) on true
join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.attnum
where c.contype = 'f'
  and not exists (
    select 1
    from pg_index i
    where i.indrelid = c.conrelid
      and i.indisvalid
      and i.indpred is null
      and i.indnkeyatts >= array_length(c.conkey, 1)
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] @> c.conkey
  )
group by c.conrelid, c.conname, c.conkey
order by table_name, fk_name;
```

### MySQL & SQLite quick diagnostics

On MySQL, inspect actual table engines and column charsets (not only database defaults) alongside the active session mode:

```sql
explain <select_query>;
select @@session.sql_mode, @@session.character_set_client;
select table_name, engine, table_collation
from information_schema.tables
where table_schema = database()
  and (engine <> 'InnoDB' or table_collation not like 'utf8mb4%');
select table_name, column_name, character_set_name
from information_schema.columns
where table_schema = database()
  and character_set_name is not null
  and character_set_name <> 'utf8mb4';
```

On SQLite, run `EXPLAIN QUERY PLAN`, check persisted `journal_mode`, and scan for orphaned foreign keys (`PRAGMA foreign_keys` and `PRAGMA busy_timeout` are **per-connection** and read `0` on a fresh CLI connection — verify those in the application's connection code instead, noting `better-sqlite3` 13+ and `node:sqlite` already enable `foreign_keys = 1` by default):

```sql
explain query plan <select_query>;
pragma journal_mode;
pragma foreign_key_check;
```
