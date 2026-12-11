# Driver Boundaries, SQL Correctness, Indexing & Diagnostics

JS/TS driver-boundary decoding (Rule 7), SQL correctness and planner hygiene (Rules 32–35), and optional strictly read-only live diagnostics. Examples are Postgres; MySQL and SQLite specifics are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

## Contents

1. [Lossless decoding at the driver boundary (#7)](#1-lossless-decoding-at-the-driver-boundary-7)
2. [SQL null and range traps (#32)](#2-sql-null-and-range-traps-32)
3. [SARGable predicates and `LIKE` (#33)](#3-sargable-predicates-and-like-33)
4. [Bounded lists and keyset pagination (#34)](#4-bounded-lists-and-keyset-pagination-34)
5. [Index discipline (#35)](#5-index-discipline-35)
6. [Optional live diagnostics (read-only)](#6-optional-live-diagnostics-read-only)

## 1. Lossless decoding at the driver boundary (#7)

Judge the layer that actually decodes. A raw driver applies its defaults, but an ORM adapter or typed SQL layer that passes per-query type parsers replaces them: Prisma through `@prisma/adapter-pg` installs its own parsers, and Reylo passes `types` with each query. A global `setTypeParser` reaches only raw `pool.query` calls in those stacks.

| Trap | Where it bites | Silent failure | Fix |
| --- | --- | --- | --- |
| **64-bit integers as JS `number`** | `mysql2` and `better-sqlite3` defaults, `pg` `setTypeParser(20, Number)`, Drizzle `bigint({ mode: "number" })`; `node:sqlite` throws `RangeError` without `readBigInts: true` | Values past `2^53 - 1` round (`9007199254740993` → `9007199254740992`) | Keep unbounded 64-bit values as `bigint` or strings (`id::text` in JSON); `supportBigNumbers` + `bigNumberStrings` on `mysql2`, `.safeIntegers(true)` on `better-sqlite3` |
| **`int8`, `numeric`, and `count(*)` as strings** | `pg` and `postgres.js` defaults | A hand-typed `count: number` gives `"42" + 1 === "421"` | Cast bounded counts in SQL (`count(*)::int`) or parse explicitly |
| **`DATE` as local midnight** | `pg` OID 1082 default parser | `'2026-03-01'` becomes `2026-02-28T15:00:00.000Z` in UTC+9 | Return `'YYYY-MM-DD'` strings (`setTypeParser(1082, v => v)` or `col::text`) |
| **`NUMERIC` as float** | `mysql2` `decimalNumbers: true`, `Number(row.amount)`, `jsonb_build_object` → `JSON.parse` | Money loses cents | Integer minor units or exact strings; cast decimals `::text` inside built JSON |
| **Microseconds truncated by JS `Date`** | Postgres `timestamptz` (6 digits) → `Date` (3 digits) | Keyset cursors skip rows sharing a millisecond | Pass the database's own ISO string back as the cursor, or compare in SQL |
| **Zoneless `timestamp` read two ways** | `postgres.js` parses OID 1114 in the process's local zone, Drizzle parses it as UTC; SQL-side `now()` under a non-UTC session `TimeZone` | One column holds two zones, or the same row reads differently per client | `timestamptz` for instants, or pin `TimeZone = 'UTC'` on every connection and parse consistently |
| **`timestamptz` inside `jsonb_build_object()`** | Postgres JSON builders | Serialized with the session offset (`-08:00`) while columns use `Z` | Sort in SQL, or parse with an RFC 3339 parser |
| **Array `NULL` elements** | Postgres `TEXT[] NOT NULL` typed as `string[]` | `ARRAY['a', NULL]` passes `NOT NULL` | `CHECK (array_position(tags, NULL) IS NULL)` |

- **Find:** `setTypeParser`, `mode: "number"`, `sql<number>` over `count(`, `Number(row.` on id or money columns, `new Date(` on cursor values, and `res.rows as {`.
- **Clear:** A value already wrapped in `Number(...)` or cast `::int` at the read; a `number` column whose domain can never pass `2^53` (byte sizes, version counters, row counts); and any trap the decoding layer overrides.

## 2. SQL null and range traps (#32)

- **`NOT IN` over a nullable subquery:** `3 NOT IN (1, 2, NULL)` evaluates to `UNKNOWN`, so a `NOT IN` subquery containing one `NULL` returns no rows. Rewrite as `NOT EXISTS` and state the null policy for the outer column (`NOT EXISTS` includes outer `NULL`s; `NOT IN` excluded them).
- **Null-safe inequality:** `WHERE status != 'archived'` drops rows where `status IS NULL`. Use `status IS DISTINCT FROM 'archived'` `[PG]` (MySQL and SQLite forms in their packs).
- **Half-open timestamp ranges:** never `BETWEEN` on timestamps; write `ts >= $start AND ts < $end`.
- **Nullability and cardinality:** columns from the nullable side of a `LEFT JOIN`, scalar subqueries, and `SUM`/`MIN`/`MAX`/`AVG` over empty sets are nullable (unlike `COUNT`). An array result is never falsy, so `if (!rows)` never fires.

- **Find:** `not in (select`, `!=` / `<>` on nullable columns, `between` on timestamps, `if (!rows)`.

## 3. SARGable predicates and `LIKE` (#33)

Keep indexed columns bare on one side of comparisons:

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

For case-insensitive lookups, pair `CREATE INDEX users_email_lower_idx ON users (lower(email))` with `WHERE lower(email) = lower($1)`. When an `OR` across two indexed columns (`WHERE author_id = $1 OR reviewer_id = $1`) degrades to a sequential scan, test a `UNION ALL` rewrite (deduplicating if both can match one row).

User input concatenated into `LIKE $1 || '%'` treats `%` and `_` inside it as wildcards. Escape `\`, `%`, and `_`:

```sql
-- Postgres: escaped prefix search stays B-tree usable (with C collation or text_pattern_ops)
-- and escaped substring search stays pg_trgm index usable
where code like replace(replace(replace($1, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
```

A literal substring test (`strpos(col, $1) > 0`, `position`) is correct where wildcards would be misread (ids containing `_`). It cannot use a `pg_trgm` or B-tree index, so it is only a concern on large unindexed scans. On `[PG15+]`, `starts_with(code, $1)` is a literal prefix test needing the same `C` collation or `text_pattern_ops` index as `LIKE`. Full-text search matches tokens and stems, not substrings; switch to it only when token semantics fit, otherwise use `pg_trgm`.

- **Find:** Functions or arithmetic wrapping a column in `WHERE`; `like` / `ilike` with concatenated input; `contains:` / `startsWith:` filters fed by user input.

## 4. Bounded lists and keyset pagination (#34)

Put an upper `LIMIT` on every list endpoint, including a `?since=` that a caller can set to the epoch. Deep `OFFSET` scans and discards every preceding row and drifts as rows change; bounded small offsets on low-volume admin lists are fine. Keyset seeking needs a matching index, a unique tiebreaker (`id`), preserved timestamp precision, and an explicit policy for nullable sort keys:

```sql
-- Postgres: tuple seek backed by index (created_at desc, id desc) on NOT NULL created_at
select id, title, created_at
from posts
where (created_at, id) < ($1::timestamptz, $2::bigint)
order by created_at desc, id desc
limit 20;
```

MySQL needs the expanded `OR` form for a range scan ([dialect/mysql.md](dialect/mysql.md)).

**Tailing a sequence is not paging.** `WHERE seq > $cursor` over live inserts skips rows whose transactions commit after a higher `seq` was already read: sequence order is not commit order. Serialize writers per stream with `pg_advisory_xact_lock`, or read only below the oldest in-flight writer's position.

- **Find:** `findMany` / `select` without `take` / `limit` on user-growing tables; `skip:` / `offset` fed by a page number; `where seq >` or `id >` cursors over tables still being inserted into.
- **Clear:** Lists bounded by the data model (a user's handful of API keys, users per tenant, an enum-sized lookup table); state the bound.

## 5. Index discipline (#35)

- **Index foreign keys used in joins or parent deletes `[PG / SQLite]`.** Postgres and SQLite do not auto-index FK columns (MySQL InnoDB does). Tiny tables need not be flagged.
- **Composite B-tree order:** equality predicates first, range or sort column last; `INCLUDE (...)` `[PG11+]` for index-only scans.
- **Specialized Postgres indexes:** `GIN (payload jsonb_path_ops)` when queries only use `@>`; `BRIN` for huge append-only time series; partial indexes for skewed subsets.
- **Verify before recommending removal.** A narrower `UNIQUE` index is not redundant because a wider non-unique index shares its leading column. Check uniqueness, predicates, column order, collation, operator class, constraint ownership, and **production** primary and replica usage first.

- **Find:** An index the diff adds that no query filters, joins, or sorts by, including library-declared `index: true` copied into the schema (an index on an encrypted secret is pure write cost).
- **Clear:** ORMs and SQL migrations sometimes add FK indexes outside the schema DSL (Prisma `// @@partial_index` comments, raw `CREATE INDEX` migrations). Check the migrations before claiming an FK is unindexed.

## 6. Optional live diagnostics (read-only)

Run live queries **only when explicitly invited** against a target database. MySQL and SQLite diagnostics are in their packs.

### Query plans (strictly read-only by default)

- **Default to plain `EXPLAIN <query>`**, which plans without executing.
- **Never run `EXPLAIN ANALYZE` on any write statement** (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, or a `SELECT` with a data-modifying CTE): it **executes** the statement and its cascades.
- Run `EXPLAIN (ANALYZE, BUFFERS)` only on an inspected, side-effect-free `SELECT` inside a read-only transaction with a short timeout:

```sql
-- Postgres: inspected SELECT only
begin read only;
set local statement_timeout = '5s';
explain (analyze, buffers, format text)
select ...;
rollback;
```

Watch for `Seq Scan` on large tables, `Rows Removed by Filter` dwarfing returned rows, and `Sort Method: external merge Disk`. Treat estimate-vs-actual mismatches as a lead, not proof of stale statistics.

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

