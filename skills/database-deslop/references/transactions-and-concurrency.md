# Transactions, Concurrency & Side Effects

Transaction scope, races, retries, queues, and pools in TypeScript backends (Rules 23–31). Examples are Postgres; MySQL gap locks and SQLite's `BEGIN IMMEDIATE` are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

A race is `(confirmed)` when nothing in the code or schema prevents the interleaving. State its precondition (two concurrent requests, overlapping cron runs, a redelivered webhook), and tag it `· rare` when it needs a fault such as a lost `COMMIT` acknowledgement.

## Contents

1. [One unit of work, one transaction, one connection (#23)](#1-one-unit-of-work-one-transaction-one-connection-23)
2. [Guarded writes and state transitions (#24)](#2-guarded-writes-and-state-transitions-24)
3. [Checks inside the writing transaction (#25)](#3-checks-inside-the-writing-transaction-25)
4. [Set invariants and quotas (#26)](#4-set-invariants-and-quotas-26)
5. [Find-or-create and upserts (#27)](#5-find-or-create-and-upserts-27)
6. [Safe retries and idempotency (#28)](#6-safe-retries-and-idempotency-28)
7. [Queue claims and lease fencing (#29)](#7-queue-claims-and-lease-fencing-29)
8. [Side effects after the durable write (#30)](#8-side-effects-after-the-durable-write-30)
9. [Pools, errors, and timeouts (#31)](#9-pools-errors-and-timeouts-31)

## 1. One unit of work, one transaction, one connection (#23)

The two most frequent transaction bugs are multi-step mutations with no transaction, and a query inside the callback that uses the outer handle:

```ts
// Bad: second write runs on outer `db` outside the transaction — commits even if tx rolls back
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // BUG: uses outer db, not tx
});
```

Check every transaction boundary (Prisma `$transaction`, Drizzle `db.transaction`, Kysely `db.transaction().execute`, Knex `.transacting(trx)`, TypeORM `dataSource.transaction`, Sequelize `sequelize.transaction` after checking its CLS config, `postgres.js` `sql.begin`, `pg` `pool.connect()`, Reylo `.run(tx, ...)`) for these failure modes:

1. **Outer handle inside `tx`:** `db`, `pool`, `prisma`, or `sql` instead of `tx`. A Prisma callback that takes no parameter (`$transaction(async () => …)`) runs nothing in the transaction.
2. **Nested checkout:** a helper that opens its own transaction (a new `pool.connect()`) inside a caller's commits independently, even if the outer rolls back, and holds a second connection. Two connections per request can deadlock a small pool at saturation. Pass the caller's client down, then re-audit what the outer transaction does after the inner work: its locks are now held until the outer commit.
3. **Unawaited writes:** `items.forEach(async ...)` or unawaited promises run after `COMMIT` or `ROLLBACK`.
4. **Swallowed errors in Postgres transactions:** catching a database error inside `BEGIN ... COMMIT` without a `SAVEPOINT` leaves the transaction aborted (`25P02`) while the handler may still return 200.
5. **Driver model mismatches:** an `async` callback to `better-sqlite3`'s synchronous `db.transaction(...)` throws and auto-commits post-`await` writes; stateless HTTP drivers (D1, Neon HTTP) need `batch()`.
6. **Concurrent queries on one transaction connection:** `Promise.all([tx.query(a), tx.query(b)])` serializes implicitly or errors; await sequentially.

- **Find:** `transaction(async (tx` bodies containing `db.`, `prisma.`, `pool.`, or `.run(pool`; `$transaction(async () =>`; helpers called inside a transaction that call `transaction(` themselves; `forEach(async`.
- **Clear:** A repo-wide tripwire that throws when the outer handle is used inside a transaction (verify its coverage once). Reads on the outer handle are not atomicity bugs, but each costs a second connection.

## 2. Guarded writes and state transitions (#24)

Choose the lightest mechanism that enforces the invariant:

1. **Atomic `UPDATE` with the precondition in `WHERE`** for counters, balances, and state flips. Validate positive amounts (`$1 > 0`) so a negative debit cannot credit:

```sql
update accounts
set balance_cents = balance_cents - $1
where id = $2
  and $1 > 0
  and balance_cents >= $1
returning id, balance_cents;
```

2. **Status transitions are read-modify-write.** Cancel, confirm, and reschedule must name the allowed prior states and check the affected row count; zero rows means another request already moved it:

```ts
const { count } = await prisma.booking.updateMany({
  where: { id, status: { in: ["PENDING", "ACCEPTED"] } },
  data: { status: "CANCELLED" },
});
if (count === 0) throw new ConflictError("booking already changed");
```

3. **Optimistic locking (version column):** `WHERE id = $1 AND version = $2` with `SET version = version + 1`. TypeORM `@VersionColumn` increments on `.save()` without checking the previous version.
4. **Pessimistic locking (`SELECT ... FOR UPDATE`)** when the new value needs logic the database can't express.

Postgres defaults to `READ COMMITTED`, so a plain read followed by a write never sees a concurrent change.

**One-time credentials are state transitions too.** A reset or invite token, a backup code, or a TOTP time step must be consumed in the write that accepts it, or two concurrent requests both succeed:

```sql
update password_reset_tokens
set used_at = now()
where token_hash = $1
  and used_at is null
  and expires_at > now()
returning user_id;
```

A credential deleted in `waitUntil`, `after()`, or a background task is not consumed: two requests with the same code both mint tokens before the delete runs. Consume it first with a conditional delete and an affected-row check, then mint.

A sync that fetches an external system's full state and overwrites the local row (`syncStripeDataToDatabase`) races itself when webhooks for one customer overlap, and the older snapshot can commit last. Serialize it per key, or guard the write on the fetch time (`WHERE synced_at < $fetch_started_at`).

- **Find:** A read of `status`, `balance`, `count`, or `version` followed by a write of the same row with no `WHERE` precondition, version, or lock; `waitUntil(` or `after(` around a `.delete(` of a code or token; a token `findFirst` followed by a `delete` or `update` by id; an OTP check with no stored last-used step; a password hash read and verified outside the transaction, then overwritten by id inside it.
- **Clear:** A write whose `WHERE` already carries the precondition, and single-writer paths (a cron guarded by a lock).

## 3. Checks inside the writing transaction (#25)

A permission, lock, or existence check that runs before the transaction (or on the outer handle) leaves a window: the folder is locked, the parent deleted, or the role revoked between the check and the write. Run the check on `tx`, after taking the same lock the writers take:

```ts
await db.transaction(async (tx) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"folder:" + folderId}))`);
  await assertFolderMutable(tx, folderId); // the helper takes tx, not the global db
  await tx.update(workflows).set({ folderId }).where(eq(workflows.id, id));
});
```

A tripwire that forbids the outer handle inside transactions tends to push checks **above** the transaction. Give check helpers an executor parameter instead.

- **Find:** Guard helpers (`assert*`, `check*`, `can*`, `ensure*`, `*Allowed`, `*Blocked`, `*Reason`) whose result decides a write, called before `transaction(` or on the global client inside it. Auth-library hooks (`databaseHooks.session.create.before`, an Auth.js `signIn` callback) that check a flag an admin path changes under a lock, and session revocation that runs on lock but not on unlock.
- **Clear:** A check backed by a constraint the write itself would violate (an FK to a deleted parent fails anyway). A guard whose inputs only ever move from refused to allowed (forward-only statuses, an exception never revoked) has no harmful window; verify every writer of those inputs and name them.

## 4. Set invariants and quotas (#26)

"No overlapping bookings", "at most N per day", "20 emails per hour": a count followed by an insert has no row to lock, so two requests both count N−1 and both insert. Three fixes, lightest first:

1. **An exclusion constraint `[PG]`** for overlapping ranges ([modeling-and-primitives.md](modeling-and-primitives.md#8-database-primitives-over-orm-hooks-10)).
2. **A transaction-scoped advisory lock** on the scope's key, taken before the count:

```sql
begin;
select pg_advisory_xact_lock(hashtext('inbox:' || $1));
select count(*) from inbox_tasks where workspace_id = $1 and created_at > now() - interval '1 hour';
-- insert only if under the cap
commit;
```

3. **A counter row** updated with the cap in `WHERE` (`update quotas set used = used + 1 where scope = $1 and used < $2 returning used`).

`pg_advisory_xact_lock` releases at commit and works behind transaction poolers; session `pg_advisory_lock` does not ([runtime/runtimes.md](runtime/runtimes.md)).

Under MySQL's default `REPEATABLE READ`, a count after your own insert does not see a concurrent uncommitted insert, so insert-then-count does not hold a cap either; lock the parent row first ([dialect/mysql.md](dialect/mysql.md)).

A Redis or cache lock (Redlock, `SET NX PX`) is not a fence: if it expires mid-work, the holder keeps writing. Back the invariant it serializes with a constraint or a unique idempotency key, or check a fencing token in the write.

- **Find:** `count(` or `.length` compared with a limit, followed by an insert, outside a lock; insert then `count` in one MySQL transaction.

## 5. Find-or-create and upserts (#27)

Every `findOrCreate`, `connectOrCreate`, `upsert`, and check-then-insert dedupe needs a real `UNIQUE` constraint behind it; without one, two concurrent first requests both insert.

- **Match the conflict target exactly.** `ON CONFLICT` must name a unique constraint or index, including its partial predicate or expression, or Postgres raises `42P10`.
- **Handle empty results.** `ON CONFLICT DO NOTHING RETURNING` returns zero rows on conflict; re-select or use `DO UPDATE`.
- **Catch unique violations outside the transaction**, or use `ON CONFLICT` or a `SAVEPOINT`: on Postgres, a caught `23505` inside a live transaction still aborts it.
- **Never `INSERT OR REPLACE` (SQLite) or `REPLACE INTO` (MySQL) on parent tables with cascading children**: they delete and reinsert, firing `ON DELETE CASCADE`.
- **Joining `RETURNING` rows back to their source** on a key the source does not hold uniquely multiplies them, so a deduped claim is processed twice. Make the source `distinct` on the conflict key.

```sql
-- Postgres: one round trip; returns only newly inserted rows
insert into webhook_events (workspace_id, message_id, payload)
values ($1, $2, $3)
on conflict (workspace_id, message_id) do nothing
returning id;
```

- **Find:** a retry or dedupe keyed on a unique violation whose insert is `INSERT OR REPLACE`, `REPLACE INTO`, or an ORM `save` that upserts (the conflict deletes the other row instead of raising), or whose unique constraint some supported adapter or dialect doesn't declare; `findFirst` / `select … limit 1` followed by `create` / `insert` into the same table; then check the schema **and** the migrations for a unique index on those columns (partial indexes often exist only in SQL).
- **Clear:** A plain index is not a unique index; a unique index that exists only in a raw-SQL migration is.

## 6. Safe retries and idempotency (#28)

Retry the **whole transaction**, never one statement mid-transaction, with bounded backoff and jitter. Which failures are safe to retry depends on whether the transaction can have committed:

| Failure | Retry? |
| --- | --- |
| `40001` serialization failure, `40P01` deadlock (Postgres), `1213` (MySQL) | Yes: rolled back |
| Connection lost before `COMMIT` was sent (a stale pooled socket at `BEGIN`, a drop mid-statement) | Yes: nothing committed |
| Connection lost **during** `COMMIT` | Only behind an idempotency key: it may have committed |
| `23505`, `23503`, `23514` integrity violations | No |

A generic retry wrapper (`p-retry`, a retry-on-any-error helper) around a transaction reruns one that may already have committed. Generate the row id or idempotency key **before** the retry loop and insert it with `ON CONFLICT DO NOTHING`, so a rerun finds the first attempt.

**Commit the effect and its idempotency record together.** An idempotency service that claims a key, runs the effect, then stores the result in a separate statement double-applies when the store fails (and the key is released for retry) or the process dies before it (and the lease expires). The same database is not the same transaction:

```ts
await db.transaction(async (tx) => {
  const [claimed] = await tx.insert(idempotencyKeys)
    .values({ key: `credit:${invoice.id}` })
    .onConflictDoNothing()
    .returning();
  if (!claimed) return; // already applied
  await addCredits(tx, accountId, amount); // the effect runs on tx
});
```

**Lock multiple rows in a fixed key order** (`ORDER BY id FOR UPDATE`) so opposing transfers cannot deadlock. The same holds for app-level lock managers (Redis locks, advisory-lock helpers): acquire a multi-key set in sorted order or atomically, never in parallel, and release every key taken on **every** failure path. An advisory-lock helper that holds its lock in one transaction while the critical section runs on other connections needs `waiters + 2` connections, so a hot key can exhaust the pool.

- **Find:** Retry wrappers around transactions and their error predicates; idempotency helpers whose "store result" runs after the effect's own commit.

## 7. Queue claims and lease fencing (#29)

Claim a job in one statement, with a lease so a crashed worker's job can be reclaimed:

```sql
-- Postgres: atomic claim of queued or lease-expired jobs in one statement
with next_job as (
  select id
  from jobs
  where (status = 'queued' and run_at <= now())
     or (status = 'running' and locked_until <= now())
  order by run_at, id
  for update skip locked
  limit 1
)
update jobs j
set
  status = 'running',
  started_at = now(),
  locked_until = now() + interval '5 minutes',
  attempts = attempts + 1
from next_job
where j.id = next_job.id
returning j.id, j.kind, j.payload, j.idempotency_key, j.attempts;
```

A reclaimed job can still be running on its first worker. Fence every completion, reschedule, and release on the claim it was handed:

```sql
update jobs
set status = 'done', finished_at = now()
where id = $1
  and status = 'running'
  and attempts = $2; -- the attempts value returned by the claim
```

Zero rows updated means the lease was lost: do not write, and treat the side effects as already handed to the new worker. Handlers must be idempotent, because a reclaimed job runs at least once more. Say what happens to the work the losing writer held: a client that discards unsynced edits when a generation or lease check rejects it loses user data (offline-first and CRDT clients).

A completion that only deletes the row or marks it done needs no fence when any holder finishing means the work ran (at-least-once jobs with idempotent handlers). Fence completions that reschedule, release, or record a result.

Deleting or marking a job done **before** its work succeeds loses it on failure. Mark it after, or move it to a retry state.

The same claim is owed outside SQL queues. Redis streams need a consumer group with `XACK` rather than `XRANGE` then `XDEL`. A cron that can run longer than its schedule interval overlaps itself, so it needs a single-flight lock released in `finally`, or per-entry idempotency. Hosted queues (QStash and the like) need their deduplication id and parallelism set.

- **Find:** A dedupe or claim row inserted before the send with no lease or reclaim, which makes delivery at most once (a run killed by the platform's duration limit loses its claimed slots); `select … where status = 'pending'` followed by a separate update; `update jobs set status = … where id = $1` with no claim predicate; lease TTLs shorter than the handler's worst case; crons with no overlap guard that both scan the same rows; an `ON DELETE SET NULL` or `CASCADE` from another table onto a column a claim, lease, or reset predicate reads; a table-backed lock whose expiry column no acquire path compares with `now()`; a fencing token (generation, epoch) bumped by a background job while a client may be offline.

## 8. Side effects after the durable write (#30)

Never call Stripe, email, LLM, or HTTP APIs inside `BEGIN ... COMMIT`: the call holds a connection and its locks for its full latency, and a rollback cannot unsend it. Never emit a webhook or email **before** the write it announces commits, with or without a transaction:

```ts
// Bad: the webhook fires even if the cancel update fails or races
await sendCancelWebhooks(booking);
await prisma.booking.update({ where: { id }, data: { status: "CANCELLED" } });
```

Fixes, smallest first: call after `COMMIT` with an idempotency key; schedule post-commit work (Next.js `after()`, a job enqueue) only once the transaction has committed; use a Transactional Outbox with lease recovery when crash safety matters.

Compensating writes that restore a whole-row snapshot after a failed external call are lost-update hazards; restore with a version predicate.

**Derived state is a side effect.** Permission rules, entitlement caches, and search indexes rebuilt by a job after commit serve the old state until the job runs, and a lost enqueue leaves them stale for good. Enqueue through an outbox row written in the same transaction or reconcile periodically, and for authorization also check the source row at read time.

**Mark a webhook's object done only after the effect it gates.** An invoice marked `completed` before the domain it pays for is provisioned makes the provider's retry skip the work. Claim with a guarded update, run the effect, then mark done.

- **Find:** `fetch(`, `stripe.`, `resend.`, `openai.`, `sendEmail`, webhook senders inside `transaction(` bodies or before the state-changing write; `after(` or enqueue calls inside a transaction; an enqueue of a permission or index rebuild after an update to a visibility, role, or sharing column; an ORM `edit` or `save` of a shared parent row (a tier, plan, workspace, or product) inside a per-user transaction, especially next to an external call, which serializes every user of that parent.
- **Clear:** A row or advisory lock held across **one bounded** external call as a single-flight mutex: rotating OAuth refresh tokens (two concurrent refreshes invalidate each other) or reconciling against an external system's current state. Require a timeout on the call and a re-check after acquiring the lock; moving such a call after commit breaks it.

## 9. Pools, errors, and timeouts (#31)

- **One shared pool or client per process.** Flag a new `Pool`, `PrismaClient`, `DataSource`, or `Knex` per request, and cache the dev singleton on `globalThis` under HMR. Cloudflare Workers are the exception: they need a per-request client inside `fetch` ([runtime/runtimes.md](runtime/runtimes.md)).
- **Attach `'error'` listeners, release in `finally`, and validate TLS.** An unhandled pool `'error'` crashes Node (`pg`), a missed `client.release()` drains the pool, and `ssl: { rejectUnauthorized: false }` disables certificate validation.
- **Configure transaction-mode poolers.** Named prepared statements collide behind PgBouncer unless 1.21+ sets `max_prepared_statements` or the driver sets `prepare: false`; Hyperdrive supports them natively.
- **Set explicit timeouts:** a connection-acquire timeout (`connectionTimeoutMillis`), `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` on Postgres; `max_execution_time` on MySQL. Per-transaction `SET LOCAL` / `set_config(..., true)` counts, and works behind poolers.
- **Stream large exports** with cursors (`pg-cursor`, `pg-query-stream`, `mysql2` `.stream()`) instead of buffering rows in memory.

- **Find:** `new Pool(`, `new PrismaClient(`, `postgres(` construction sites; `pool.connect()` without `finally`; `rejectUnauthorized: false`.
