# Transactions, Concurrency & Side Effects

Most concurrency bugs in a web backend come from two requests doing the right thing at the same moment. The examples are Postgres; MySQL's gap locks and SQLite's `BEGIN IMMEDIATE` are in [dialect/mysql.md](dialect/mysql.md) and [dialect/sqlite.md](dialect/sqlite.md).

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

A transaction covers only the queries that run on its handle. A write on the outer `db` commits on its own, even if the transaction around it rolls back:

```ts
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await db.insert(orderItems).values(items); // the outer db, so this commits even if tx rolls back
});
```

A Prisma callback that takes no parameter, `$transaction(async () => …)`, isn't a transaction at all: every query in it runs on `prisma` and commits on its own. Each ORM and driver pack names its own transaction boundary. Check every one for these failures:

1. A query on `db`, `pool`, `prisma` or `sql` instead of the transaction's handle.
2. A helper that opens its own transaction while its caller is already in one. The helper's transaction commits on its own, even if the caller rolls back, and it holds a second connection; at saturation, two connections per request can deadlock a small pool. Pass the caller's client down instead, then re-read what the caller does after the helper returns, because the helper's locks are now held until the caller commits.
3. Writes in `items.forEach(async ...)`, or any promise nobody awaits, which run after `COMMIT` or `ROLLBACK`.
4. A database error caught inside a Postgres transaction without a `SAVEPOINT`. The transaction is now aborted (`25P02`), and every later statement fails, while the handler may still return 200.
5. An `async` callback passed to `better-sqlite3`'s synchronous `db.transaction(...)`, which throws, rolls back what ran before the first `await`, and leaves everything after it to run outside any transaction, each statement committing on its own.
6. A sequence of writes over an HTTP driver with no session, like D1 or Neon's HTTP driver, which has no interactive transactions; use `batch()`.
7. `Promise.all([tx.query(a), tx.query(b)])` on one transaction's connection, which either errors or runs the queries one after another anyway. Await them in turn.

- **Find:**
  - `transaction(async (tx` bodies that contain `db.`, `prisma.`, `pool.` or `.run(pool`
  - `$transaction(async () =>`
  - helpers called inside a transaction that call `transaction(` themselves
  - `forEach(async`
- **Clear:** A tripwire that throws whenever the outer handle is used inside a transaction; verify its coverage once. A read on the outer handle isn't an atomicity bug, though each one costs a second connection.

## 2. Guarded writes (#24)

Under Postgres's default `READ COMMITTED`, a value your code read with a plain `SELECT` can be stale by the time its `UPDATE` runs, and nothing checks it again. Only a condition in the `UPDATE`'s own `WHERE` clause is re-evaluated against the latest version of the row ([PostgreSQL manual, §13.2.1](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED)). So put the precondition in the write, using the lightest of these that fits.

For counters, balances and other single-row changes, write the precondition into the `UPDATE`, including a positive amount so that a negative debit can't become a credit:

```sql
update accounts
set balance_cents = balance_cents - $1
where id = $2
  and $1 > 0
  and balance_cents >= $1
returning id, balance_cents;
```

A status change is read-modify-write too. Cancel, confirm and reschedule name the states they may start from and check how many rows changed; zero means another request moved the row first:

```ts
const { count } = await prisma.booking.updateMany({
  where: { id, status: { in: ["PENDING", "ACCEPTED"] } },
  data: { status: "CANCELLED" },
});
if (count === 0) throw new ConflictError("booking already changed");
```

An ORM that reads a whole row and saves it back needs a version column, written as `WHERE id = $1 AND version = $2` with `SET version = version + 1`. TypeORM's `@VersionColumn` increments the version on `.save()` without checking the old one. When the new value needs logic the database can't express, lock the row with `SELECT ... FOR UPDATE` first.

A one-time credential is consumed the same way: a reset or invite token, a backup code, or a TOTP time step. Without a guarded write, two requests with the same code both succeed:

```sql
update password_reset_tokens
set used_at = now()
where token_hash = $1
  and used_at is null
  and expires_at > now()
returning user_id;
```

Deleting the code in `waitUntil`, `after()` or a background task doesn't consume it either: both requests mint tokens before the delete runs. Consume the code first, with a conditional delete and a row-count check, and mint afterwards.

A sync that fetches an external system's whole state and overwrites the local row races itself. A Stripe checkout sends several webhooks within milliseconds. Sync A reads Stripe before the change and sync B after it; B commits first, then A commits its older snapshot, and a paying customer drops back to the free plan until the next webhook arrives. Run one sync per customer at a time, or guard the write on when the fetch started (`WHERE synced_at < $fetch_started_at`).

