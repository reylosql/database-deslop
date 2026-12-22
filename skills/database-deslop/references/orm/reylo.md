# Reylo stack pack

*Verified: 2026-12-22 (Reylo 0.10–0.13 & `main`: `.sql`, lint, Migrate)*

Audit and design checks for Reylo SQL imports, transaction handles, query linting, and Reylo Migrate.

## Type-check coverage

Reylo infers parameter types, column types, nullability, and Postgres `ON CONFLICT` targets from the database. The type of `.run()` also follows how many rows a statement can return:

| Rows returned | Result type |
| --- | --- |
| Exactly one | `Row` |
| At most one | `Row` or `null` |
| Any number | `Row[]` |
| None (a write without `RETURNING`) | `void` |

Focus audits on what the type checker can't verify:

- **Authorization and tenancy:** Confirm by-id `select`, `update`, and `delete` files filter by session tenant (`and tenant_id = :tenantId`) and resolve tenants by immutable ids rather than `name = :owner limit 1` (#17, #18).
- **Read-modify-write races:** Two separate `.sql` files (such as `getAccount.sql` then `setBalance.sql`) still need `for update`, a version check, or one guarded `update ... where` statement (#24, #25).
- **Pagination bounds:** Check that list files carry both a `limit` and a keyset predicate; a caller-controlled `:since` parameter is not a bound (#34).
- **Empty array checks:** Flag `if (!rows)` on array results, since arrays are always truthy (#32).

## Transaction handles (#23)

Because `.run(client, params)` accepts any compatible pool or transaction client, passing the outer pool inside a transaction compiles and executes outside the transaction:

```ts
// Compiles, but debitBalance commits on the outer pool outside tx
await pool.transaction(async (tx) => {
  await insertOrder.run(tx, { tenantId, totalCents });
  await debitBalance.run(pool, { tenantId, amount: totalCents });
});
```

On `better-sqlite3`, calling `.runSync(db, ...)` inside an `async` transaction callback throws and runs writes after the first `await` outside any transaction.

- **Find:** `.run(pool,`, `.run(db,`, and `.runSync(db,` inside transaction callbacks, unawaited `.run(` calls, and helpers that open a nested transaction.

## Decoding (#7)

Reylo attaches per-query type overrides on `.run()`, separating its decoding from raw driver calls:

- **Parser isolation:** A global `pg.types.setTypeParser(...)` does not affect `.run()`. Direct `pool.query(...)` calls still use driver defaults and global parsers, so audit them separately.
- **Serialization and cursors:** Convert `bigint` values before `JSON.stringify`, and pass timestamp strings (not `Date`, which drops microseconds) back as keyset cursors.

## Analysis database (#16)

Inferred types hold only when `.reylo.yaml` points at a database matching production's engine, major version, and migrations. In CI, type-check against a freshly migrated database rather than trusting a committed `.reylo/` cache.

## Reylo Migrate (#13, #14, #15)

Projects on Reylo Migrate keep `reylo/schema.sql`, `reylo/migrations/`, and `reylo.lock`. What a failed deploy leaves behind depends on the database:

| Database | Commits together | Lock waits |
| --- | --- | --- |
| Postgres | Each file and its history row | 500 ms, then retry |
| MySQL | Data changes and their history row; each DDL statement commits on its own | 1 second for a file with one DDL statement |
| SQLite | Each file and its history row, in `BEGIN IMMEDIATE` | SQLite's busy wait |

Check these cases in pending migrations:

- **Postgres statements that run alone:** `CREATE INDEX CONCURRENTLY` and `REINDEX CONCURRENTLY` run outside a transaction, with no lock timeout. History is updated in a separate step. If the build fails, Reylo drops the `INVALID` index it left.
- **MySQL files with several DDL statements:** A failure partway leaves the earlier statements in place. Generated migrations hold one schema change each, so check hand-written files. An interrupted deploy does not re-run on its own.
- **SQLite foreign keys:** Reylo turns `PRAGMA foreign_keys` off before the transaction and runs `PRAGMA foreign_key_check` before commit.
- **Generated and manual DDL:** On Postgres, `reylo migrate new` creates indexes `concurrently` and splits new constraints into `not valid` and `validate` files. Audit #13 and #14 on `--blocking` migrations and hand-edited SQL.
- **Pending status:** The `reylo.lock` file lists every migration, not which ones have applied. Find pending files from the deploy pipeline or history table, and audit external migrations under [migrations-and-ddl.md](../migrations-and-ddl.md).

In CI, test pending migrations in a shadow database against both current queries and the deployed release's queries:

```sh
reylo migrate deploy --dry-run -- reylo lint queries
reylo migrate deploy --dry-run -- reylo lint live/queries
```

- **Find:** `reylo db push` against a shared database, and `--blocking` on large live tables.

## Schema lint (#9, #11, #35)

On `main` (after 0.13.0), schema lint runs during `migrate new`, `db push`, and dry-run deploys. Real deploys and `migrate dev` skip it. It compares the schema before and after the whole pending batch, so it ignores existing problems, follows renames, and lets a later file fix an earlier one:

| Rule | Behavior | Scope |
| --- | --- | --- |
| `missing-primary-key` | Refuses | Tables without a primary key |
| `duplicate-index` | Refuses | Redundant non-unique indexes |
| `int-key` | Refuses | Auto-numbered keys narrower than `bigint` (omitted on SQLite and Turso) |
| `unindexed-foreign-key` | Refuses | Foreign keys with no usable index (omitted on MySQL) |
| `timestamp-without-time-zone` | Warns | Postgres `timestamp` columns without a time zone |
| `json-not-jsonb` | Warns | Postgres `json` columns |

Audit every opt-out. None of them allows drops or blocking writes:

- **One run:** Passing `-a` or `--allow` to `migrate new` or `db push` accepts that run's findings. With `db push --watch`, it covers every save until the command stops.
- **One file:** A leading `-- allow: <rule>` line accepts one rule in that migration. Running `migrate new` with `--allow` writes these lines, and hand-written files can carry them too.
- **Whole project:** The `migrate.allow` setting in `.reylo.yaml` takes rule names or `all`.
- **Deploys:** There is no `--allow` flag on `migrate deploy`, with or without `--dry-run`. A dry run honors only the file lines and `migrate.allow`.
- **Find:** Unexplained `migrate.allow: all` settings and broad `-- allow:` lines in pending migrations.

## Query linting (#33, #35)

Running `reylo lint` checks `.sql` files against the database for errors. On Postgres, MySQL, and SQLite, it also reads query plans to find unindexed filters and joins. SQL Server and ClickHouse get error checks only.

On `main` (after 0.13.0), it also checks whether a write to a referenced table scans the tables that reference it:

- **Postgres:** Covers `DELETE`, `MERGE`, `INSERT ... ON CONFLICT DO UPDATE`, and updates to referenced columns. It follows foreign-key actions, checks every partition, and accepts a partial index on `WHERE fk IS NOT NULL`. Updates to other columns are skipped.
- **SQLite:** Plans each write with `PRAGMA foreign_keys = ON`, so the plan includes the referencing tables.
- **Unchecked writes:** When permissions or RLS hide what the check needs, the write is left unchecked. Review its indexes by hand.

A CI gate on `reylo lint` covers `.sql` files only:

- **Audit scope:** Review indexes by hand for raw driver queries, SQL Server and ClickHouse, the existing schema, and writes left unchecked.
- **Find:** CI workflows that skip `reylo lint` or `migrate deploy --dry-run`, and SQL queries living outside the linted directory.

## Raw SQL (#20)

When code bypasses `.sql` files via `pool.query(...)` or `sql.unsafe(...)`, audit those call sites for string interpolation and unvalidated dynamic identifiers.
