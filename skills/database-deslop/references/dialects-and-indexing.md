# Driver Boundaries, SQL Correctness, Indexing & Diagnostics

This guide covers the two edges of a query: how the driver turns column values into JavaScript (Rule 7), and whether a predicate returns the right rows and can use an index to do it (Rules 32–35). It ends with read-only diagnostics to run against a live database when you're invited to. The examples are Postgres; MySQL and SQLite specifics are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

## Contents

1. [Decoding at the driver boundary (#7)](#1-decoding-at-the-driver-boundary-7)
2. [Null and range traps (#32)](#2-null-and-range-traps-32)
3. [Index-usable predicates and `LIKE` (#33)](#3-index-usable-predicates-and-like-33)
4. [Bounded lists and keyset pagination (#34)](#4-bounded-lists-and-keyset-pagination-34)
5. [Indexes (#35)](#5-indexes-35)
6. [Live diagnostics](#6-live-diagnostics)

## 1. Decoding at the driver boundary (#7)

Judge the layer that decodes. A bare driver applies its own defaults, and a layer that passes parsers with each query overrides them only for the types it covers. Prisma's `@prisma/adapter-pg` covers dates, times, `numeric`, money, JSON and `bytea`, and leaves every other type to `pg`'s global parsers, so a global `setTypeParser(20, Number)` still rounds Prisma's `BigInt` fields. Reylo passes a complete `types` with each query, which no global parser reaches.

| Trap | Where it happens | What goes wrong | Fix |
| --- | --- | --- | --- |
| 64-bit integers as `number` | `mysql2` and `better-sqlite3` by default, `pg` after `setTypeParser(20, Number)`, Drizzle's `bigint({ mode: "number" })`; `node:sqlite` throws `RangeError` instead unless `readBigInts: true` | Values past `2^53 - 1` round: `9007199254740993` becomes `9007199254740992` | Keep unbounded 64-bit values as `bigint` or strings (`id::text` in JSON); set `supportBigNumbers` and `bigNumberStrings` on `mysql2`, and `.safeIntegers(true)` on `better-sqlite3` |
| `int8`, `numeric` and `count(*)` as strings | `pg` and `postgres.js` by default | A count typed `number` by hand gives `"42" + 1 === "421"` | Cast bounded counts in SQL (`count(*)::int`), or parse them |
| `DATE` as local midnight | `pg`'s default parser for OID 1082 | `'2026-03-01'` becomes `2026-02-28T15:00:00.000Z` in UTC+9 | Return `'YYYY-MM-DD'` strings: `setTypeParser(1082, v => v)` or `col::text` |
| `NUMERIC` as a float | `mysql2` with `decimalNumbers: true`, `Number(row.amount)`, `jsonb_build_object` read back through `JSON.parse` | Money loses cents | Integer minor units or exact strings; cast decimals to `::text` inside JSON the query builds |
| Microseconds cut by `Date` | Postgres `timestamptz` (six digits) read into a JavaScript `Date` (three) | A keyset cursor skips rows that share a millisecond | Pass the database's own timestamp string back as the cursor, or compare in SQL |
| Zoneless `timestamp` read two ways | `postgres.js` parses OID 1114 in the process's time zone, while Drizzle parses it as UTC; SQL's `now()` under a session `TimeZone` that isn't UTC | One column holds two zones, or the same row reads differently in two clients | `timestamptz` for instants, or `TimeZone = 'UTC'` on every connection and one parser |
| `timestamptz` inside `jsonb_build_object()` | Postgres's JSON builders | Written with the session's offset (`-08:00`) while plain columns use `Z` | Sort in SQL, or parse with an RFC 3339 parser |
| `NULL` elements in arrays | A `TEXT[] NOT NULL` column typed `string[]` | `ARRAY['a', NULL]` satisfies `NOT NULL` | `CHECK (array_position(tags, NULL) IS NULL)` |

- **Find:** `setTypeParser`, `mode: "number"`, `sql<number>` over a `count(`, `Number(row.` on an id or money column, `new Date(` on a cursor value, and `res.rows as {`.
- **Clear:** A value wrapped in `Number(...)` or cast `::int` where it's read; a `number` column whose values can never pass `2^53`, such as byte sizes, version counters and row counts; and any trap the decoding layer overrides.

## 2. Null and range traps (#32)

`NOT IN` over a subquery that can return `NULL` is a trap: `3 NOT IN (1, 2, NULL)` is `UNKNOWN`, not true, so once the subquery returns a single `NULL`, the query returns no rows at all ([PostgreSQL wiki, "Don't Do This"](https://wiki.postgresql.org/wiki/Don%27t_Do_This)). Use `NOT EXISTS`, and decide what a `NULL` in the outer column should do, since `NOT EXISTS` keeps those rows and `NOT IN` dropped them.

`WHERE status != 'archived'` drops the rows where `status` is `NULL`. Use `status IS DISTINCT FROM 'archived'` on Postgres; the packs have the MySQL and SQLite forms.

Don't use `BETWEEN` on timestamps. Its upper bound is inclusive, so consecutive ranges count a row on the boundary twice, or a range written to end at `23:59:59` misses the last second. Write `ts >= $start AND ts < $end`.

A column from the nullable side of a `LEFT JOIN` is nullable, and so is a scalar subquery, which returns `NULL` when it finds no row. `SUM`, `MIN`, `MAX` and `AVG` over no rows return `NULL`, unlike `COUNT`. An array result is never falsy, so `if (!rows)` never fires.

- **Find:** `not in (select`, `!=` or `<>` on nullable columns, `between` on timestamps, and `if (!rows)`.

## 3. Index-usable predicates and `LIKE` (#33)

An index helps only when the indexed column stands bare on one side of the comparison. Wrap it in a function or arithmetic, and the B-tree can't be used ([Markus Winand, Use The Index, Luke](https://use-the-index-luke.com/)):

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

For a case-insensitive lookup, pair `CREATE INDEX users_email_lower_idx ON users (lower(email))` with `WHERE lower(email) = lower($1)`. When an `OR` across two indexed columns, such as `WHERE author_id = $1 OR reviewer_id = $1`, falls back to a sequential scan, try rewriting it as a `UNION ALL`, removing duplicates if one row can match both.

User input concatenated into `LIKE $1 || '%'` treats any `%` or `_` in the input as a wildcard. Escape `\`, `%` and `_`:

```sql
-- Postgres: the escaped prefix search can still use a B-tree index (with C collation
-- or text_pattern_ops), and an escaped substring search can still use pg_trgm
where code like replace(replace(replace($1, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
```

A literal substring test, `strpos(col, $1) > 0` or `position`, is correct where a wildcard would be misread, as in ids that contain `_`. It can't use a `pg_trgm` or B-tree index, so it scans, which matters only on a large table. On Postgres 15 and later, `starts_with(code, $1)` is a literal prefix test that needs the same `C` collation or `text_pattern_ops` index as `LIKE`. Full-text search matches words and their stems, not substrings, so use it only when that is what the feature means, and `pg_trgm` otherwise.

- **Find:** functions or arithmetic around a column in a `WHERE`; `like` or `ilike` with input concatenated in; `contains:` and `startsWith:` filters fed by user input.

## 4. Bounded lists and keyset pagination (#34)

Put an upper `LIMIT` on every list endpoint, including one with a `?since=` a caller can set to 1970. A deep `OFFSET` reads and throws away every row before the page, and shifts as rows are inserted and deleted ([Markus Winand, "No Offset"](https://use-the-index-luke.com/no-offset)); a small, bounded offset on a quiet admin list is fine. A keyset seek needs an index that matches the sort, a unique tiebreaker such as `id`, timestamps at full precision, and a stated policy for sort keys that can be `NULL`:

```sql
-- Postgres: a tuple seek on an index (created_at desc, id desc), with created_at NOT NULL
select id, title, created_at
from posts
where (created_at, id) < ($1::timestamptz, $2::bigint)
order by created_at desc, id desc
limit 20;
```

MySQL needs the expanded `OR` form to get a range scan ([dialect/mysql.md](dialect/mysql.md)).

Following a table as rows are added is a different problem from paging through it. `WHERE seq > $cursor` on a table that's still being inserted into skips rows, because a sequence hands out numbers in insert order and transactions commit in any order:

1. Transaction A inserts a row and takes `seq = 41`.
2. Transaction B inserts a row, takes `seq = 42`, and commits.
3. A reader returns everything up to 42 and saves 42 as its cursor.
4. A commits. Its row has `seq = 41`, below the cursor, so no later read returns it.

Serialize the writers of each stream with `pg_advisory_xact_lock`, or read only below the position of the oldest writer still in flight.

- **Find:** `findMany` or `select` with no `take` or `limit` on a table that grows with use; `skip:` or `offset` computed from a page number; `where seq >` or `id >` cursors over tables still being inserted into.
- **Clear:** Lists the data model bounds, such as a user's handful of API keys, the users of one tenant, or a lookup table the size of an enum; say what the bound is.

## 5. Indexes (#35)

Postgres and SQLite don't index foreign-key columns automatically, though MySQL's InnoDB does. Index a foreign key that joins use, or that deleting a parent has to check, unless the table is tiny.

In a composite B-tree, put the equality columns first and the range or sort column last. The index can seek on every leading column compared with `=`, but a range ends the seek, and any column after it can only be filtered. `INCLUDE (...)` (Postgres 11 and later) adds columns for index-only scans without making them part of the key. Use `GIN (payload jsonb_path_ops)` when queries only test containment with `@>`, `BRIN` for very large append-only time series, and partial indexes for small, skewed subsets such as `WHERE status = 'pending'`.

Check before recommending that an index be dropped. A narrower `UNIQUE` index isn't redundant just because a wider index shares its first column, so check its uniqueness, predicate, column order, collation, operator class and whether a constraint owns it. Then check its use in production, on the primary and every replica.

- **Find:** an index the diff adds that no query filters, joins or sorts by, including an `index: true` a library declares that was copied into the schema; an index on an encrypted secret only adds write cost.
- **Clear:** ORMs and SQL migrations sometimes add foreign-key indexes outside the schema language, such as Prisma's `// @@partial_index` comments and raw `CREATE INDEX` migrations. Check the migrations before reporting a foreign key as unindexed.

## 6. Live diagnostics

Run live queries only when you're invited to, against a database you were given. The MySQL and SQLite diagnostics are in their packs.

### Query plans

Default to plain `EXPLAIN <query>`, which plans the query without running it. Never run `EXPLAIN ANALYZE` on a write, whether `INSERT`, `UPDATE`, `DELETE`, `MERGE`, or a `SELECT` with a data-modifying CTE: it runs the statement, cascades and all. Run `EXPLAIN (ANALYZE, BUFFERS)` only on a `SELECT` you have read and know has no side effects, inside a read-only transaction with a short timeout:

```sql
-- Postgres: an inspected SELECT only
begin read only;
set local statement_timeout = '5s';
explain (analyze, buffers, format text)
select ...;
rollback;
```

Look for `Seq Scan` on large tables, a `Rows Removed by Filter` far larger than the rows returned, and `Sort Method: external merge Disk`. A large gap between estimated and actual rows is a lead to investigate, not proof that the statistics are stale.

### Production statistics

Dev and staging get little traffic, so their statistics report nearly every index as unused; never recommend dropping an index from them. On production, check that `pg_stat_statements` is installed and visible and how long ago the statistics were reset, and look at the primary and every read replica, allowing for batch and reporting jobs that run rarely, before acting.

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

For unused-index candidates on production, exclude primary keys, unique indexes, and every constraint-backed index (including exclusion constraints). On Postgres 16 and later, `pg_stat_user_indexes.last_idx_scan` also says when each index was last used:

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