- **Find:**
  - a read of `status`, `balance`, `count` or `version`, then a write of the same row with no precondition, version or lock
  - `waitUntil(` or `after(` around the `.delete(` of a code or token
  - a token's `findFirst`, then a `delete` or `update` by id
  - a one-time-password check that stores no last-used step
  - a password hash read and verified outside the transaction, then overwritten by id inside it
- **Clear:** A write whose `WHERE` already carries the precondition, and a path with only one writer, such as a cron that holds a lock.

## 3. Checks inside the transaction (#25)

A permission, lock or existence check that runs before the transaction, or on the outer handle inside it, leaves a window: between the check and the write, the folder can be locked, the parent deleted or the role revoked. Run the check on the transaction's handle, after taking the same lock the writers take:

```ts
await db.transaction(async (tx) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"folder:" + folderId}))`);
  await assertFolderMutable(tx, folderId); // the helper takes tx, not the global db
  await tx.update(workflows).set({ folderId }).where(eq(workflows.id, id));
});
```

A tripwire that forbids the outer handle inside transactions tends to push checks above the transaction, where they no longer protect the write. Give each check helper a parameter for the handle instead.

- **Find:**
  - check helpers whose result decides a write (`assert*`, `check*`, `can*`, `ensure*`, `*Allowed`, `*Blocked`, `*Reason`), called before `transaction(` or on the global client inside it
  - auth-library hooks, such as Better Auth's `databaseHooks.session.create.before` or an Auth.js `signIn` callback, that check a flag an admin path changes inside a transaction
  - session revocation that runs when an admin deactivates an account but not when it is reactivated
- **Clear:** A check backed by a constraint the write itself would violate, such as a foreign key to a deleted parent. A check whose inputs only ever move from refused to allowed, such as statuses that only advance or an exception that is never revoked, has no harmful window; check every writer of those inputs, and name them.

## 4. Set invariants and quotas (#26)

Rules like "no overlapping bookings", "at most N per day" or "20 emails an hour" have no single row to lock. A count followed by an insert lets two requests both count N−1 and both insert.

An exclusion constraint handles overlapping ranges on Postgres ([modeling-and-primitives.md](modeling-and-primitives.md#8-database-primitives-10)). For a count, take a transaction-scoped advisory lock on the scope's key before counting:

```sql
begin;
select pg_advisory_xact_lock(hashtext('inbox:' || $1));
select count(*) from inbox_tasks where workspace_id = $1 and created_at > now() - interval '1 hour';
-- insert only if under the cap
commit;
```

Or keep a counter row and put the cap in its `UPDATE`: `update quotas set used = used + 1 where scope = $1 and used < $2 returning used`.

The advisory lock relies on `READ COMMITTED`, Postgres's default. Under `REPEATABLE READ`, the lock call itself takes the snapshot, before the lock is granted, so the count misses what the previous holder inserted. Use the counter row there.

`pg_advisory_xact_lock` is released at commit and works behind a transaction pooler; the session-level `pg_advisory_lock` doesn't ([runtime/runtimes.md](runtime/runtimes.md)). On MySQL, inserting first and counting afterwards doesn't hold a cap: under the default `REPEATABLE READ`, the count can't see another transaction's uncommitted insert. Lock the parent row first ([dialect/mysql.md](dialect/mysql.md)).

A lock in Redis or another cache, such as Redlock or `SET NX PX`, doesn't protect a database write on its own. If the lock expires while its holder is still working, the holder keeps writing, unaware ([Kleppmann, "How to do distributed locking"](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)). Back whatever it serializes with a constraint or a unique idempotency key, or check a fencing token in the write.

- **Find:** `count(` or `.length` compared with a limit, followed by an insert, with no lock; an insert followed by a `count` in one MySQL transaction.
- **Clear:** A rule an exclusion constraint or unique index already enforces, and a cap held by a counter row's `UPDATE ... WHERE used < cap`.

## 5. Find-or-create and upserts (#27)

Every `findOrCreate`, `connectOrCreate`, `upsert` and check-then-insert dedupe needs a `UNIQUE` constraint behind it. Without one, two concurrent first requests both insert:

```sql
-- Postgres: one round trip, returning only a newly inserted row
insert into webhook_events (workspace_id, message_id, payload)
values ($1, $2, $3)
on conflict (workspace_id, message_id) do nothing
returning id;
```

The `ON CONFLICT` target has to name a unique constraint or index exactly, including any partial predicate or expression, or Postgres raises `42P10`. On a conflict, `DO NOTHING RETURNING` returns no row, so re-select or use `DO UPDATE` when the caller needs one. Catch a unique violation outside the transaction, or use `ON CONFLICT` or a `SAVEPOINT`, because on Postgres a `23505` caught inside a transaction still aborts it.

SQLite's `INSERT OR REPLACE` and MySQL's `REPLACE INTO` delete the conflicting row and insert a new one. On a parent table, that fires `ON DELETE CASCADE` on its children. On any table, it means a conflict never raises an error, so a retry that waits for a unique violation never sees one.

When an `INSERT ... RETURNING` is joined back to its source to see what was inserted, join on a key that's unique in the source. Otherwise each inserted row matches several source rows, and work that was just deduplicated gets done twice. Make the source `DISTINCT ON` the conflict key.

- **Find:**
  - `findFirst` or `select … limit 1` followed by a `create` or `insert` into the same table; then check both the schema and the migrations for a unique index on those columns, since partial indexes often exist only in SQL
  - a retry or dedupe that relies on a unique violation, where the insert is `INSERT OR REPLACE`, `REPLACE INTO` or an ORM `save` that upserts, or where some supported adapter or dialect doesn't declare the unique constraint
- **Clear:** A unique index that exists only in a raw-SQL migration counts. A plain index doesn't.

## 6. Retries and idempotency (#28)

Retry the whole transaction, never one statement in the middle of it, with bounded backoff and jitter. Whether a failure is safe to retry depends on whether the transaction can have committed:

| Failure | Retry? |
| --- | --- |
| `40001` serialization failure, `40P01` deadlock (Postgres), `1213` (MySQL) | Yes: it was rolled back |
| Connection lost before `COMMIT` was sent, such as a stale pooled socket at `BEGIN` | Yes: nothing committed |
| Connection lost during `COMMIT` | Only behind an idempotency key: it may have committed |
| `23505`, `23503`, `23514` integrity violations | No |

A generic retry wrapper around a transaction, such as `p-retry` or a helper that retries on any error, reruns transactions that may already have committed. Generate the row id or idempotency key before the retry loop, and insert it with `ON CONFLICT DO NOTHING`, so that a rerun finds the first attempt.

Writing an idempotency record to the same database isn't enough; it has to be in the same transaction as the effect. A service that claims a key, runs the effect, and then stores the result in a separate statement applies the effect twice when the store fails and the key is released for a retry, or when the process dies before the store and the claim's lease expires ([Brandur Leach, "Implementing Stripe-like Idempotency Keys in Postgres"](https://brandur.org/idempotency-keys)):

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

When a transaction locks several rows, lock them in a fixed key order (`ORDER BY id FOR UPDATE`). A transfer from account 1 to account 2 that locks 1 and then 2, running beside a transfer from 2 to 1 that locks 2 and then 1, deadlocks, and Postgres aborts one of them with `40P01` ([PostgreSQL manual, §13.3.4](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-DEADLOCKS)). Lock managers in the application, such as Redis locks and advisory-lock helpers, need the same discipline: take a set of keys in sorted order or all at once, never in parallel, and release every key taken on every failure path.

- **Find:** retry wrappers around transactions, and which errors they retry; idempotency helpers that store their result after the effect has committed.
- **Clear:** Retrying a read-only query, or a single statement that is idempotent by construction, such as an upsert to a fixed value.

## 7. Queue claims and leases (#29)

Claim a job in one statement, and give it a lease so that a crashed worker's job can be reclaimed:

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

A reclaimed job can still be running on the worker that first claimed it. So a completion that reschedules the job, releases it or records a result has to be fenced on the claim the worker was handed:

```sql
update jobs
set status = 'done', finished_at = now()
where id = $1
  and status = 'running'
  and attempts = $2; -- the attempts value returned by the claim
```

Zero rows updated means the worker lost its lease. It should stop writing and leave the job to whoever holds it now. A reclaimed job can run twice, so handlers have to be idempotent anyway. A completion that only deletes the job or marks it done can skip the fence, as long as any worker finishing means the work happened. Either way, don't delete a job or mark it done before its work succeeds, or a failure loses it: mark it afterwards, or move it to a retry state.

A foreign-key action can move a job between states. Take an importer whose items stay `processing` until crawling finishes, with a `result_bookmark_id` column that is `ON DELETE SET NULL`. A user who deletes the imported bookmark in the meantime nulls that column. The reset for stale leases reads `processing` with no result as a crashed worker and requeues the item, and the bookmark the user deleted comes back. Check the `ON DELETE` action of every column a claim, lease or reset reads.

Offline-first and CRDT clients hit the same problem from the other side. When the server rejects a client's stale generation or lease, decide what happens to the edits it hasn't synced: a client that throws them away loses the user's work.

Queues outside SQL need the same claim. A Redis stream needs a consumer group with `XACK`, not `XRANGE` followed by `XDEL`. A cron that can run longer than its interval overlaps itself, so it needs a lock it releases in `finally`, or per-entry idempotency. A hosted queue such as QStash needs its deduplication id and parallelism set.

- **Find:**
  - a claim or dedupe row inserted before the work, with no lease or reclaim, which delivers at most once; a run the platform kills at its duration limit loses the slots it claimed
  - `select … where status = 'pending'` followed by a separate update
  - `update jobs set status = … where id = $1` with no claim in the `WHERE`
  - a lease shorter than the handler's worst case
  - crons with no overlap guard that scan the same rows
  - an `ON DELETE SET NULL` or `CASCADE` onto a column a claim, lease or reset reads
  - a lock table whose expiry column no acquire path compares with `now()`
  - a generation or epoch bumped by a background job while a client may be offline
- **Clear:** A claim made in one statement with a lease and a fenced completion, and a queue library whose claim and completion code has been read at the version the lockfile pins.

## 8. Side effects (#30)

Keep network calls out of transactions. A call to Stripe, an email provider or an LLM can take seconds, and for all that time it holds a connection and every lock the transaction has taken. If the transaction then rolls back, the email has still gone out.

The reverse matters too: don't announce a change before it has committed. This sends the cancellation webhook even if the update after it fails, or loses a race with another request:

```ts
await sendCancelWebhooks(booking);
await prisma.booking.update({ where: { id }, data: { status: "CANCELLED" } });
```

Write, commit, and then make the call, with an idempotency key so that a retry doesn't charge or email twice. The same goes for Next.js's `after()` or a job pushed onto a queue: schedule it after the commit. If the call has to happen even when the process dies in between, write it to a [transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) table in the same transaction, and let a worker that claims rows with a lease send it.

There's one exception: a call that must not run twice at once. Two concurrent OAuth token refreshes invalidate each other, so hold a row or advisory lock across that one call, put a timeout on it, and check the state again once the lock is taken. Moving that call after the commit brings the race back.

Undoing your own writes needs the same care. If an external call fails and the code restores a saved copy of the row, it overwrites whatever another request changed in the meantime; check a version column when restoring it.

Derived state has the same problem. If a job rebuilds permission rules, an entitlement cache or a search index after the commit, readers see stale data until it runs, and for good if the job is lost. Enqueue the rebuild through the outbox, or reconcile on a schedule. For anything that grants access, read the source row as well.

Last, don't mark a webhook's event handled until the work it asks for is done. Say an `invoice.paid` handler marks the invoice `completed` and then sets up the customer's domain. If the setup fails, the provider retries, the handler sees `completed` and skips the work, and the customer has paid for a domain they don't have. Claim the invoice with a conditional update, set up the domain, and only then mark it completed.

- **Find:**
  - `fetch(`, `stripe.`, `resend.`, `openai.`, `sendEmail` or a webhook sender inside a `transaction(` body, or before the write that changes the state
  - `after(` or an enqueue inside a transaction
  - an enqueued permission or index rebuild after an update to a visibility, role or sharing column
  - an ORM `edit` or `save` of a shared parent row (a tier, plan, workspace or product) inside a per-user transaction, which makes every user of that parent wait on one lock, worst of all beside an external call
- **Clear:** A lock held across one bounded external call that must not run twice at once, such as a token refresh or a reconciliation against an external system's current state.

## 9. Pools, errors and timeouts (#31)

Create one pool or client per process. A new `Pool`, `PrismaClient`, `DataSource` or `Knex` per request exhausts the database's connections. Under hot reload in development, keep the singleton on `globalThis`. Cloudflare Workers are the exception: they need a client per request, inside `fetch` ([runtime/runtimes.md](runtime/runtimes.md)).

An unhandled `'error'` event on a `pg` pool crashes Node, so attach a listener. A checked-out client that is never released drains the pool, so release it in `finally`. `ssl: { rejectUnauthorized: false }` turns off certificate validation.

Behind PgBouncer in transaction mode, named prepared statements collide across sessions unless PgBouncer is 1.21 or later with `max_prepared_statements` above zero (200 by default since 1.24), or the driver sets `prepare: false`. Cloudflare Hyperdrive supports them natively.

Set the timeouts explicitly: a connection-acquire timeout (`connectionTimeoutMillis`), `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` on Postgres, and `max_execution_time` on MySQL. Setting them per transaction with `SET LOCAL` or `set_config(..., true)` counts, and works behind a pooler. Stream large exports with a cursor (`pg-cursor`, `pg-query-stream`, `mysql2`'s `.stream()`) rather than buffering every row in memory.

An advisory-lock helper that holds its lock on one pooled connection while the locked work runs on another needs one connection for each waiter, plus two for the holder. With a pool of 10, nine requests waiting on one hot key leave the holder no connection to do its work, and every request stalls until a timeout fires.

- **Find:** the places a `Pool`, `PrismaClient` or `postgres(` client is constructed; `pool.connect()` with no `finally`; `rejectUnauthorized: false`.
- **Clear:** A client created per request inside a Cloudflare Worker's `fetch`, and a second pool kept on purpose for a read replica or another role.
