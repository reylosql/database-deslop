# Runtimes, poolers and caching stack pack

*Verified: 2026-12-14 (Cloudflare Workers, Hyperdrive and D1, Vercel Functions and Fluid compute, Node serverless, Bun, PgBouncer, Next.js `'use cache'`)*

Load this pack when the repository deploys to a serverless or edge runtime, connects through a pooler, or caches database reads in the framework.

## 1. Cloudflare Workers and Hyperdrive (#31)

A Worker cannot share a TCP socket between requests. The Node rule of one pool per process does not apply. Create `new Client({ connectionString: env.HYPERDRIVE.connectionString })` or `postgres(env.HYPERDRIVE.connectionString)` inside `fetch()`, and close it with `ctx.waitUntil(client.end())`. Hyperdrive supports named prepared statements, so `prepare: false` only adds round trips.

- **Clear:** A client per request inside a Worker's `fetch`, and no `prepare: false` on Hyperdrive.

## 2. Transaction poolers (#22, #31)

When `DATABASE_URL` routes through a pooler in transaction mode, session state no longer belongs to the request that set it. Common examples are PgBouncer with `pool_mode = transaction`, Supabase on port `6543`, and Neon `-pooler` hosts. A bare `SET app.tenant_id = ...`, a session-level `SET lock_timeout`, `CREATE TEMP TABLE`, `LISTEN`, or a session advisory lock (`pg_advisory_lock`) remains on the server connection when the pooler hands it to another tenant's request. Use `SET LOCAL` and `pg_advisory_xact_lock` inside an explicit `BEGIN ... COMMIT` instead.

Poolers without prepared-statement support (PgBouncer before 1.21, or any setup with `max_prepared_statements = 0`) require `prepare: false` on `postgres.js` or `?pgbouncer=true` on Prisma.

Point migration commands such as `prisma migrate deploy` and Drizzle's `migrate` at the direct connection URL so their locks and session settings hold.

- **Find:** `SET ` without `LOCAL` in request code, `pg_advisory_lock(`, and `LISTEN` on a pooled URL.

## 3. HTTP drivers (#23)

Neon's HTTP driver (`neon(...)` from `@neondatabase/serverless`), Cloudflare D1, and supabase-js have no interactive `BEGIN ... COMMIT`. Sequential `await`ed writes commit one at a time, and `db.transaction(...)` fails or is not offered. Use `db.batch([...])` as one atomic request when no JavaScript decision sits between writes. When a transaction must read and then write, use Neon's WebSocket `Pool`.

## 4. Shared caches (#17)

A tenant-scoped query still leaks across tenants if a shared cache omits the tenant from its key:

```ts
// The cache key omits tenantId, so tenant B is served the rows tenant A cached
const getRecentInvoices = (tenantId: string) =>
  unstable_cache(
    () => db.select().from(invoices).where(eq(invoices.tenantId, tenantId)),
    ["recent-invoices"],
    { tags: ["invoices"] },
  )();
```

Include the tenant in both the cache key and the invalidation tags for `unstable_cache(fn, keyParts)`, `'use cache'` functions, Redis `get` and `set`, and CDN-cached routes. Where rows are private to a user, include the user or role as well. Pass `tenantId` as an argument to a `'use cache'` function rather than closing over it. Don't send a tenant's response with `Cache-Control: public`, which lets shared caches serve it across tenants.

- **Clear:** A cached global aggregate, such as an install count or a public catalog.

## 5. Node serverless (#31)

On Lambda and classic Vercel Functions, each instance serves one request at a time. A default `Pool({ max: 20 })` across 50 warm instances opens 1,000 connections and exhausts `max_connections`. Keep a module-scope pool with a small `max`, or connect through PgBouncer, Hyperdrive, or a managed pooler.

Vercel's Fluid compute is the default for new projects. One instance serves concurrent requests from a single module-scope pool, so requests in the same instance can starve each other too. Size `max` for that concurrency. Call the experimental `attachDatabasePool(pool)` API from `@vercel/functions` so idle clients close before the instance suspends.

On either model, set `idleTimeoutMillis` and `connectionTimeoutMillis`. Keep each request to one checkout, since a nested checkout doubles the connections a request needs. Prisma sizes its pool with `connection_limit` and `pool_timeout` in the URL; `max` applies to `pg` and `mysql2` pools only.

## 6. Long-lived servers and Bun (#31)

Bun and Node containers hold a module-scope pool for the life of the process. The Node pool rules apply as they are. When an app uses separate pools per role, such as web, workers, and cron, check them against the pooler's and the database's connection limits.

## 7. Read replicas (#24)

A read sent to a replica right after a write on the primary can miss the write. Route reads that must see the user's own write to the primary, including the page loaded after a form submit and any check before a write. Write down how stale each replica read may be.

## 8. Background work on Vercel (#29, #30)

A Vercel cron whose `maxDuration` is longer than its schedule's interval can overlap itself. Take a lock released in `finally`, or make processing each entry idempotent.

Because `waitUntil` is best-effort, don't put writes that must happen exactly once inside it. For example, delete a used OAuth code or mark a token spent before sending the response.

QStash and other hosted queues act as the claim mechanism for background jobs. Set their deduplication id and parallelism rather than assuming one delivery.
