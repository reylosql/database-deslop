# Driver Boundaries, SQL Correctness, Indexing & Diagnostics

Queries can lose data when the driver decodes the result (Rule 7), or return the wrong rows and miss indexes in SQL (Rules 32–35). The examples below use Postgres; MySQL and SQLite specifics are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md), and read-only diagnostics for a live database are at the end.

## Contents

1. [Decoding at the driver boundary (#7)](#1-decoding-at-the-driver-boundary-7)
2. [Null and range traps (#32)](#2-null-and-range-traps-32)
3. [Index-usable predicates and `LIKE` (#33)](#3-index-usable-predicates-and-like-33)
4. [Bounded lists and keyset pagination (#34)](#4-bounded-lists-and-keyset-pagination-34)
5. [Indexes (#35)](#5-indexes-35)
6. [Live diagnostics](#6-live-diagnostics)

## 1. Decoding at the driver boundary (#7)

These decoding traps lose or misread data without raising an error:

| Trap | Where it happens | What goes wrong | Fix |
| --- | --- | --- | --- |
| 64-bit integers as `number` | `mysql2` and `better-sqlite3` by default, `pg` after `setTypeParser(20, Number)`, Drizzle's `bigint({ mode: "number" })`; `node:sqlite` throws `RangeError` instead unless `readBigInts: true` | Values past `2^53 - 1` round: `9007199254740993` becomes `9007199254740992` | Keep unbounded 64-bit values as `bigint` or strings (`id::text` in JSON); set `supportBigNumbers` and `bigNumberStrings` on `mysql2`, and `.safeIntegers(true)` on `better-sqlite3` |
| `int8`, `numeric`, and `count(*)` as strings | `pg` and `postgres.js` by default | A count typed `number` by hand gives `"42" + 1 === "421"` | Cast bounded counts in SQL (`count(*)::int`), or parse them |
| `DATE` as local midnight | `pg`'s default parser for OID 1082 | `'2026-03-01'` becomes `2026-02-28T15:00:00.000Z` in UTC+9 | Return `'YYYY-MM-DD'` strings with `setTypeParser(1082, v => v)` or `col::text` |
| `NUMERIC` as a float | `mysql2` with `decimalNumbers: true`, `Number(row.amount)`, or `jsonb_build_object` read back through `JSON.parse` | Money loses cents | Store integer minor units or exact strings; cast decimals to `::text` inside JSON built by the query |
| Microseconds truncated by `Date` | Postgres `timestamptz` (six digits) read into a JavaScript `Date` (three) | A keyset cursor skips rows that share a millisecond | Pass the database's timestamp string back as the cursor, or compare in SQL |
| Zoneless `timestamp` read two ways | `postgres.js` parses OID 1114 in the process time zone, while Drizzle parses it as UTC; SQL's `now()` under a non-UTC session `TimeZone` | One column holds two zones, or the same row reads differently in two clients | Use `timestamptz` for instants, or set `TimeZone = 'UTC'` on every connection with a single parser |
| `timestamptz` inside `jsonb_build_object()` | Postgres JSON builders | Written with the session offset (`-08:00`) while plain columns use `Z` | Sort in SQL, or parse with an RFC 3339 parser |

Before reporting one of these traps, check which layer actually decodes the column. An ORM that passes per-query parsers overrides the driver only for the types it maps, and each ORM pack lists them.

- **Find:** `setTypeParser`, `mode: "number"`, `sql<number>` over a `count(`, `Number(row.` on an id or money column, `new Date(` on a cursor value, and `res.rows as {`.
- **Clear:** Values wrapped in `Number(...)` or cast with `::int` where they are read; `number` columns whose values cannot exceed `2^53` (such as byte sizes, version counters, and row counts); and traps overridden by the decoding layer.

## 2. Null and range traps (#32)

Avoid `NOT IN` over a subquery that can return `NULL`. Because `3 NOT IN (1, 2, NULL)` evaluates to `UNKNOWN` rather than true, a single `NULL` from the subquery makes the outer query return no rows at all ([PostgreSQL wiki, "Don't Do This"](https://wiki.postgresql.org/wiki/Don%27t_Do_This)). Use `NOT EXISTS` instead, and decide what a `NULL` in the outer column should do, since `NOT EXISTS` keeps those rows whereas `NOT IN` drops them.

A plain inequality such as `WHERE status != 'archived'` drops rows where `status` is `NULL`. On Postgres, write `status IS DISTINCT FROM 'archived'` instead; the dialect packs give the MySQL and SQLite forms.

Don't use `BETWEEN` on timestamps. Its upper bound is inclusive, so consecutive ranges count a row on the boundary twice, while a range written to end at `23:59:59` misses the last second. Write `ts >= $start AND ts < $end` instead.

Columns from the nullable side of a `LEFT JOIN` can be `NULL`, and so can scalar subqueries when they find no row. Unlike `COUNT`, the aggregates `SUM`, `MIN`, `MAX`, and `AVG` also return `NULL` over an empty set.

In JavaScript, an array of rows is never falsy, even when empty, so `if (!rows)` never fires.

- **Find:** `not in (select`, `!=` or `<>` on nullable columns, `between` on timestamps, and `if (!rows)`.
- **Clear:** `NOT IN` over a literal list or a column declared `NOT NULL`, and `BETWEEN` on integers or whole dates.

## 3. Index-usable predicates and `LIKE` (#33)

A B-tree index can only be used when the indexed column stands bare on one side of the comparison. Wrapping the column in a function or arithmetic rules out an index lookup, though rewriting the predicate as a range or moving the arithmetic onto the bound restores it ([Markus Winand, Use The Index, Luke](https://use-the-index-luke.com/)):

```sql
-- Bad: a function or arithmetic on the indexed column rules out a B-tree lookup
select id from orders where extract(year from created_at) = 2026;
select id from products where price_cents * 1.1 > 10000;

-- Good: a half-open range on the bare column; EXTRACT uses the session time zone,
-- so write the bounds in the zone you mean
select id from orders
where created_at >= '2026-01-01T00:00:00Z'
  and created_at <  '2027-01-01T00:00:00Z';

-- Keep the bound in the column's type: Postgres compares a bigint with the
-- numeric 10000 / 1.1 by casting the column, which loses the index again
select id from products
where price_cents > floor(10000 / 1.1)::bigint;
```

When a lookup has to wrap the column, create an expression index that matches the query. For example, a case-insensitive lookup pairs `CREATE INDEX users_email_lower_idx ON users (lower(email))` with `WHERE lower(email) = lower($1)`.

Predicates with `OR` across two indexed columns can fall back to a sequential scan. If a filter like `WHERE author_id = $1 OR reviewer_id = $1` scans the table, try rewriting it as a `UNION ALL`, removing duplicates if one row can match both branches.

User input concatenated into `LIKE $1 || '%'` treats any `%` or `_` in the input as a wildcard. Escape `\`, `%`, and `_` before appending the pattern:

```sql
-- Postgres: the escaped prefix search can still use a B-tree index (with C collation
-- or text_pattern_ops), and an escaped substring search can still use pg_trgm
where code like replace(replace(replace($1, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
```

A literal substring test such as `strpos(col, $1) > 0` or `position` is the right choice where wildcards would be misread, as in ids that contain `_`. Because it cannot use a B-tree or `pg_trgm` index, it scans the table, though that matters only once the table gets large. On Postgres 15 and later, `starts_with(code, $1)` is a literal prefix test that needs the same `C` collation or `text_pattern_ops` index as `LIKE`.

Full-text search matches words and their stems, not arbitrary substrings. Use it only when word matching is what the feature needs, and use `pg_trgm` for substring search.

- **Find:** Functions or arithmetic around a column in a `WHERE`; `like` or `ilike` with user input concatenated in; `contains:` and `startsWith:` filters fed by user input.
- **Clear:** A wrapped column backed by an expression index, and a literal substring test (`strpos`, `position`) on a table that stays small.

## 4. Bounded lists and keyset pagination (#34)

Put an upper `LIMIT` on every list endpoint, including one with a `?since=` filter that a caller can set to 1970. Deep `OFFSET` queries read and throw away every row before the page and shift as rows are inserted and deleted ([Markus Winand, "No Offset"](https://use-the-index-luke.com/no-offset)), though a small, bounded offset on a quiet admin list is fine.

For deeper paging, a keyset seek needs an index matching the sort order, a unique tiebreaker such as `id`, timestamps at full precision, and a stated policy for sort keys that can be `NULL`:

```sql
-- Postgres: a tuple seek on an index (created_at desc, id desc), with created_at NOT NULL
select id, title, created_at
from posts
where (created_at, id) < ($1::timestamptz, $2::bigint)
order by created_at desc, id desc
limit 20;
```

MySQL needs the expanded `OR` form to get a range scan ([dialect/mysql.md](dialect/mysql.md)).

Following a table as rows are added is a different problem from paging through it. A cursor like `WHERE seq > $cursor` on a table still being inserted into skips rows, because a sequence hands out numbers in insert order while transactions commit in any order:

1. Transaction A inserts a row and takes `seq = 41`.
2. Transaction B inserts a row, takes `seq = 42`, and commits.
3. A reader returns everything up to 42 and saves 42 as its cursor.
4. A commits. Its row has `seq = 41`, below the cursor, so no later read returns it.

To avoid gaps, serialize the writers of each stream with `pg_advisory_xact_lock`, or read only below the position of the oldest writer still in flight.

- **Find:** `findMany` or `select` with no `take` or `limit` on a table that grows with use; `skip:` or `offset` computed from a page number; `where seq >` or `id >` cursors over tables still being inserted into.
- **Clear:** Lists bounded by the data model, such as a user's handful of API keys, the users of one tenant, or a lookup table the size of an enum; state what the bound is.

## 5. Indexes (#35)

Postgres and SQLite don't index foreign-key columns automatically, though MySQL's InnoDB does. Unless the table is tiny, index any foreign key used in joins or checked when a parent row is deleted.

In a composite B-tree index, put equality columns first and the range or sort column last. The index can seek on leading columns compared with `=`, but a range ends the seek, leaving any column after it to be filtered. On Postgres 11 and later, `INCLUDE (...)` adds extra columns for index-only scans without making them part of the key.

Beyond plain B-trees, use `GIN (payload jsonb_path_ops)` when queries only test containment with `@>`, `BRIN` for very large append-only time series, and partial indexes for small, skewed subsets such as `WHERE status = 'pending'`.

Before recommending that an index be dropped, check more than its columns. A narrower `UNIQUE` index is not redundant just because a wider one shares its leading column. Compare uniqueness, predicates, column order, collation, and operator classes, check whether a constraint owns it, and review production usage on the primary and every replica.

- **Find:** Foreign-key columns that no index leads with; an index added by the diff that no query filters, joins, or sorts by (including an `index: true` declared by a library and copied into the schema); an index on an encrypted secret, which no query can use.
- **Clear:** Foreign-key indexes added outside the schema language in raw `CREATE INDEX` migrations. Check the migrations before reporting a foreign key as unindexed.

## 6. Live diagnostics

These queries are read-only. For MySQL and SQLite diagnostics, see their dialect packs.

### Query plans

Default to plain `EXPLAIN <query>`, which plans the query without running it. Never run `EXPLAIN ANALYZE` on a write (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, or a `SELECT` with a data-modifying CTE), because it executes the statement, cascades and all. Run `EXPLAIN (ANALYZE, BUFFERS)` only on a `SELECT` you have read and confirmed has no side effects, inside a read-only transaction with a short timeout:

```sql
-- Postgres: an inspected SELECT only
begin read only;
set local statement_timeout = '5s';
explain (analyze, buffers, format text)
select ...;
rollback;
```

Look for `Seq Scan` on large tables, a `Rows Removed by Filter` count far larger than the rows returned, and `Sort Method: external merge Disk`. A large gap between estimated and actual rows is a lead to investigate, not proof that the statistics are stale.

### Production statistics

Dev and staging statistics are no evidence for dropping an index, because low traffic leaves nearly every index looking unused. On production, check both the primary and every replica, and allow for batch and reporting jobs that run rarely. Once you confirm `pg_stat_statements` is installed, check when statistics were last reset and pull the queries with the highest total execution time:

```sql
-- When the statistics were last reset: pg_stat_statements keeps its own clock
select datname, stats_reset from pg_stat_database where datname = current_database();
select stats_reset from pg_stat_statements_info;

-- Highest total time first; check request traces before calling one an N+1,
-- since 1M single-row lookups over 1M requests is one lookup per request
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

To list unused-index candidates on production, exclude primary keys, unique indexes, and every constraint-backed index (including exclusion constraints):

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

On Postgres 16 and later, `pg_stat_user_indexes.last_idx_scan` also shows when each index was last used.

### Postgres: find unindexed foreign-key candidates

The query below lists each foreign key that no valid, non-partial index leads with. Columns in `INCLUDE` do not count, though column order among the leading keys does not matter, so an index on `(b, a)` covers a foreign key on `(a, b)`. A key covered only by a partial index is still listed with `has_partial_index_to_review` set, because `WHERE fk_col IS NOT NULL` usually covers it while other predicates may not:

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
