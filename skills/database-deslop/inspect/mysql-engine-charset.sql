-- Read-only MySQL 8+ diagnostic: sql_mode, non-InnoDB tables, and non-utf8mb4 columns.
-- Safe to run on dev, staging, or production replicas.

select @@version as server_version, @@sql_mode as sql_mode;

-- User tables not using InnoDB (MyISAM/MEMORY skip transactions and foreign keys).
select
  table_schema,
  table_name,
  engine,
  table_collation
from information_schema.tables
where table_schema not in ('mysql', 'information_schema', 'performance_schema', 'sys')
  and table_type = 'BASE TABLE'
  and engine <> 'InnoDB'
order by table_schema, table_name;

-- String columns not using utf8mb4 (3-byte utf8mb3 silently truncates or rejects 4-byte emoji/CJK).
select
  table_schema,
  table_name,
  column_name,
  character_set_name,
  collation_name
from information_schema.columns
where table_schema not in ('mysql', 'information_schema', 'performance_schema', 'sys')
  and character_set_name is not null
  and character_set_name <> 'utf8mb4'
order by table_schema, table_name, ordinal_position;
