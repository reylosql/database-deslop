# Access, Tenancy & Raw SQL

Who may read or write a row, and how the schema backs it (Rules 17–22). The application decides authorization, but every query carries it: a by-id statement without the session's scope is an access-control bug, whatever the route's middleware intended.

## Contents

1. [Authorize every id a request names (#17)](#1-authorize-every-id-a-request-names-17)
2. [Resolve tenants from immutable ids (#18)](#2-resolve-tenants-from-immutable-ids-18)
3. [Missing values must never widen a query (#19)](#3-missing-values-must-never-widen-a-query-19)
4. [Parameterized raw SQL (#20)](#4-parameterized-raw-sql-20)
5. [Composite tenant foreign keys (#21)](#5-composite-tenant-foreign-keys-21)
6. [Hardened Postgres RLS (#22)](#6-hardened-postgres-rls-22)
7. [Schema-per-tenant](#7-schema-per-tenant)

## 1. Authorize every id a request names (#17)

Every id that arrives in a request (a path parameter, a body field, a tRPC input) is attacker-controlled. Scope the statement that uses it to the session:

```ts
// Bad: any signed-in user can pass another team's credential id and team id
const credential = await prisma.credential.findFirst({
  where: { id: input.id, ...(input.teamId ? { teamId: input.teamId } : { userId: ctx.user.id }) },
});

// Good: the team id is authorized against the session before it scopes anything
if (input.teamId) await assertTeamAdmin(ctx.user.id, input.teamId);
const credential = await prisma.credential.findFirst({
  where: { id: input.id, ...(input.teamId ? { teamId: input.teamId } : { userId: ctx.user.id }) },
});
```

The same scoping in SQL, with the tenant read from the session rather than the request:

```sql
update documents
set title = $1
where id = $2
  and tenant_id = $3  -- from the session, never from the request body
returning id;
```

Shared caches leak the same way: a correctly scoped query wrapped in a cache whose key omits the tenant serves one tenant's rows to the next ([runtime/runtimes.md](runtime/runtimes.md)).

Rows keyed by a device credential (a push endpoint, an FCM token, a device key) must follow the session: move the row to the user who registers it, delete it at sign-out, and check client-side "enabled" state against the server. Otherwise the next user on a shared device receives the last user's notifications.

- **Find:** `where: { id` / `where id = $` / `.where(eq(x.id, …))` in updates and deletes; `unique (endpoint)` or `unique (token)` beside an owner column with a sign-out path that never touches it; and tenant-looking fields (`teamId`, `orgId`, `workspaceId`, `accountId`) in input schemas.
- **Clear:** An ownership check on the same id earlier in the handler (a scoped pre-read), framework middleware that authorizes that id (tRPC `.use`, a Nest guard, a route loader), and ids derived server-side from an already-authorized parent. Read the middleware before reporting.

## 2. Resolve tenants from immutable ids (#18)

Logins, slugs, and names can be renamed, transferred, and reused. A lookup by name can land on a stale row whose old owner still holds it:

```sql
-- Bad: neither name is unique, and an uninstalled account keeps its row
select r.id, r.account_id
from repos r
join accounts a on a.id = r.account_id
where r.name = $1 and a.name = $2
limit 1;

-- Good: key every id on the path to the tenant, from the identity provider's immutable ids
select r.id, r.account_id
from repos r
join accounts a on a.id = r.account_id
where r.provider_id = $1 and a.provider_id = $2;
```

Keying on the leaf alone is not enough: a transferred repository keeps its id, so a row that has not been re-homed still points at the former owner. Match the owner's immutable id too.

- **Find:** `limit 1` / `findFirst` over `name`, `login`, `slug`, `email`, or `domain`; token claims such as `repository` or `owner` used where `repository_id` / `repository_owner_id` exist.
- **Clear:** A lookup on a column with a unique constraint that the provider guarantees never reuses.

## 3. Missing values must never widen a query (#19)

An absent filter value should fail the request, not drop the predicate. Every major TypeScript query layer has a way to silently delete a `WHERE` clause:

- **Prisma** treats `undefined` as "omit this filter" unless `strictUndefinedChecks` is on, at every depth. `{ OR: [{ userId }, { parent: { teamId } }] }` with `teamId` undefined becomes `{ parent: {} }`, which matches every row that has a parent.
- **Drizzle** `.where(undefined)` drops the clause, and `and(undefined, undefined)` returns `undefined`.
- **Kysely** builders are immutable: a `.where()` whose return value is discarded never applies.
- **MikroORM** with `ignoreUndefinedInQuery: true` removes `undefined` keys at every depth, on writes too; a helper that compiles the `WHERE` and adds it only when present then updates or deletes the whole table.
- **Knex** refuses `undefined` but compiles `.where(col, null)` to `IS NULL`.
- **Home-grown guards** (an extension that rejects `undefined` in `deleteMany`) cover only the operations and depths they inspect, and only on the client that installs them.

Validate required scope inputs into non-optional values before building the query:

```ts
const teamId = z.number().parse(input.teamId); // throws instead of widening
await prisma.eventType.updateMany({ where: { teamId }, data: { hidden: true } });
```

Spreading request objects into ORM calls widens queries too: `where: req.body` accepts operator objects (`{ "apiKey": { "not": "" } }`), and `data: req.body` mass-assigns `role` or `tenantId`.

- **Find:** Optional chaining or `?:` feeding `where:`; `undefined` ternaries inside `and(...)`; `OR` arrays built from optional fields; `let q = db…; q.where(…)` without reassignment; `where: req.body` / `data: req.body`.
- **Clear:** A value the type system and runtime both guarantee is present (parsed by a schema that rejects absence).

## 4. Parameterized raw SQL (#20)

Bind every value; allowlist identifiers, which cannot be parameters:

- Prisma: `$queryRawUnsafe` / `$executeRawUnsafe`, or `Prisma.raw(input)` (use tagged `` $queryRaw`...` `` and `Prisma.sql`)
- Drizzle and Kysely: `sql.raw(...)`, Kysely `sql.lit(...)` and `sql.ref(...)` (use `` sql`...` `` and `sql.identifier`)
- Knex: `` knex.raw(`... ${x}`) `` instead of `knex.raw('... ?', [x])`
- TypeORM: `` manager.query(`... ${x}`) `` or `` .where(`email = '${x}'`) ``
- Sequelize: `` sequelize.query(`... ${x}`) `` without `replacements` or `bind`
- `postgres.js`: `` sql.unsafe(`... ${x}`) `` (use tagged `` sql`...` ``)
- `pg` / `mysql2` / `better-sqlite3`: template strings passed to `.query(...)` / `.prepare(...)`

Dynamic `ORDER BY` columns and directions go through an explicit map:

```ts
const SORTS = { created: sql`created_at`, title: sql`title` } as const;
const order = SORTS[input.sort] ?? SORTS.created;
```

- **Find:** The escape hatches above, then trace every interpolated value to its source.
- **Clear:** Interpolation of a constant, an allowlisted identifier, an enum, or a value already validated to a safe shape. Count those as cleared rather than flagging every `sql.raw`.

## 5. Composite tenant foreign keys (#21)

RLS and query scoping filter visibility; they do not stop a write from pointing at another tenant's row. A child with `tenant_id = 1` and `project_id = 99` (owned by tenant 2) passes single-column FKs unless the FK carries `tenant_id`:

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

When `project_id` is nullable, bare `ON DELETE SET NULL` on `(tenant_id, project_id)` tries to null `tenant_id` too and fails `NOT NULL`. On `[PG15+]` use `ON DELETE SET NULL (project_id)`; elsewhere use `RESTRICT` or `CASCADE` intentionally.

The same composite FK enforces per-user ownership: `foreign key (session_id, user_id) references chat_sessions (id, user_id)`.

- **Find:** Child tables carrying `tenant_id` (or `account_id`, `org_id`) plus a parent FK that omits it; junction tables between two tenant-scoped parents that carry no tenant column at all (readers filtering joined rows by tenant "as defense in depth" are the tell).
- **Clear:** A deliberate snapshot pair that must survive a transfer (a billing record keeping the account that paid), which is Rule 2's snapshot carve-out.

## 6. Hardened Postgres RLS (#22)

Audit this section only where the schema enables RLS. Transaction-local context (`SET LOCAL`) prevents pooled connection leakage, but it is not authenticated identity: a trusted server layer must set it per transaction on a non-superuser, non-`BYPASSRLS` role. Cover five holes:

1. **`FORCE ROW LEVEL SECURITY` as well as `ENABLE`:** table owners bypass RLS unless `FORCE` is set, and most ORM setups connect as the owner.
2. **Both `USING` and `WITH CHECK`**, so a tenant cannot reassign `tenant_id` to another tenant.
3. **`NULLIF(current_setting('app.tenant_id', true), '')`**: after a `SET LOCAL` transaction commits, the setting reads `''`, and `''::bigint` errors on any later context-less query on that connection.
4. **`WITH (security_invoker = true)` `[PG15+]`** on every view over an RLS table; ordinary views run as their owner and bypass RLS.
5. **Locked-down `SECURITY DEFINER` helpers**: `SET search_path = ''`, a private schema, and `REVOKE EXECUTE ... FROM PUBLIC`.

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

Bind tenant context inside each request's transaction on the non-superuser role:

```sql
begin;
select set_config('app.tenant_id', $1::text, true); -- true = transaction-local
select id, title from active_documents order by id desc limit 50;
commit;
```

- **Find:** `enable row level security`, `create policy`, `security definer`, `set_config(` / `SET app.` in migrations and request middleware.

### Supabase and PostgREST

- **Identity comes from `(select auth.uid())`**, not `SET LOCAL`; name the role in each policy (`to authenticated`).
- **`FORCE` is not the fix there:** the API roles (`anon`, `authenticated`) are not table owners, and `service_role` bypasses RLS by design. Check which code paths use the service-role client instead.
- **Cover every operation the client performs.** `.upsert()` is `INSERT ... ON CONFLICT DO UPDATE` and fails on its conflict path without an `UPDATE` policy; an `update` or `delete` that RLS filters out succeeds with zero rows.
- **Default privileges** can grant new `public` tables and functions to `anon` and `authenticated`; check `pg_default_acl` and revoke explicitly.
- **A `SECURITY DEFINER` function in an exposed schema** is callable at `/rest/v1/rpc/<name>` unless `EXECUTE` is revoked from `public`, `anon`, and `authenticated`.
- **Find:** each `.from(t).insert|update|upsert|delete` checked against the policies on `t`.

## 7. Schema-per-tenant

A schema per tenant moves tenancy from `WHERE` clauses to `search_path`, with its own failure modes:

- **Derive the schema name from the immutable tenant id**, never from a slug or request input (#18, #20), and never set `search_path` from request data.
- **A shared schema beside the tenant schemas** (users, billing, metadata) still needs this guide's row-level rules.
- **Writes that span the shared and the tenant schema are one unit of work** (#23), even when they go through different pools or data sources.
- **Per-tenant DDL fans out N times:** a migration that takes a lock per schema takes N locks, and catalog queries over every schema grow with the tenant count.

