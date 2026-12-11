# Round Trips & Single-Statement SQL

Query counts and row counts that grow with data (Rules 36–37), and verified single-statement replacements for the shapes that cause them. Collapse queries only when round trips **scale with data**, create a **race**, or sit on a **measured hot path**; do not merge 2–3 constant queries into a statement with a worse plan.

## Contents

1. [Round trips that grow with data (#36)](#1-round-trips-that-grow-with-data-36)
2. [Sibling-collection Cartesian joins (#37)](#2-sibling-collection-cartesian-joins-37)
3. [Single-statement SQL replacements](#3-single-statement-sql-replacements)

## 1. Round trips that grow with data (#36)

Three shapes make the query count or the transferred rows proportional to the data:

- **N+1 reads:** a query per parent row in a `for` loop, a `Promise.all(ids.map(findOne))`, or a GraphQL or tRPC field resolver that queries per item. Replace with one bounded eager load or one set-based query (`where id = any($1)`).
- **Write loops:** an `insert` or `update` per row. Collapse into one batched statement (`createMany`, `bulkCreate`, multi-row `.values()`, `UNNEST`, `jsonb_to_recordset`), and note any ORM hooks or validations the batch bypasses.
- **Filtering in JS:** fetching a whole table or a user's whole history, then filtering, sorting, or counting in memory. Push the predicate, `ORDER BY`, `LIMIT`, and aggregate into SQL; stream multi-megabyte exports.

- **Find:** `await` on a query inside `for`, `forEach`, `map`, or a resolver; `.filter(` / `.sort(` / `.length` applied to a query result that had no `where` or `limit`.
- **Clear:** Prisma `include` and Drizzle relational `with` batch relations into a constant number of `WHERE fk IN (...)` queries; loops over a small, bounded list (a handful of configured providers); and per-row writes that must call an external API per row anyway.

## 2. Sibling-collection Cartesian joins (#37)

Flat `LEFT JOIN`s across two sibling to-many relations multiply rows: a user with 50 posts and 40 logins returns 2,000 rows. ORMs emit this from TypeORM multi-`relations`, Sequelize `include` of several `hasMany` without `separate: true`, and MikroORM `LoadStrategy.JOINED`. Split into separate queries, use `LATERAL`, or aggregate each collection in its own subquery (below).

- **Find:** Two or more to-many relations loaded in one ORM call with a joined strategy; hand-written SQL joining two child tables of the same parent.

## 3. Single-statement SQL replacements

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
