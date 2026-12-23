# Runtimes, poolers, and caching stack pack

*Verified: 2026-12-14 (Cloudflare Workers, Hyperdrive, and D1; Vercel Functions and Fluid compute; Node serverless, Bun, PgBouncer, and Next.js `'use cache'`)*

Connection pooling, HTTP drivers, shared caches, and serverless checks across edge and Node runtimes.

## Cloudflare Workers and Hyperdrive (#28)

Workers cannot share TCP sockets across requests, so the one-pool-per-process rule does not apply. Create a client inside `fetch()` and close it via `ctx.waitUntil()`:

```ts
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const client = new Client({
      connectionString: env.HYPERDRIVE.connectionString,
    });
    await client.connect();
    try {
      const { rows } = await client.query(
        "select id from users limit 20",
      );
      return Response.json(rows);
    } finally {
      ctx.waitUntil(client.end());
    }
  },
};
```

Hyperdrive supports named prepared statements natively, so setting `prepare: false` only adds round trips.

- **Clear:** A client per request inside `fetch()`, and omitting `prepare: false` on Hyperdrive.

## Transaction poolers (#20, #28)

Behind a transaction-mode pooler (PgBouncer with `pool_mode = transaction`, Supabase on port `6543`, or Neon `-pooler` hosts), session state outlives the request that set it:

- **Leaked session state:** Bare `SET app.tenant_id`, session `SET lock_timeout`, `CREATE TEMP TABLE`, `LISTEN`, and `pg_advisory_lock` remain on the backend connection when handed to another tenant. Use `SET LOCAL` and `pg_advisory_xact_lock` inside `BEGIN ... COMMIT`.
- **Prepared statements:** Poolers without prepared-statement support (PgBouncer before 1.21, or `max_prepared_statements = 0`) need `prepare: false` in `postgres.js` or `?pgbouncer=true` in Prisma.
- **Migrations:** Point `prisma migrate deploy` and Drizzle `migrate()` at the direct connection URL so locks and session settings hold.
- **Find:** `SET ` without `LOCAL` in request code, `pg_advisory_lock(`, and `LISTEN` on a pooled URL.

## HTTP drivers (#21)

HTTP-only drivers lack interactive transactions, so sequential `await`ed writes commit one at a time:

- **Affected drivers:** Neon's HTTP driver (`neon(...)` from `@neondatabase/serverless`), Cloudflare D1, and `supabase-js`.
- **Safe alternatives:** Group atomic writes with `db.batch([...])` when no JS logic sits between statements, or use Neon's WebSocket `Pool` for read-then-write transactions.

## Shared caches (#16)

A properly scoped query still leaks across tenants if a shared cache omits the tenant from its key:

```ts
// Cache key omits tenantId, serving tenant A's rows to tenant B
const getRecentInvoices = (tenantId: string) =>
  unstable_cache(
    () =>
      db
        .select()
        .from(invoices)
        .where(eq(invoices.tenantId, tenantId)),
    ["recent-invoices"],
    { tags: ["invoices"] },
  )();
```

- **Keys and tags:** Include the tenant (and user or role for private rows) in both cache keys and invalidation tags across `unstable_cache`, `'use cache'`, Redis, and CDN-cached routes.
- **`'use cache'` arguments:** Pass `tenantId` as a function parameter rather than closing over it.
- **HTTP headers:** Never return tenant-scoped responses with `Cache-Control: public`.
- **Clear:** Cached global data such as an install count or public catalog.

## Node serverless (#28)

Size pools for how the serverless platform handles concurrency:

- **Lambda and classic Vercel Functions:** Each instance serves one request at a time, so `Pool({ max: 20 })` across 50 warm instances opens 1,000 connections. Keep a small module-scope `max` or connect through a pooler.
- **Vercel Fluid compute:** Default for new projects; one instance runs concurrent requests against one module-scope pool. Size `max` for that concurrency and call the experimental `attachDatabasePool(pool)` from `@vercel/functions` so idle clients close before suspension.
- **Timeouts and checkouts:** Set `idleTimeoutMillis` and `connectionTimeoutMillis`, keep each request to one checkout (nested checkouts double connection demand), and configure Prisma via `connection_limit` and `pool_timeout` in the URL (`max` applies to `pg` and `mysql2` only).

## Long-lived servers and Bun (#28)

Bun and Node containers keep one module-scope pool for the life of the process, following the standard Node pool rules. When web, worker, and cron processes run separate pools, check their sum against the pooler's and database's connection limits.

## Read replicas (#22)

A replica read right after a primary write can miss the write. Route reads that must observe the user's own write — post-submit pages and pre-write checks — to the primary, and document acceptable staleness for every replica read.

## Background work on Vercel (#26, #27)

Check cron overlaps, `waitUntil` durability, and hosted queue settings:

- **Cron overlaps:** A cron whose `maxDuration` exceeds its schedule interval can overlap itself; guard it with a lock released in `finally` or make each item idempotent.
- **`waitUntil` is best-effort:** Never put exactly-once writes (like deleting a spent OAuth code or marking a token used) inside `waitUntil`; execute them before sending the response.
- **Hosted queues:** Configure deduplication ids and parallelism on QStash and similar queues rather than assuming exactly-once delivery.
