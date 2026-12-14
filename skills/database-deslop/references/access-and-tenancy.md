# Access, Tenancy & Raw SQL

The application decides who may read or write a row, but each query has to carry that decision. A query by id that isn't scoped to the session is an access-control bug, unless something earlier in the same request authorized that id. This guide covers scoping by-id access, identifying tenants, filters that disappear, raw SQL, and the schema-level guarantees that back them up: composite foreign keys and Postgres RLS (Rules 17–22).

## Contents

1. [By-id authorization (#17)](#1-by-id-authorization-17)
2. [Tenant identity (#18)](#2-tenant-identity-18)
3. [Missing filter values (#19)](#3-missing-filter-values-19)
4. [Raw SQL (#20)](#4-raw-sql-20)
5. [Composite tenant foreign keys (#21)](#5-composite-tenant-foreign-keys-21)
6. [Postgres RLS (#22)](#6-postgres-rls-22)
7. [Schema per tenant](#7-schema-per-tenant)

## 1. By-id authorization (#17)

Every id that arrives in a request, whether in the path, the body or a tRPC input, is under the caller's control. Scope the query that uses it to the session, and authorize any tenant id the caller sends before it scopes anything:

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

In SQL, read the tenant from the session, never from the request:

```sql
update documents
set title = $1
where id = $2
  and tenant_id = $3  -- from the session, never from the request body
returning id;
```

A cache in front of a correctly scoped query leaks just as badly if its key leaves out the tenant: it serves one tenant's rows to the next ([runtime/runtimes.md](runtime/runtimes.md)).

Rows keyed by a device credential, such as a push endpoint, an FCM token or a device key, have to follow the session. Move the row to whichever user registers the credential, delete it at sign-out, and check the client's idea of whether notifications are on against the server. Otherwise the next person to sign in on a shared device gets the previous person's notifications.

- **Find:**
  - `where: { id`, `where id = $` and `.where(eq(x.id, …))` in updates and deletes
  - fields that name a tenant (`teamId`, `orgId`, `workspaceId`, `accountId`) in input schemas
  - `unique (endpoint)` or `unique (token)` beside an owner column, on a table the sign-out path never touches
- **Clear:** An ownership check on the same id earlier in the handler, such as a scoped read; framework middleware that authorizes that id, such as a tRPC `.use`, a Nest guard or a route loader; and ids derived on the server from a parent that was already authorized. Read the middleware before reporting anything.

## 2. Tenant identity (#18)

Logins, slugs and names can be renamed, transferred and reused. A lookup by name can land on a stale row that still belongs to the previous owner:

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

Matching the repository's id alone isn't enough. A transferred repository keeps its id, so until its row is moved to the new owner, the id still leads to the old one. Match the owner's immutable id as well.

- **Find:** `limit 1` or `findFirst` over a `name`, `login`, `slug`, `email` or `domain`; token claims such as `repository` or `owner` used where `repository_id` and `repository_owner_id` exist.
- **Clear:** A lookup on a uniquely constrained column whose values the provider guarantees never to reuse.

## 3. Missing filter values (#19)

A filter value that is missing should fail the request, not drop the condition. Most TypeScript query layers can drop a condition without an error:

- Prisma treats `undefined` as "leave this filter out" unless `strictUndefinedChecks` is on. With `teamId` undefined, `findFirst({ where: { id, teamId } })` finds the row by `id` alone, and `updateMany({ where: { teamId } })` updates every row. Inside a relation filter the result depends on the shape: `{ OR: [{ userId }, { parent: { is: { teamId } } }] }` matches every row that has a parent, while the shorthand `{ parent: { teamId } }` in the same `OR` drops out of it. Log the SQL (`log: ["query"]`) before calling a nested case confirmed.
- Drizzle drops `.where(undefined)`, and `and(undefined, undefined)` returns `undefined`.
- Kysely's builders are immutable, so a `.where()` whose result is thrown away never applies.
- MikroORM with `ignoreUndefinedInQuery: true` removes `undefined` keys at every depth, on writes too. A helper that compiles the `WHERE` and adds it only when it is non-empty then updates or deletes the whole table.
- Knex refuses `undefined`, but compiles `.where(col, null)` to `IS NULL`.
- A home-grown guard, such as an extension that rejects `undefined` in `deleteMany`, covers only the operations and depths it inspects, and only on the client that installs it.

Validate the values that scope a query into required ones before building it:

```ts
const teamId = z.number().parse(input.teamId); // throws instead of widening the query
await prisma.eventType.updateMany({ where: { teamId }, data: { hidden: true } });
```

Never pass a request body to `where:` or `data:`. `where: req.body` accepts operator objects, such as `{ "apiKey": { "not": "" } }`, and `data: req.body` lets a caller set `role` or `tenantId`.

- **Find:**
  - optional chaining or `?:` feeding a `where:`
  - `undefined` ternaries inside `and(...)`, and `OR` arrays built from optional fields
  - `let q = db…; q.where(…)` without reassigning `q`
  - `where: req.body` and `data: req.body`
- **Clear:** A value both the types and the runtime guarantee is present, such as one parsed by a schema that rejects its absence.

## 4. Raw SQL (#20)

Bind every value. Identifiers can't be parameters, so check them against a fixed list. These are the escape hatches to trace, and the safe form of each:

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

- **Find:** the escape hatches above; then trace every interpolated value to where it came from.
- **Clear:** Interpolating a constant, an identifier from a fixed list, an enum, or a value already validated to a safe shape. List those as cleared rather than flagging every `sql.raw`.

## 5. Composite tenant foreign keys (#21)

RLS and query scoping control what a tenant can see; they don't stop a write from pointing at another tenant's row. A task with `tenant_id = 1` and `project_id = 99`, where project 99 belongs to tenant 2, passes a single-column foreign key. Include `tenant_id` in the key:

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

When `project_id` is nullable, a plain `ON DELETE SET NULL` on `(tenant_id, project_id)` tries to null `tenant_id` too, and fails its `NOT NULL`. On Postgres 15 and later, use `ON DELETE SET NULL (project_id)`; elsewhere, choose `RESTRICT` or `CASCADE` deliberately. The same kind of key enforces ownership by a user, as in `foreign key (session_id, user_id) references chat_sessions (id, user_id)`.

- **Find:** child tables with a `tenant_id` (or `account_id`, or `org_id`) whose foreign key to the parent leaves it out; join tables between two tenant-scoped parents with no tenant column at all. Code that filters joined rows by tenant "as defense in depth" is the usual sign.
- **Clear:** A pair kept deliberately as a snapshot, which has to survive a transfer, such as a billing record that keeps the account that paid. Rule 2's exception for snapshots covers it.

## 6. Postgres RLS (#22)

Audit this section only where the schema turns RLS on; the PostgreSQL manual's ["Row Security Policies"](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) is the reference for how policies combine and when they apply. Setting the tenant per transaction with `SET LOCAL` keeps it from leaking across pooled connections, but it isn't authenticated identity: trusted server code has to set it in each transaction, connected as a role that is neither a superuser nor `BYPASSRLS`. Then check each of these:

1. The table has `FORCE ROW LEVEL SECURITY` as well as `ENABLE`. A table's owner bypasses RLS unless `FORCE` is set, and most ORM setups connect as the owner.
2. No policy lets a row leave its tenant. A `FOR ALL` or `FOR UPDATE` policy with only `USING` applies it to new rows too, so that shape is safe. A tenant can move a row to another tenant when a `WITH CHECK` is looser than its `USING`, or when an `INSERT` or `UPDATE` policy's `WITH CHECK` doesn't test the tenant. Permissive policies combine with `OR`, so any one that passes admits the row.
3. The setting is read through `NULLIF(current_setting('app.tenant_id', true), '')`. After a transaction that ran `SET LOCAL` commits, the setting reads `''` rather than `NULL`, and `''::bigint` fails in any later query on that connection that sets no tenant.
4. Every view over an RLS table is created `WITH (security_invoker = true)` `[PG15+]`. An ordinary view runs as its owner and bypasses RLS.
5. Every `SECURITY DEFINER` helper sets `search_path = ''`, lives in a private schema, and has `EXECUTE` revoked from `PUBLIC`.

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

Under Supabase's Data API, identity comes from `(select auth.uid())` rather than `SET LOCAL`, and each policy should name its role (`to authenticated`). `FORCE` isn't the fix there: the API's roles, `anon` and `authenticated`, don't own the tables, and `service_role` bypasses RLS by design, so check which code paths use the service-role client instead.

Cover every operation the client performs. `.upsert()` is `INSERT ... ON CONFLICT DO UPDATE`, and fails on its conflict path without an `UPDATE` policy, while an `update` or `delete` that RLS filters out succeeds and changes nothing. Default privileges can grant new tables and functions in `public` to `anon` and `authenticated`, so check `pg_default_acl` and revoke what shouldn't be exposed. A `SECURITY DEFINER` function in an exposed schema can be called at `/rest/v1/rpc/<name>` unless `EXECUTE` is revoked from `public`, `anon` and `authenticated`.

- **Find:** each `.from(t)` that inserts, updates, upserts or deletes, checked against the policies on `t`.

## 7. Schema per tenant

Giving each tenant its own schema moves tenancy from `WHERE` clauses to `search_path`, and brings failures of its own. Derive the schema's name from the tenant's immutable id, never from a slug or from the request (#18, #20), and never set `search_path` from request data. A shared schema beside the tenants' schemas, holding users, billing or metadata, still needs the row-level rules in this guide. A write that spans the shared schema and a tenant's schema is one unit of work (#23), even when the two go through different pools or data sources. DDL runs once per tenant: a migration that takes a lock per schema takes as many locks as there are tenants, and catalog queries over every schema grow with the tenant count.

- **Find:** `search_path` or `SET SCHEMA` built from a request value, a schema name built from a slug, and writes that touch the shared schema and a tenant's schema through two clients.
