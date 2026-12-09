-- =============================================================================
-- PRODUCTION ONLY — RUN ONLY WHEN EXPLICITLY REQUESTED BY AN OPERATOR.
-- NEVER drop an index based on dev, staging, or recently reset stats!
-- Also verify read replicas before dropping any index on the primary.
-- =============================================================================

-- 1. Check when cumulative stats were last reset (need weeks/months covering batch jobs).
select
  datname,
  stats_reset,
  now() - stats_reset as stats_age
from pg_stat_database
where datname = current_database();

-- 2. Candidate unused non-constraint indexes (excludes PK, UNIQUE, and constraint-backed indexes).
select
  s.schemaname,
  s.relname as table_name,
  s.indexrelname as index_name,
  s.idx_scan,
  pg_size_pretty(pg_relation_size(s.indexrelid)) as index_size
from pg_stat_user_indexes s
join pg_index i on i.indexrelid = s.indexrelid
where s.idx_scan = 0
  and not i.indisprimary
  and not i.indisunique
  and i.indisvalid
  and not exists (
    select 1
    from pg_constraint c
    where c.conindid = s.indexrelid
  )
order by pg_relation_size(s.indexrelid) desc
limit 50;

-- 3. Invalid indexes left behind by failed CREATE INDEX CONCURRENTLY runs.
select
  n.nspname as schema_name,
  c.relname as index_name,
  t.relname as table_name,
  pg_size_pretty(pg_relation_size(c.oid)) as index_size
from pg_index i
join pg_class c on c.oid = i.indexrelid
join pg_class t on t.oid = i.indrelid
join pg_namespace n on n.oid = c.relnamespace
where not i.indisvalid
  and n.nspname not in ('pg_catalog', 'information_schema')
order by n.nspname, c.relname;
