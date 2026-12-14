# Transactions, Concurrency & Side Effects

Most concurrency bugs in web backends come from two requests, each correct on its own, running at the same moment. The examples below use Postgres; MySQL's gap locks and SQLite's `BEGIN IMMEDIATE` are covered in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

## Contents

1. [Transaction scope (#23)](#1-transaction-scope-23)
2. [Guarded writes (#24)](#2-guarded-writes-24)
3. [Checks inside the transaction (#25)](#3-checks-inside-the-transaction-25)
4. [Set invariants and quotas (#26)](#4-set-invariants-and-quotas-26)
5. [Find-or-create and upserts (#27)](#5-find-or-create-and-upserts-27)
6. [Retries and idempotency (#28)](#6-retries-and-idempotency-28)
7. [Queue claims and leases (#29)](#7-queue-claims-and-leases-29)
8. [Side effects (#30)](#8-side-effects-30)
9. [Pools, errors and timeouts (#31)](#9-pools-errors-and-timeouts-31)

## 1. Transaction scope (#23)

A transaction covers only the queries that run on its handle. A write issued on the outer `db` commits on its own, even if the surrounding transaction rolls back:

```ts
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // the outer db, so this commits even if tx rolls back
});
```

A Prisma `$transaction(async () => ...)` callback with no `tx` parameter isn't a transaction at all; every query inside it still runs on the outer `prisma` client and commits on its own. A scheduling app ran into this when it wrapped a multi-step cleanup, including payment and email calls, in a no-argument `prisma.$transaction(async () => ...)` callback. Every write committed immediately, and when the 5-second interactive-transaction timeout fired, it threw after the writes had already landed.

Each ORM and driver pack documents how that stack opens a transaction. Check transaction code for these mistakes:

1. A query run on `db`, `pool`, `prisma`, or `sql` instead of the transaction handle.
2. A helper that opens its own transaction while its caller is already in one. That inner transaction commits independently even if the caller rolls back, and it checks out a second connection; at saturation, needing two connections per request can deadlock a small pool. Pass the caller's client down instead, but re-read what the caller does after the helper returns, because any locks the helper takes will now stay held until the caller commits.
3. Writes inside `items.forEach(async ...)`, or any other unawaited promise, which end up running after `COMMIT` or `ROLLBACK`.
4. A database error caught inside a Postgres transaction without a `SAVEPOINT`. Postgres marks the transaction aborted (`25P02`) and fails every later statement, though a handler that catches the error may still return 200.
5. An `async` callback passed to `better-sqlite3`'s synchronous `db.transaction(...)`. It throws and rolls back what ran before the first `await`, but everything after the `await` runs outside any transaction, with each statement committing on its own.
6. A sequence of writes over an HTTP driver with no persistent session, like D1 or Neon's HTTP driver. Those drivers don't support interactive transactions; group atomic writes with `batch()` instead.
7. Calling `Promise.all([tx.query(a), tx.query(b)])` on a single transaction connection, which either errors or runs the queries one after another anyway. Await them in turn.

- **Find:**
  - `transaction(async (tx` bodies that contain `db.`, `prisma.`, `pool.`, or `.run(pool`
  - `$transaction(async () =>`
  - helpers called inside a transaction that call `transaction(` themselves
  - `forEach(async`
- **Clear:** A tripwire that throws whenever the outer handle is used inside a transaction; verify its coverage once. A read on the outer handle isn't an atomicity bug, though each one costs a second connection.

## 2. Guarded writes (#24)

Under Postgres's default `READ COMMITTED` isolation, a value read with a plain `SELECT` can change before the `UPDATE` executes, and Postgres won't recheck what the application saw. Only a condition in the `UPDATE`'s own `WHERE` clause is re-evaluated against the latest version of the row ([PostgreSQL manual, §13.2.1](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED)). Put the precondition directly in the write, using the lightest mechanism that fits.

For counters, balances, and other single-row changes, put the precondition in the `UPDATE` and require a positive amount so a negative debit can't turn into a credit:

```sql
update accounts
set balance_cents = balance_cents - $1
where id = $2
  and $1 > 0
  and balance_cents >= $1
returning id, balance_cents;
```

Status transitions (cancelling, confirming, or rescheduling) should list the allowed starting states in the `WHERE` clause and check how many rows changed. Zero rows updated means another request moved the row first:

```ts
const { count } = await prisma.booking.updateMany({
  where: { id, status: { in: ["PENDING", "ACCEPTED"] } },
  data: { status: "CANCELLED" },
});
if (count === 0) throw new ConflictError("booking already changed");
```

When an ORM reads an entire row and writes it back, guard the save with a version column (`WHERE id = $1 AND version = $2`, alongside `SET version = version + 1`). TypeORM's `@VersionColumn` doesn't give you this on its own, though: `.save()` increments the version without checking the old value. If computing the new value depends on logic SQL can't express, lock the row beforehand with `SELECT ... FOR UPDATE` instead.

One-time credentials let two requests with the same code both succeed unless the write itself checks that the credential is still unused. That applies to password-reset tokens, invite tokens, backup codes, and TOTP time steps. Mark the token used conditionally and require a row back:

```sql
update password_reset_tokens
set used_at = now()
where token_hash = $1
  and used_at is null
  and expires_at > now()
returning user_id;
```

Deleting a code inside `waitUntil`, `after()`, or a background task leaves it reusable long enough for concurrent requests to mint tokens before the delete runs. Consume the code first with a conditional delete and a row-count check, then mint afterwards.

A sync job that fetches an external system's whole state and overwrites the local row can race itself. For example, a Stripe checkout sends several webhooks within milliseconds. If sync A reads Stripe before the change and sync B reads after it, B can commit first, and A then commits its older snapshot over B's row, dropping a paying customer back to the free plan until the next webhook arrives. Run one sync per customer at a time, or guard the write on when the fetch started (`WHERE synced_at < $fetch_started_at`).

- **Find:**
  - a read of `status`, `balance`, `count`, or `version`, then a write of the same row with no precondition, version, or lock
  - `waitUntil(` or `after(` around the `.delete(` of a code or token
  - a token's `findFirst`, then a `delete` or `update` by id
  - a one-time-password check that stores no last-used step
  - a password hash read and verified outside the transaction, then overwritten by id inside it
- **Clear:** A write whose `WHERE` already carries the precondition, and a path with only one writer, like a cron that holds a lock.

## 3. Checks inside the transaction (#25)

If a permission, lock, or existence check runs before the transaction begins, or runs on the outer handle inside it, the state it checked can change before the write lands. Another request might lock the folder, delete the parent row, or revoke the role in the meantime. Acquire the lock that writers use first, then run the check on the transaction handle:

```ts
await db.transaction(async (tx) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"folder:" + folderId}))`);
  await assertFolderMutable(tx, folderId); // the helper takes tx, not the global db
  await tx.update(workflows).set({ folderId }).where(eq(workflows.id, id));
});
```

Every path that modifies the guarded state has to take the same lock. In an e-commerce engine, the code that recorded a promotion's use locked the promotion row `FOR UPDATE` and re-read it before writing, but the path that reverted a use when a payment was declined took no lock. It read `used`, computed `used - 1` in JavaScript, and wrote the absolute value back. When a revert raced a checkout, it could overwrite the checkout's increment, leaving the count behind and letting the promotion be used past its limit.

A tripwire that forbids the outer handle inside transactions often pushes checks above the transaction, where they stop protecting the write. Give each check helper a parameter for the transaction handle instead.

- **Find:**
  - check helpers whose result decides a write (`assert*`, `check*`, `can*`, `ensure*`, `*Allowed`, `*Blocked`, `*Reason`), called before `transaction(` or on the global client inside it
  - auth-library hooks, such as Better Auth's `databaseHooks.session.create.before` or an Auth.js `signIn` callback, that check a flag an admin path changes inside a transaction
  - session revocation that runs when an admin deactivates an account, but not when it is reactivated
- **Clear:** A check backed by a constraint the write itself would violate, like a foreign key to a deleted parent. A check whose inputs only ever move from refused to allowed (for example, statuses that only advance or an exception that is never revoked) has no harmful window. Check every writer of those inputs to confirm it, and name them.

## 4. Set invariants and quotas (#26)

Rules like "no overlapping bookings", "at most N per day", or "20 emails an hour" have no single row to lock. If you count and then insert, two concurrent requests can both see N−1 and both insert.

On Postgres, an exclusion constraint handles overlapping ranges ([modeling-and-primitives.md](modeling-and-primitives.md#8-database-primitives-10)). For a count cap, take a transaction-scoped advisory lock on the scope's key before running the count:

```sql
begin;
select pg_advisory_xact_lock(hashtext('inbox:' || $1));
select count(*) from inbox_tasks where workspace_id = $1 and created_at > now() - interval '1 hour';
-- insert only if under the cap
commit;
```

Alternatively, keep a counter row and put the cap in its `UPDATE`: `update quotas set used = used + 1 where scope = $1 and used < $2 returning used`.

The advisory-lock approach relies on `READ COMMITTED`, Postgres's default. Under `REPEATABLE READ`, the lock call takes the snapshot before the lock is granted, so the count misses whatever the previous holder inserted; use a counter row there. Unlike the session-level `pg_advisory_lock`, `pg_advisory_xact_lock` is released at commit and works behind a transaction pooler ([runtime/runtimes.md](runtime/runtimes.md)).

On MySQL, inserting a row first and counting afterwards inside a transaction still won't hold a cap, because under the default `REPEATABLE READ` isolation the count can't see another transaction's uncommitted insert. In a link-management app that enforced a seat limit this way, two invitees accepting at once with one seat left each counted only their own insert, and both committed. Lock the parent row first instead ([dialect/mysql.md](dialect/mysql.md)).

A lock in Redis or another cache, whether Redlock or `SET NX PX`, doesn't protect a database write on its own. If the lock expires while its holder is still working, the holder keeps writing without knowing it lost the lock ([Kleppmann, "How to do distributed locking"](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)). Back whatever it serializes with a constraint or a unique idempotency key, or check a fencing token in the write.

- **Find:** `count(` or `.length` compared with a limit, followed by an insert, with no lock; an insert followed by a `count` in one MySQL transaction.
- **Clear:** A rule an exclusion constraint or unique index already enforces, and a cap held by a counter row's `UPDATE ... WHERE used < cap`.

## 5. Find-or-create and upserts (#27)

Every `findOrCreate`, `connectOrCreate`, `upsert`, and check-then-insert dedupe needs a `UNIQUE` constraint behind it, or two concurrent first requests will both insert. For example, an inbox that turned incoming emails into agent tasks checked whether a task already existed for an email's message id before inserting one. The message id had only a plain index, though, so two overlapping deliveries of the same email both passed the check and both started the agent.

On Postgres, insert against the unique constraint in one round trip so only the winning insert returns a row:

```sql
-- Postgres: one round trip, returning only a newly inserted row
insert into webhook_events (workspace_id, message_id, payload)
values ($1, $2, $3)
on conflict (workspace_id, message_id) do nothing
returning id;
```

The `ON CONFLICT` target must name a unique constraint or index exactly, including any partial predicate or expression, or Postgres raises `42P10`. When a conflict occurs, `DO NOTHING RETURNING` returns no row, so callers that need the existing row have to re-select it or use `DO UPDATE`.

If you handle duplicates by catching a unique violation (`23505`) instead of using `ON CONFLICT`, catch it outside the transaction or wrap the insert in a `SAVEPOINT`. On Postgres, catching `23505` inside a transaction still leaves the transaction aborted.

SQLite's `INSERT OR REPLACE` and MySQL's `REPLACE INTO` delete the conflicting row and insert a new one. On a parent table, that delete fires `ON DELETE CASCADE` on its children. Even without cascades, neither statement raises an error on conflict, which breaks any retry loop that expects a unique violation.

When an `INSERT ... RETURNING` is joined back to its source to see what was inserted, join on a key that is unique in the source, or make the source `DISTINCT ON` the conflict key first. Otherwise each inserted row matches several source rows, and work that was just deduplicated gets done twice.

- **Find:**
  - `findFirst` or `select … limit 1` followed by a `create` or `insert` into the same table; then check both the schema and the migrations for a unique index on those columns, since partial indexes often exist only in SQL
  - a retry or dedupe that relies on a unique violation, where the insert is `INSERT OR REPLACE`, `REPLACE INTO`, or an ORM `save` that upserts, or where some supported adapter or dialect doesn't declare the unique constraint
- **Clear:** A unique index that exists only in a raw-SQL migration counts. A plain index doesn't.

## 6. Retries and idempotency (#28)

Retry the whole transaction with bounded backoff and jitter rather than a single statement inside it, because a retryable error aborts or rolls back the entire transaction. Whether an error is safe to retry depends on whether the transaction might already have committed:

| Failure | Retry? |
| --- | --- |
| `40001` serialization failure, `40P01` deadlock (Postgres), `1213` (MySQL) | Yes: it was rolled back |
| Connection lost before `COMMIT` was sent, such as a stale pooled socket at `BEGIN` | Yes: nothing committed |
| Connection lost during `COMMIT` | Only behind an idempotency key: it may have committed |
| `23505`, `23503`, `23514` integrity violations | No |

A generic retry helper around a transaction, like `p-retry` or any wrapper that retries on all errors, will rerun transactions that may already have committed. Generate the row id or idempotency key before entering the retry loop and insert it with `ON CONFLICT DO NOTHING` so that any retry finds the first attempt.

Writing an idempotency record to the same database isn't enough on its own; it has to commit in the same transaction as the effect ([Brandur Leach, "Implementing Stripe-like Idempotency Keys in Postgres"](https://brandur.org/idempotency-keys)). For example, a credit-purchase webhook committed the credit and then stored the idempotency key's result in a separate statement. When that store failed, the handler's failure path deleted the key, so the payment provider's redelivery found no key and credited the purchase again. A service that claims a key with a lease and dies before storing the result runs into the same double-apply once the lease expires.

Claim the key and apply the effect on the same transaction handle instead:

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

When a transaction locks several rows, lock them in a fixed key order (`ORDER BY id FOR UPDATE`). A transfer from account 1 to account 2 that locks 1 and then 2, running beside a transfer from 2 to 1 that locks 2 and then 1, deadlocks, and Postgres aborts one of them with `40P01` ([PostgreSQL manual, §13.3.4](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-DEADLOCKS)).

Application-level lock managers, including Redis locks and advisory-lock helpers, can deadlock when callers acquire multiple keys in inconsistent orders. Take a set of keys in sorted order or all at once, never in parallel (since parallel calls have no fixed order), and release every acquired key on every failure path.

- **Find:** retry wrappers around transactions, and which errors they retry; idempotency helpers that store their result after the effect has committed.
- **Clear:** Retrying a read-only query, or a single statement that is idempotent by construction, such as an upsert to a fixed value.

## 7. Queue claims and leases (#29)

Claim a job in one statement and give it a lease so a crashed worker's job can be reclaimed:

```sql
-- Postgres: claim one queued or lease-expired job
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

A reclaimed job can still be running on the worker that first claimed it. Fence any completion that records a result, reschedules the job, or releases it on the claim value the worker received:

```sql
update jobs
set status = 'done', finished_at = now()
where id = $1
  and status = 'running'
  and attempts = $2; -- the attempts value returned by the claim
```

If that completion updates zero rows, the worker lost its lease and should stop writing so it leaves the job to whichever worker holds it now. Because a reclaimed job can still run twice, handlers have to be idempotent either way.

A completion that only deletes the job or marks it done can skip the fence, provided any worker finishing means the work happened. Still, don't delete a job or mark it done before its work succeeds, because a crash or failure in between loses the job; mark it done afterwards, or move it to a retry state.

A foreign-key action can move a job between states without any worker touching the queue. In one importer, items stayed `processing` until crawling finished, with a `result_bookmark_id` column defined as `ON DELETE SET NULL`. If a user deleted the imported bookmark while the item was still `processing`, the foreign key nulled that column. The stale-lease reset then read `processing` with no result as a crashed worker and requeued the item, bringing back the bookmark the user had deleted. Check the `ON DELETE` action on every column that a claim, lease, or reset reads.

When the server rejects an offline-first or CRDT client's stale generation or lease, decide what happens to its unsynced edits, because a client that discards them loses the user's work.

Queues outside SQL need the same claim and lease. On a Redis stream, read through a consumer group with `XACK` rather than running `XRANGE` followed by `XDEL`. Hosted queues like QStash require setting both their deduplication id and their parallelism.

A cron job that can run longer than its interval will overlap itself and scan the same rows concurrently. Guard it with a lock released in `finally`, or make each entry idempotent.

- **Find:**
  - a claim or dedupe row inserted before the work, with no lease or reclaim, which delivers at most once; a run the platform kills at its duration limit loses the slots it claimed
  - `select … where status = 'pending'` followed by a separate update
  - `update jobs set status = … where id = $1` with no claim in the `WHERE`
  - a lease shorter than the handler's worst case
  - crons with no overlap guard that scan the same rows
  - an `ON DELETE SET NULL` or `CASCADE` onto a column a claim, lease, or reset reads
  - a lock table whose expiry column no acquire path compares with `now()`
  - a generation or epoch bumped by a background job while a client may be offline
- **Clear:** A claim made in one statement with a lease and a fenced completion, and a queue library whose claim and completion code has been read at the version the lockfile pins.

## 8. Side effects (#30)

Keep network calls out of transactions. A call to Stripe, an email provider, or an LLM can take seconds, holding a connection and every lock the transaction has taken, and a later rollback won't unsend the email. In a membership platform, the handler for every subscription webhook updated the membership tier's row inside the member's transaction while writing to Stripe. Because the ORM's edit locked the tier row `FOR UPDATE` whether or not anything changed, every subscription event for that tier waited in line behind one Stripe call.

An outbound webhook sent before the database write commits can announce a change that never lands. Here, the cancellation webhook goes out even if the booking update fails or loses a race with another request:

```ts
await sendCancelWebhooks(booking);
await prisma.booking.update({ where: { id }, data: { status: "CANCELLED" } });
```

Write and commit first, then make the external call with an idempotency key so a retry won't charge or email twice. Defer Next.js's `after()` callbacks and background job enqueues until after commit. If the call must still happen when the process dies in between, write it to a [transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) table in the same transaction and let a worker that claims rows with a lease send it.

A few external calls cannot run concurrently at all, however. Two overlapping OAuth token refreshes invalidate each other, so moving the refresh after commit brings the race back. For that kind of call, hold a row or advisory lock across the single request, put a timeout on it, and check the state again once the lock is taken.

If an external call fails and your code restores a saved copy of the row, it overwrites whatever another request changed in the meantime; check a version column when restoring it.

When a job rebuilds permission rules, an entitlement cache, or a search index after commit, readers see stale data until it runs, and permanently if the job is lost. Enqueue the rebuild through the outbox, or reconcile on a schedule. For anything that grants access, also read the source row.

Don't mark a webhook's event handled until the work it asks for is done. Suppose an `invoice.paid` handler marks the invoice `completed` and then sets up the customer's domain. If the setup fails, the provider retries, the handler sees `completed` and skips the work, and the customer has paid for a domain they don't have. Claim the invoice with a conditional update, set up the domain, and mark it `completed` only afterwards.

- **Find:**
  - `fetch(`, `stripe.`, `resend.`, `openai.`, `sendEmail`, or a webhook sender inside a `transaction(` body, or before the write that changes the state
  - `after(` or an enqueue inside a transaction
  - an enqueued permission or index rebuild after an update to a visibility, role, or sharing column
  - an ORM `edit` or `save` of a shared parent row (a tier, plan, workspace, or product) inside a per-user transaction, which makes every user of that parent wait on one lock, worst of all beside an external call
- **Clear:** A lock held across one bounded external call that must not run twice at once, such as a token refresh or a reconciliation against an external system's current state.

## 9. Pools, errors and timeouts (#31)

Create one pool or client per process, because constructing a new `Pool`, `PrismaClient`, `DataSource`, or `Knex` per request exhausts the database's connections. Under hot reload in development, keep the singleton on `globalThis`. On Cloudflare Workers, however, create a client per request inside `fetch` ([runtime/runtimes.md](runtime/runtimes.md)).

Attach an `'error'` listener to a `pg` pool, because an unhandled `'error'` event crashes Node. Whenever you check out a client directly with `pool.connect()`, release it in `finally`, or leaked clients will drain the pool.

An advisory-lock helper that holds its lock on one pooled connection while running the locked work on another needs one connection for each waiter, plus two for the holder. With a pool of 10, nine requests waiting on one hot key leave the holder no connection to do its work, and every request stalls until a timeout fires.

Behind PgBouncer in transaction mode, named prepared statements collide across sessions unless PgBouncer is 1.21 or later with `max_prepared_statements` above zero (200 by default since 1.24), or the driver sets `prepare: false`. Cloudflare Hyperdrive supports named prepared statements natively.

Set timeouts explicitly: a connection-acquire timeout (`connectionTimeoutMillis`), `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` on Postgres, and `max_execution_time` on MySQL. Setting them per transaction with `SET LOCAL` or `set_config(..., true)` counts too, and works behind a pooler.

Don't pass `ssl: { rejectUnauthorized: false }` when configuring TLS, because it turns off certificate validation.

For large exports, stream rows with a cursor (`pg-cursor`, `pg-query-stream`, or `mysql2`'s `.stream()`) instead of buffering every row in memory.

- **Find:** the places a `Pool`, `PrismaClient`, or `postgres(` client is constructed; `pool.connect()` with no `finally`; `rejectUnauthorized: false`.
- **Clear:** A client created per request inside a Cloudflare Worker's `fetch`, and a second pool kept on purpose for a read replica or another role.
