# Runtimes, poolers, & framework caching stack pack

*Verified: 2026-12-14 (Cloudflare Workers, Hyperdrive and D1, Vercel Functions and Fluid compute, Node serverless, Bun, PgBouncer, Next.js `'use cache'`)*

Load this pack when the repository deploys to a serverless or edge runtime, connects through a pooler, or caches database reads in the framework.

## 1. Cloudflare Workers and Hyperdrive (#31)

A Worker can't share a TCP socket between requests, so the Node rule of one pool per process doesn't apply. Creating `new Client({ connectionString: env.HYPERDRIVE.connectionString })` or `postgres(env.HYPERDRIVE.connectionString)` inside `fetch()`, and closing it with `ctx.waitUntil(client.end())`, is the right pattern. Hyperdrive supports named prepared statements, and turning them off with `prepare: false` only adds round trips.

- **Clear:** A client per request inside a Worker's `fetch`, and no `prepare: false` on Hyperdrive.

## 2. Transaction poolers (#22, #31)

When `DATABASE_URL` goes through a pooler in transaction mode, such as PgBouncer with `pool_mode = transaction`, Supabase's port `6543` or a Neon `-pooler` host, session state doesn't belong to the request that set it. A bare `SET app.tenant_id = ...`, a session-level `SET lock_timeout`, `CREATE TEMP TABLE`, `LISTEN` and a session advisory lock (`pg_advisory_lock`) stay on the server connection, which the pooler hands to another tenant's request next. Use `SET LOCAL` and `pg_advisory_xact_lock` inside an explicit `BEGIN ... COMMIT`.

A pooler without support for prepared statements, PgBouncer before 1.21 or with `max_prepared_statements = 0`, needs `prepare: false` on `postgres.js` or `?pgbouncer=true` on Prisma. Point migration commands, such as `prisma migrate deploy` and Drizzle's `migrate`, at the direct connection URL, so their locks and session settings hold.

- **Find:** `SET ` without `LOCAL` in request code, `pg_advisory_lock(`, and `LISTEN` on a pooled URL.

## 3. HTTP drivers (#23)

Neon's HTTP driver (`neon(...)` from `@neondatabase/serverless`), Cloudflare D1 and supabase-js have no interactive `BEGIN ... COMMIT`. A sequence of `await`ed writes commits one at a time, and `db.transaction(...)` fails or isn't offered. Use `db.batch([...])`, one atomic request, for writes with no JavaScript decision between them, or Neon's WebSocket `Pool` when a transaction has to read and then write.

## 4. Shared caches (#17)

A query scoped to its tenant still leaks across tenants when a shared cache in front of it doesn't key on the tenant:

```ts
// The cache key omits tenantId, so tenant B is served the rows tenant A cached
const getRecentInvoices = (tenantId: string) =>
  unstable_cache(
    () => db.select().from(invoices).where(eq(invoices.tenantId, tenantId)),
    ["recent-invoices"],
    { tags: ["invoices"] },
  )();
```

Every `unstable_cache(fn, keyParts)`, `'use cache'` function, Redis `get` and `set`, and CDN-cached route needs the tenant in its key and its invalidation tags, and the user or role too where rows are private to a user. A `'use cache'` function takes `tenantId` as an argument rather than closing over it, and a tenant's response is never sent with `Cache-Control: public`.

- **Clear:** A cached global aggregate, such as an install count or a public catalog.

## 5. Node serverless (#31)

On Lambda and classic Vercel Functions, each instance serves one request at a time, so a default `Pool({ max: 20 })` across 50 warm instances opens 1,000 connections and exhausts `max_connections`. Keep a module-scope pool with a small `max`, or connect through PgBouncer, Hyperdrive or a managed pooler.

Vercel's Fluid compute, the default for new projects, serves concurrent requests from one instance and one module-scope pool, so requests in the same instance can also starve each other. Size `max` for that concurrency, always set `connectionTimeoutMillis`, and call `attachDatabasePool(pool)` from `@vercel/functions`, an experimental API, so idle clients close before the instance suspends. Prisma sizes its pool with `connection_limit` and `pool_timeout` in the URL; `max` applies to `pg` and `mysql2` pools only. Set `idleTimeoutMillis` and `connectionTimeoutMillis`, and keep each request to one checkout, since a nested checkout doubles the connections a request needs.

## 6. Long-lived servers and Bun (#31)

Bun and Node containers hold a module-scope pool for the life of the process, and the Node pool rules apply as they are. Check separate pools per role, such as web, workers and cron, against the pooler's and the database's connection limits.

## 7. Read replicas (#24)

A read sent to a replica right after a write on the primary can miss the write. Send reads that must see the user's own write, such as the page after a form submit or a check before a write, to the primary, and write down how stale each replica read may be.

## 8. Background work on Vercel (#29, #30)

A Vercel cron whose `maxDuration` is longer than its schedule's interval can overlap itself; take a lock released in `finally`, or make each entry idempotent. `waitUntil` is best-effort, so a write that must happen exactly once, such as deleting a used OAuth code or marking a token spent, happens before the response instead. Hosted queues such as QStash are the claim mechanism for background jobs; set their deduplication id and parallelism rather than assuming one delivery.
