# Access, Tenancy & Raw SQL

Application authorization holds only when queries carry the session's user or tenant scope. A lookup, update, or delete by id without that filter is an access-control bug unless an earlier step in the same request already authorized the id.

## Contents

1. [By-id authorization (#17)](#1-by-id-authorization-17)
2. [Tenant identity (#18)](#2-tenant-identity-18)
3. [Missing filter values (#19)](#3-missing-filter-values-19)
4. [Raw SQL (#20)](#4-raw-sql-20)
5. [Composite tenant foreign keys (#21)](#5-composite-tenant-foreign-keys-21)
6. [Postgres RLS (#22)](#6-postgres-rls-22)
7. [Schema per tenant](#7-schema-per-tenant)

## 1. By-id authorization (#17)

Any id arriving in a request path, body, or tRPC input is under the caller's control. Scope queries using that id to the active session, and authorize any tenant id the caller supplies before filtering by it:

```ts
// Bad: any signed-in user can pass another team's credential id and team id
const credential = await prisma.credential.findFirst({
  where: { id: input.id, ...(input.teamId ? { teamId: input.teamId } : { userId: ctx.user.id }) },
});

// Good: the team id is authorized against the session first
if (input.teamId) await assertTeamAdmin(ctx.user.id, input.teamId);
const credential = await prisma.credential.findFirst({
  where: { id: input.id, ...(input.teamId ? { teamId: input.teamId } : { userId: ctx.user.id }) },
});
```

In raw SQL, take the tenant id from the session rather than the request payload:

```sql
update documents
set title = $1
where id = $2
  and tenant_id = $3  -- from the session, never from the request body
returning id;
```

Caching a properly scoped query still leaks across tenants if the cache key leaves out the tenant id, serving one tenant's cached rows to another ([runtime/runtimes.md](runtime/runtimes.md)).

Rows keyed by a device credential, like a push token, belong to whoever is currently signed in on that device. A reminders app kept push tokens keyed to the user who registered them. After someone else signed in on a shared phone, the previous user's reminders still went to that phone. Move the row when a different user registers the same credential, delete it at sign-out, and do not rely on the app's own state for whether notifications are on.

- **Find:**
  - `where: { id`, `where id = $`, and `.where(eq(x.id, …))` in updates and deletes
  - fields naming a tenant (`teamId`, `orgId`, `workspaceId`, `accountId`) in input schemas
  - `unique (endpoint)` or `unique (token)` beside an owner column on a table the sign-out path never touches
- **Clear:** An ownership check on the same id earlier in the handler, such as a scoped read; framework middleware that authorizes that id, like a tRPC `.use`, a Nest guard, or a route loader; and ids derived on the server from an already authorized parent. Read the middleware before reporting anything.

## 2. Tenant identity (#18)

Logins, slugs, and names can change hands or be renamed. Looking up a tenant by a mutable name can land on a stale row that still belongs to the previous owner. Match the identity provider's immutable ids instead:

```sql
-- Bad: neither name is unique, and an uninstalled account keeps its row
select r.id, r.account_id
from repos r
join accounts a on a.id = r.account_id
where r.name = $1 and a.name = $2
limit 1;

-- Good: match the identity provider's immutable ids, for every step to the tenant
select r.id, r.account_id
from repos r
join accounts a on a.id = r.account_id
where r.provider_id = $1 and a.provider_id = $2;
```

Matching the repository's id alone is not enough. A transferred repository keeps its id, so until its row is moved to the new owner, that id still resolves to the old account. Match the owner's immutable id as well.

- **Find:** `limit 1` or `findFirst` over a `name`, `login`, `slug`, `email`, or `domain`; GitHub Actions OIDC claims like `repository` or `owner` used where `repository_id` and `repository_owner_id` exist.
- **Clear:** A lookup on a uniquely constrained column whose values the provider guarantees never to reuse.

## 3. Missing filter values (#19)

If any value that scopes a query is missing, the query should fail. Each TypeScript query layer handles a missing value differently:

- Prisma treats `undefined` as "no filter" unless `strictUndefinedChecks` is on. With `teamId` undefined, `findFirst({ where: { id, teamId } })` matches by `id` alone, and `updateMany({ where: { teamId } })` updates the whole table. Relation filters are harder to predict: in `{ OR: [{ userId }, { parent: { is: { teamId } } }] }`, the second branch matches every row that has a parent, while the shorthand `{ parent: { teamId } }` disappears from the `OR`. When unsure, turn on query logging (`log: ["query"]`) and read the SQL.
- Drizzle ignores `.where(undefined)`, and `and(undefined, undefined)` itself returns `undefined`.
- MikroORM strips `undefined` keys at any depth when `ignoreUndefinedInQuery: true` is set, in updates and deletes too. A helper that adds a `WHERE` clause only when filters remain ends up modifying the whole table.
- Kysely does not drop `undefined` values, though its builders are immutable. Discarding the return value of `.where()` drops the filter just as quietly.
- Knex rejects `undefined` outright, though `.where(col, null)` compiles to `IS NULL`.

Custom guards, like an extension refusing `undefined` in `deleteMany`, cover only the operations and nesting they check and only on clients that load them. Parsing scoping values before building the query catches missing inputs up front because validation throws:

```ts
const teamId = z.number().parse(input.teamId);
await prisma.eventType.updateMany({ where: { teamId }, data: { hidden: true } });
```

Do not pass a request body directly to `where:` or `data:`, because callers control the keys as well as the values. In `where`, a caller can send an operator object like `{ "apiKey": { "not": "" } }`; in `data`, they can set `role` or `tenantId`.

- **Find:**
  - optional chaining or `?:` feeding a `where:` clause
  - `undefined` ternaries inside `and(...)`, and `OR` arrays built from optional fields
  - `let q = db…; q.where(…)` without reassigning `q`
  - `where: req.body` and `data: req.body`
- **Clear:** A value guaranteed to be present at both compile time and runtime, such as one parsed by a schema that rejects its absence.

## 4. Raw SQL (#20)

Pass data values as bound parameters rather than interpolating them into SQL. Because parameters cannot represent table or column names, check dynamic identifiers against a fixed list. The table below lists the raw-SQL escape hatches to trace in each library alongside their safe forms:

| Layer | Escape hatch | Safe form |
| --- | --- | --- |
| Prisma | `$queryRawUnsafe`, `$executeRawUnsafe`, `Prisma.raw(input)` | Tagged `` $queryRaw`...` `` and `Prisma.sql` |
| Drizzle, Kysely | `sql.raw(...)`; in Kysely also `sql.lit(...)` | Tagged `` sql`...` ``; for names, `sql.identifier` in Drizzle or `sql.ref` and `sql.table` in Kysely, fed from a fixed list |
| Knex | `` knex.raw(`... ${x}`) `` | `knex.raw('... ?', [x])` |
| TypeORM | `` manager.query(`... ${x}`) ``, `` .where(`email = '${x}'`) `` | A parameter array or named parameters |
| Sequelize | `` sequelize.query(`... ${x}`) `` | `replacements` or `bind` |
| `postgres.js` | `` sql.unsafe(`... ${x}`) `` | Tagged `` sql`...` `` |
| `pg`, `mysql2`, `better-sqlite3` | A template string passed to `.query(...)` or `.prepare(...)` | `$1` or `?` with a parameter array |

Send a dynamic `ORDER BY` column or direction through an explicit map:

```ts
const sort = z.enum(["created", "title"]).catch("created").parse(input.sort);
const order = { created: sql`created_at`, title: sql`title` }[sort];
```

- **Find:** the escape hatches in the table above, tracing every interpolated value back to where it came from.
- **Clear:** Interpolating a constant, an identifier from a fixed list, an enum, or a value already validated to a safe shape. List these as cleared rather than flagging every `sql.raw`.

## 5. Composite tenant foreign keys (#21)

Row-level security and query filters restrict what a tenant can read, but a single-column foreign key still permits a write pointing at another tenant's row. For example, a task with `tenant_id = 1` and `project_id = 99` passes `REFERENCES projects (id)` even when project 99 belongs to tenant 2. Adding `tenant_id` to the parent's unique key and the child's foreign key blocks cross-tenant references in the schema:

```sql
create table projects (
  id bigint generated by default as identity primary key,
  tenant_id bigint not null references tenants (id),
  name text not null,
  unique (tenant_id, id)
);

create table tasks (
  id bigint generated by default as identity primary key,
  tenant_id bigint not null references tenants (id),
  project_id bigint not null,
  title text not null,
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
```

If `project_id` is nullable, a plain `ON DELETE SET NULL` on `(tenant_id, project_id)` tries to clear `tenant_id` too and fails its `NOT NULL` constraint. On Postgres 15 and later, scope the action to the nullable column with `ON DELETE SET NULL (project_id)`. Elsewhere, choose `RESTRICT` or `CASCADE` deliberately.

Composite foreign keys enforce per-user ownership as well, for instance `foreign key (session_id, user_id) references chat_sessions (id, user_id)`.

- **Find:** child tables with `tenant_id` (or `account_id`, or `org_id`) whose foreign key to the parent leaves it out, and join tables between two tenant-scoped parents with no tenant column. Queries filtering joined rows by tenant "as defense in depth" are a usual sign.
- **Clear:** A reference kept deliberately as a snapshot that must survive a transfer, like a billing record preserving the account that paid. Rule 2's exception for snapshots covers it.

## 6. Postgres RLS (#22)

Audit this section only where the schema turns RLS on; see the PostgreSQL manual's ["Row Security Policies"](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) for how policies combine and when they apply. Setting the tenant per transaction with `SET LOCAL` prevents state from leaking across pooled connections, though it is not authenticated identity. Trusted server code still has to set it in each transaction while connecting as a role that is neither a superuser nor `BYPASSRLS`. Check these requirements on protected tables:

1. Enable both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Table owners bypass RLS unless `FORCE` is set, and most ORM setups connect as the owner.
2. Make sure no policy lets a row leave its tenant. A `FOR ALL` or `FOR UPDATE` policy with only `USING` reuses that check for new rows, which is safe. A `WITH CHECK` looser than `USING`, or an `INSERT` or `UPDATE` policy whose `WITH CHECK` omits the tenant, lets a writer move a row to another tenant. Because permissive policies combine with `OR`, any single policy that passes admits the row.
3. Read the setting through `NULLIF(current_setting('app.tenant_id', true), '')`. After a transaction that ran `SET LOCAL` commits, the setting returns `''` instead of `NULL`. Casting `''::bigint` then fails on any later query on that connection that sets no tenant.
4. Create views over RLS tables with `WITH (security_invoker = true)` `[PG15+]`, because an ordinary view runs as its owner and bypasses RLS.
5. Set `search_path = ''` on every `SECURITY DEFINER` helper, place it in a private schema, and revoke `EXECUTE` from `PUBLIC`.

The following setup puts RLS, the tenant policy, the supporting index, and a `security_invoker` view together on one table:

```sql
alter table documents enable row level security;
alter table documents force row level security;

create policy documents_tenant_isolation on documents
  for all
  to app_user
  using (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint))
  with check (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint));

create index documents_tenant_id_idx on documents (tenant_id);

-- Postgres 15+: views over RLS tables must run as the invoking role
create view active_documents with (security_invoker = true) as
  select id, tenant_id, title
  from documents
  where archived_at is null;
```

Set the tenant inside each request's transaction, connected as the non-superuser role:

```sql
begin;
select set_config('app.tenant_id', $1::text, true); -- true: local to this transaction
select id, title from active_documents order by id desc limit 50;
commit;
```

- **Find:** `enable row level security`, `create policy`, `security definer`, and `set_config(` or `SET app.` in migrations and request middleware.

### Supabase and PostgREST

Under Supabase's Data API, policies read identity from `(select auth.uid())` rather than `SET LOCAL`, and each policy should name its role (such as `to authenticated`). Adding `FORCE ROW LEVEL SECURITY` does not help here. The API roles `anon` and `authenticated` do not own the tables, while `service_role` bypasses RLS by design. Check which code paths use the service-role client instead.

Policies must cover every operation the client performs. Because `.upsert()` runs `INSERT ... ON CONFLICT DO UPDATE`, it fails on its conflict path without an `UPDATE` policy. An `update` or `delete` that RLS filters out, though, succeeds and changes nothing.

Default privileges can grant new tables and functions in `public` to `anon` and `authenticated`, so check `pg_default_acl` and revoke anything that should not be exposed. Any `SECURITY DEFINER` function in an exposed schema is also callable at `/rest/v1/rpc/<name>` unless `EXECUTE` is revoked from `public`, `anon`, and `authenticated`.

- **Find:** each `.from(t)` call that inserts, updates, upserts, or deletes, checked against the policies on `t`.

## 7. Schema per tenant

Isolating tenants into separate schemas shifts tenancy from `WHERE` clauses onto `search_path`. Derive each schema name from the tenant's immutable id rather than a slug, which can be renamed or reused (#18). Never build a schema name or set `search_path` from request data, because a caller could point queries at another tenant's schema (#20).

Any shared schema beside the tenant schemas (holding users, billing, or metadata) still needs the row-level rules in this guide. Writes that span the shared schema and a tenant schema remain a single unit of work (#23), even when the two go through different pools or data sources.

DDL runs once per tenant, so a migration that acquires a lock in each schema takes as many locks as there are tenants. Catalog queries over all schemas also grow with the tenant count.

- **Find:** `search_path` or `SET SCHEMA` built from a request value, schema names derived from a slug, and writes that touch both the shared schema and a tenant schema through two clients.
