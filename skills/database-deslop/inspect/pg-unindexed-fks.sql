-- Read-only Postgres diagnostic: foreign keys without a covering non-partial index.
-- Safe to run on dev, staging, or production replicas.
-- Notes:
--   - Uses indnkeyatts so INCLUDE(...) non-key columns do NOT satisfy FK coverage.
--   - Treats any leading permutation of FK columns (e.g. (b, a) for FK(a, b)) as covered.
--   - Flags has_partial_index = true separately for manual review rather than ignoring it.

select
  c.conrelid::regclass::text as table_name,
  c.conname as constraint_name,
  array_agg(a.attname order by u.ord) as fk_columns,
  exists (
    select 1
    from pg_index i
    where i.indrelid = c.conrelid
      and i.indisvalid
      and i.indpred is not null
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:least(i.indnkeyatts, array_length(c.conkey, 1))] @> c.conkey
  ) as has_partial_index
from pg_constraint c
join pg_namespace n on n.oid = c.connamespace
join lateral unnest(c.conkey) with ordinality as u(attnum, ord) on true
join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.attnum
where c.contype = 'f'
  and n.nspname not in ('pg_catalog', 'information_schema')
  and not exists (
    select 1
    from pg_index i
    where i.indrelid = c.conrelid
      and i.indisvalid
      and i.indpred is null
      and i.indnkeyatts >= array_length(c.conkey, 1)
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] @> c.conkey
  )
group by c.oid, c.conrelid, c.conname, c.conkey
order by table_name, constraint_name;
