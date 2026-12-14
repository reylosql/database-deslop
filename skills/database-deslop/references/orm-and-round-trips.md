# Round Trips & Single-Statement SQL

When a page gets slow as data grows, the usual cause is a query count that scales with the number of rows. Two or three constant queries are rarely a problem, and aren't worth merging into a single statement with a worse plan.

## Contents

1. [Round trips that grow with data (#36)](#1-round-trips-that-grow-with-data-36)
2. [Sibling-collection joins (#37)](#2-sibling-collection-joins-37)
3. [Single-statement replacements](#3-single-statement-replacements)

## 1. Round trips that grow with data (#36)

N+1 reads happen when code runs a query per parent row inside a `for` loop, `Promise.all(ids.map(findOne))`, or a GraphQL or tRPC field resolver. Replace the loop with a bounded eager load, or a set-based query like `where id = any($1)`.

Per-row `insert` and `update` loops usually collapse into a batched statement using `createMany`, `bulkCreate`, a multi-row `.values()`, `UNNEST`, or `jsonb_to_recordset`. A batch skips the ORM hooks and validations that run per row, though, so note which ones it bypasses.

Fetching an entire table or a user's whole history just to filter, sort, or count it in memory pulls every row across the wire. Push the predicate, `ORDER BY`, `LIMIT`, and aggregates into SQL, and stream exports that run to megabytes.

- **Find:** an `await` on a query inside a `for`, `forEach`, `map`, or resolver; `.filter(`, `.sort(`, or `.length` applied to a query result that had no `where` or `limit`.
- **Clear:** Prisma's `include` (which loads each relation with a `WHERE fk IN (...)` query) and Drizzle's relational `with` (which builds a single statement with a lateral subquery per relation); loops over a small, bounded list like a handful of configured providers; per-row writes that must call an external API for each row anyway.

## 2. Sibling-collection joins (#37)

A flat `LEFT JOIN` across two to-many relations of the same parent multiplies their rows. For example, a user with 50 posts and 40 logins comes back as 2,000 rows. TypeORM's multi-`relations` loads, Sequelize `include` calls of several `hasMany` associations without `separate: true`, and MikroORM's `LoadStrategy.JOINED` all produce this. Split the load into separate queries, use `LATERAL`, or aggregate each relation in its own subquery.

- **Find:** two or more to-many relations loaded in one ORM call with a joined strategy; hand-written SQL that joins two child tables of the same parent.

## 3. Single-statement replacements

When a loop or read-modify-write can be pushed into SQL without hurting the query plan, these patterns cover the common cases.

### A parent and its children in one query

On Postgres, `LATERAL` subqueries with `jsonb_agg` return each child collection as a JSON array, avoiding both N+1 queries and multiplied rows. Cast unbounded 64-bit ids to `::text` so JavaScript reads them without losing precision:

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

On MySQL, `JSON_ARRAYAGG(...)` doesn't guarantee element order, so sort in an outer query or in application code when order matters.

On SQLite, `json_group_array(json_object(...))` over a `LEFT JOIN` returns `[{"id":null}]` for a parent with no children unless you run it in a correlated subquery or add `FILTER (WHERE p.id IS NOT NULL)`.

### Several counts in one pass

Combine counts only when they would scan the same table anyway, since two selective index lookups are cheaper than a single full scan. When a scan is unavoidable, Postgres `FILTER` clauses compute every count in one pass:

```sql
-- Postgres: FILTER (WHERE ...)
select
  count(*) filter (where published and created_at >= $1) as new_published,
  count(*) filter (where not published) as drafts
from posts;
```

MySQL has no `FILTER`, so use `SUM(published AND created_at >= ?)` and `SUM(NOT published)` instead, each wrapped in `COALESCE(..., 0)` because `SUM` over an empty table returns `NULL`. MySQL's `SUM` also returns a `DECIMAL`, which `mysql2` reads as a string by default, so cast counts with `CAST(... AS SIGNED)`.

### Filling empty columns, and partial JSON updates

To fill blank columns without overwriting a concurrent writer, guard the `UPDATE` with `COALESCE` and a null check:

```sql
-- Fill only the empty columns, without overwriting a concurrent writer
update orders
set
  ships_on = coalesce(ships_on, $1),
  receipt = coalesce(receipt, $2)
where id = $3
  and (ships_on is null or receipt is null)
returning id, ships_on, receipt;
```

A `PATCH` often needs two behaviors at once: a key the client omits keeps its existing value, while a key set to JSON `null` clears the column. On Postgres, `jsonb_populate_record` handles both in a single statement. Validate the payload first and use an explicit `SET (col1, col2)` list, though, because `jsonb_populate_record` ignores unknown and mis-cased keys without an error and coerces JSON numbers into text columns:

```sql
update users u
set (name, bio) = (
  select p.name, p.bio
  from jsonb_populate_record(u, $1::jsonb) as p
)
where u.id = $2
returning u.id, u.name, u.bio;
```

### Membership in a list, and bulk inserts

Don't generate `IN ($1, $2, ..., $5000)` with one placeholder per value. Each distinct list length forces a new statement to prepare, and long lists hit the driver's parameter limit. Joining against an unpacked list is risky too, because duplicate inputs like `[7, 7]` return duplicate rows. For membership checks, use `IN (SELECT ...)`, `EXISTS`, or a Postgres array parameter; for bulk inserts, unpack a JSON array with `jsonb_to_recordset` in a single round trip:

```sql
-- Postgres: one array parameter; duplicates in the input don't duplicate rows
select id, email from users where id = any($1::bigint[]);

-- Postgres: a bulk insert in one round trip; RETURNING returns only the rows it inserted
insert into posts (author_id, title)
select p.author_id, p.title
from jsonb_to_recordset($1::jsonb) as p(author_id bigint, title text)
on conflict (author_id, title) do nothing
returning id;
```

On MySQL and SQLite, unpack a JSON array parameter inside `IN (SELECT ...)` so duplicate input values don't produce duplicate rows:

```sql
-- MySQL 8+: one JSON array parameter
select u.id, u.email
from users u
where u.id in (
  select ids.id
  from json_table(?, '$[*]' columns (id bigint path '$')) as ids
);

-- SQLite: one JSON array parameter
select u.id, u.email
from users u
where u.id in (
  select cast(ids.value as integer)
  from json_each(?1) as ids
);
```

### Time-series buckets with no gaps

On Postgres, `generate_series` produces every bucket in the range, including empty ones. Pass the reporting time zone explicitly instead of relying on the session's `TimeZone`, and exclude the upper bound so each range is half-open:

```sql
-- Postgres: daily buckets in a named time zone, over [start_date, end_date)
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
