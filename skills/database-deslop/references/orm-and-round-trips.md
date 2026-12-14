# Round Trips & Single-Statement SQL

A query count that grows with the data is the most common way a correct page becomes a slow one. This guide covers those cases (Rules 36–37), and gives single-statement replacements for them. Collapse queries only when their number grows with the data, when they open a race, or when they sit on a hot path someone has measured. Two or three constant queries are not worth merging into one statement with a worse plan.

## Contents

1. [Round trips that grow with data (#36)](#1-round-trips-that-grow-with-data-36)
2. [Sibling-collection joins (#37)](#2-sibling-collection-joins-37)
3. [Single-statement replacements](#3-single-statement-replacements)

## 1. Round trips that grow with data (#36)

The classic case is the N+1 read: a query per parent row in a `for` loop, a `Promise.all(ids.map(findOne))`, or a GraphQL or tRPC field resolver that queries once per item. Replace it with one bounded eager load, or one set-based query such as `where id = any($1)`.

Writes have the same shape. An `insert` or `update` per row collapses into one batched statement: `createMany`, `bulkCreate`, a multi-row `.values()`, `UNNEST` or `jsonb_to_recordset`. A batch skips the ORM hooks and validations that run per row, so say which ones it bypasses.

Fetching a whole table, or a user's whole history, and then filtering, sorting or counting it in memory moves every row across the wire. Push the predicate, the `ORDER BY`, the `LIMIT` and the aggregate into SQL, and stream exports that run to megabytes.

- **Find:** an `await` on a query inside a `for`, `forEach`, `map` or resolver; `.filter(`, `.sort(` or `.length` applied to a query result that had no `where` or `limit`.
- **Clear:** Prisma's `include`, which loads each relation with one `WHERE fk IN (...)` query, and Drizzle's relational `with`, which builds one statement with a lateral subquery per relation; loops over a small, bounded list, such as a handful of configured providers; and per-row writes that must call an external API per row anyway.

## 2. Sibling-collection joins (#37)

A flat `LEFT JOIN` across two to-many relations of the same parent multiplies their rows: a user with 50 posts and 40 logins comes back as 2,000 rows. ORMs produce this from TypeORM's multi-`relations` loads, Sequelize `include`s of several `hasMany` without `separate: true`, and MikroORM's `LoadStrategy.JOINED`. Split it into separate queries, use `LATERAL`, or aggregate each relation in its own subquery, as below.

- **Find:** two or more to-many relations loaded in one ORM call with a joined strategy; hand-written SQL that joins two child tables of the same parent.

## 3. Single-statement replacements

### A parent and its children in one query

On Postgres, `LATERAL` and `jsonb_agg` return each child collection as one JSON array, with no N+1 and no multiplied rows. Unbounded 64-bit ids are cast to `::text` so JavaScript reads them exactly:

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

MySQL's `JSON_ARRAYAGG(...)` doesn't guarantee the order of its elements, so sort in an outer query or in the application when order matters. SQLite's `json_group_array(json_object(...))` over a `LEFT JOIN` returns `[{"id":null}]` for a parent with no children, unless it runs in a correlated subquery or adds `FILTER (WHERE p.id IS NOT NULL)`.

### Several counts in one pass

Combine counts only when they scan the same table anyway. Two selective lookups that each use an index are cheaper than one full scan:

```sql
-- Postgres: FILTER (WHERE ...)
select
  count(*) filter (where published and created_at >= $1) as new_published,
  count(*) filter (where not published) as drafts
from posts;
```

MySQL has no `FILTER`. Use `SUM(published AND created_at >= ?)` and `SUM(NOT published)` instead, each wrapped in `COALESCE(..., 0)`, since `SUM` over an empty table returns `NULL`. `SUM` returns a `DECIMAL`, which `mysql2` reads as a string by default, so cast a count with `CAST(... AS SIGNED)`.

### Filling empty columns, and partial JSON updates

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

A `PATCH` often needs two behaviors at once: a key the client leaves out keeps its value, and a key set to JSON `null` clears the column. On Postgres, `jsonb_populate_record` does both in one statement, but only with an explicit `SET (col1, col2)` list and validation at the boundary, because it ignores unknown and mis-cased keys without an error and coerces JSON numbers into text columns:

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

Don't generate `IN ($1, $2, ..., $5000)` with one placeholder per value. Each list length is a new statement to prepare, and long lists hit the driver's parameter limit. Don't `JOIN` against an unpacked list either, since duplicate inputs such as `[7, 7]` return duplicate rows; use `IN (SELECT ...)` or `EXISTS`:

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

On MySQL and SQLite, unpack one JSON array parameter inside `IN (SELECT ...)`, so duplicate input values don't duplicate output rows:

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

On Postgres, `generate_series` produces every bucket, including the empty ones. Name the reporting time zone in the query rather than relying on the session's `TimeZone`, and exclude the upper bound so each range is half-open:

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
