# Runtimes, poolers, & framework caching stack pack

*Verified: 2026-12-11 (Cloudflare Workers/Hyperdrive/D1, Vercel Functions and Fluid compute, Node serverless, Bun, PgBouncer, Next.js `'use cache'`)*

Load this pack when the repository deploys to serverless/edge runtimes, uses a connection pooler, or caches DB reads at the framework layer.

## 1. Cloudflare Workers + Hyperdrive (do NOT apply Node pool rules here)

- **Per-request client is REQUIRED:** Cloudflare Workers cannot share TCP sockets across isolated requests. Creating `new Client({ connectionString: env.HYPERDRIVE.connectionString })` or `postgres(env.HYPERDRIVE.connectionString)` inside `fetch()` (and closing it via `ctx.waitUntil(client.end())`) is the **correct** pattern. Do **not** flag it as a pool-per-request defect.
- **Prepared statements work on Hyperdrive:** Hyperdrive natively supports named prepared statements. Do **not** tell users to set `prepare: false` on Hyperdrive — disabling prepared statements adds unnecessary round-trip latency.

## 2. PgBouncer / Supabase / Neon transaction pooling

When `DATABASE_URL` routes through a transaction-mode pooler (e.g., PgBouncer `pool_mode = transaction`, Supabase port `6543`, Neon `-pooler` hostname):

- **Session state breaks or leaks:** Bare `SET app.tenant_id = ...`, session-level `SET lock_timeout`, `CREATE TEMP TABLE`, `LISTEN/NOTIFY`, and session advisory locks (`pg_advisory_lock`) persist on whichever backend connection the pooler assigns to the **next** tenant's request.
  - **Fix:** Always use `SET LOCAL` and `pg_advisory_xact_lock` inside an explicit `BEGIN ... COMMIT` transaction.
- **Prepared statements:** If the pooler does not support protocol-level prepared statements (PgBouncer < 1.21 or `max_prepared_statements = 0`), configure `prepare: false` on `postgres.js` or `?pgbouncer=true` on Prisma.
- **Migrations:** Point migration commands (`prisma migrate deploy`, Drizzle `migrate`) at the **direct** (non-pooled) connection URL so transactional locks and session settings work reliably.

## 3. Stateless HTTP drivers (Cloudflare D1, Neon HTTP)

- `@neondatabase/serverless` HTTP (`neon(...)`), Cloudflare D1, and supabase-js (PostgREST) do **not** support interactive multi-round-trip `BEGIN ... COMMIT` transactions.
- **Flag:** Sequential `await` writes assuming transactional atomicity on HTTP drivers, or calling `db.transaction(...)` where unsupported.
- **Fix:** Use `db.batch([...])` (single atomic HTTP round trip) for multi-write units that don't branch in JS, or switch to the WebSocket `Pool` driver when interactive read-then-write transactions are required.

## 4. Next.js `'use cache'` / `unstable_cache` / shared caches (`unscoped-id`)

A perfectly tenant-scoped SQL query still causes a cross-tenant data leak if a shared cache wraps it without keying on tenant/user identity:

```ts
// BAD: shared cache key omits tenantId — tenant A populates the cache, tenant B reads tenant A's rows!
const getRecentInvoices = (tenantId: string) =>
  unstable_cache(
    () => db.select().from(invoices).where(eq(invoices.tenantId, tenantId)),
    ["recent-invoices"], // missing tenantId in keyParts!
    { tags: ["invoices"] },
  )();
```

- **Clear:** A cached function whose result is a global aggregate (install counts, a public catalog) needs no tenant key.
- **Check:** Verify every `unstable_cache(fn, keyParts)`, `'use cache'` function (making sure `tenantId` is an explicit argument rather than closed-over/omitted), Redis `get/set`, or CDN-cached route handler includes `tenantId` (and user/role scope when rows are user-private) explicitly in the cache key and invalidation tags, and never caches tenant responses with `Cache-Control: public`.

## 5. Node serverless (Vercel Functions / AWS Lambda)

- **One request per instance (Lambda, classic Vercel):** a default `Pool({ max: 20 })` across 50 warm instances opens 1,000 connections and exhausts `max_connections`. Reuse a module-scope pool with a small `max`, or route through PgBouncer, Hyperdrive, or a managed pooler.
- **Many requests per instance (Vercel Fluid compute, the default for new projects):** one instance serves concurrent requests from one module-scope pool, so the risk is in-instance starvation as well as `max_connections`. Size `max` for in-instance concurrency, always set `connectionTimeoutMillis`, and call `attachDatabasePool(pool)` from `@vercel/functions` (experimental) so idle clients close before the instance suspends.
- **Prisma** sizes its pool with `connection_limit` and `pool_timeout` in the URL; `max` applies only to `pg` and `mysql2` pools.
- **Always** set `idleTimeoutMillis` and `connectionTimeoutMillis`, and keep transactions to one checkout per request (a nested checkout doubles the connections each request needs).

## 6. Long-lived servers and Bun

- **Bun and Node containers** hold a module-scope pool for the process lifetime; the Node pool rules apply unchanged. Check sub-pools per role (web, workers, cron) against the pooler's and the database's connection budgets.
- **Read replicas:** a read routed to a replica right after a write on the primary can miss it. Route read-your-writes paths (the page after a form submit, a check before a write) to the primary, and document the staleness each replica read accepts.

## 7. Background work on Vercel

- **Crons have no single-flight.** A cron whose `maxDuration` exceeds its schedule interval overlaps itself; take a lock released in `finally`, or make each entry idempotent.
- **`waitUntil` is best-effort.** Never put a consume-once write (deleting a used OAuth code, marking a token spent) in it; do that before responding.
- **Hosted queues** (QStash and the like) are the claim mechanism for background jobs: set their deduplication id and parallelism rather than assuming one delivery.

