#!/usr/bin/env node
/**
 * Executable accept/reject SQL fixture suite across SQLite, Postgres (14-18), and MySQL (8.0/8.4).
 *
 * Zero npm dependencies: uses built-in `node:sqlite`, plus `psql` (when POSTGRES_URL is set) and
 * `mysql` (when MYSQL_URL is set).
 *
 * Safety guardrails:
 *   - Never drops a fixed schema or database name; allocates a random `deslop_ci_<8hex>` namespace
 *     and deletes only what this run created.
 *   - Requires explicit `--allow-create-db` AND refuses non-loopback hosts unless
 *     `--allow-remote-target` is explicitly passed; refuses default ports 5432/3306 unless
 *     `--allow-default-port` is explicitly passed (never bypassed silently by `CI=true`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const PG_PACK_MD = path.join(ROOT, "skills", "database-deslop", "references", "dialect", "postgres.md");

function randHex() {
  return crypto.randomBytes(4).toString("hex");
}

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function checkTargetSafety(urlStr, defaultPort, opts) {
  const engine = defaultPort === 5432 ? "Postgres" : "MySQL";
  const u = new URL(urlStr);
  if (!opts.allowCreateDb) {
    throw new Error(`Refusing to create/drop test schemas on ${engine} without --allow-create-db`);
  }
  if (!isLoopbackHost(u.hostname) && !opts.allowRemoteTarget) {
    throw new Error(
      `Refusing non-loopback ${engine} host '${u.hostname}' (pass --allow-remote-target only for an isolated disposable database)`
    );
  }
  const port = Number(u.port || defaultPort);
  if (port === defaultPort && !opts.allowDefaultPort) {
    throw new Error(
      `Refusing default port ${defaultPort} to protect local dev databases (use a throwaway port or pass --allow-default-port)`
    );
  }
}

async function testSqlite() {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = on;");
  db.exec("pragma recursive_triggers = on;");

  db.exec(`
    create table users (
      id integer primary key,
      email text not null unique,
      name text not null check (trim(name, ' ' || char(9) || char(10) || char(13)) <> ''),
      active integer not null default 1 check (active in (0, 1)),
      preferences text not null default '{}' check (json_valid(preferences)),
      deleted_at text,
      updated_at text not null default '2026-06-01T00:00:00.000Z'
    ) strict;

    -- Column-scoped trigger: fires on domain column changes even when caller sends stale updated_at,
    -- and never recurses under PRAGMA recursive_triggers = ON because it only updates updated_at.
    create trigger users_set_updated_at
      after update of email, name, active, deleted_at on users
      for each row
    begin
      update users
      set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where id = old.id;
    end;

    create table notifications (
      id integer primary key,
      user_id integer not null references users (id) on delete cascade,
      config text not null check (
        case
          when json_valid(config) and json_type(config) is 'object' then
            (
              json_extract(config, '$.channel') is 'email'
              and json_type(config, '$.address') is 'text'
              and length(trim(json_extract(config, '$.address'))) > 0
              and json_type(config, '$.url') is null
              and json_type(config, '$.secret_id') is null
            )
            or (
              json_extract(config, '$.channel') is 'webhook'
              and json_type(config, '$.url') is 'text'
              and length(trim(json_extract(config, '$.url'))) > 0
              and json_type(config, '$.secret_id') is 'text'
              and json_type(config, '$.address') is null
            )
          else 0
        end
      )
    ) strict;

    create table posts (id integer primary key) strict;
    create table issues (id integer primary key) strict;
    create table comments (
      id integer primary key,
      post_id integer references posts (id) on delete cascade,
      issue_id integer references issues (id) on delete cascade,
      body text not null,
      check (((post_id is not null) + (issue_id is not null)) = 1)
    ) strict;

    create table payment_methods (
      id integer primary key,
      user_id integer not null references users (id),
      is_default integer not null default 0 check (is_default in (0, 1))
    ) strict;
    create unique index payment_methods_one_default_uidx
      on payment_methods (user_id)
      where is_default = 1;
  `);

  db.prepare("insert into users (id, email, name) values (7, 'ada@example.com', 'Ada')").run();

  // 1. STRICT + boolean CHECK + whitespace CHECK reject bad types, ints, NULL, and blank names
  for (const [badSql, expectedErr] of [
    ["insert into users (id, email, name, active) values (8, 'b@example.com', 'B', 'yes')", /cannot store TEXT/i],
    ["insert into users (id, email, name, active) values (8, 'b@example.com', 'B', 2)", /CHECK constraint/i],
    ["insert into users (id, email, name, active) values (8, 'b@example.com', 'B', null)", /NOT NULL constraint/i],
    ["insert into users (id, email, name) values (8, 'b@example.com', '')", /CHECK constraint/i],
    ["insert into users (id, email, name) values (8, 'b@example.com', char(9) || char(10))", /CHECK constraint/i],
  ]) {
    assert.throws(() => db.prepare(badSql).run(), expectedErr, `SQLite should reject: ${badSql}`);
  }

  // 2. Atomic JSON path update preserves sibling keys
  db.prepare("update users set preferences = json_set(preferences, '$.theme', 'dark') where id = 7").run();
  db.prepare("update users set preferences = json_set(preferences, '$.locale', 'en-US') where id = 7").run();
  const prefs = JSON.parse(db.prepare("select preferences from users where id = 7").get().preferences);
  assert.deepEqual(prefs, { theme: "dark", locale: "en-US" }, "SQLite json_set preserves sibling keys");

  // 3. Column-scoped updated_at trigger under recursive_triggers = ON resists stale backward save
  db.prepare(
    "update users set email = 'ada2@example.com', updated_at = '2020-01-01T00:00:00.000Z' where id = 7"
  ).run();
  const rowAfterStale = db.prepare("select updated_at from users where id = 7").get();
  assert.ok(
    rowAfterStale.updated_at > "2025-01-01T00:00:00.000Z",
    `SQLite updated_at must resist stale write under recursive_triggers=ON, got ${rowAfterStale.updated_at}`
  );
  // Explicit timestamp-only backfill does not trigger AFTER UPDATE OF email, name, active, deleted_at
  db.prepare("update users set updated_at = '2024-01-02T00:00:00.000Z' where id = 7").run();
  const rowAfterBackfill = db.prepare("select updated_at from users where id = 7").get();
  assert.equal(rowAfterBackfill.updated_at, "2024-01-02T00:00:00.000Z", "SQLite timestamp-only backfill preserved");

  // 4. Discriminated JSON union CHECK accepts valid payloads and fails closed on invalid/blank ones
  const insNotif = db.prepare("insert into notifications (user_id, config) values (7, ?)");
  insNotif.run('{"channel":"email","address":"ada@example.com"}');
  insNotif.run('{"channel":"webhook","url":"https://example.com","secret_id":"sec_1"}');
  for (const badPayload of [
    "{}",
    '{"channel":"email"}',
    '{"channel":"email","address":"   "}',
    '{"channel":"webhook","url":"https://example.com"}',
    '{"channel":"email","address":"ada@example.com","url":"https://evil"}',
    "not json",
    "[]",
  ]) {
    assert.throws(() => insNotif.run(badPayload), /CHECK constraint/i, `SQLite union CHECK failed open on: ${badPayload}`);
  }

  // 5. INSERT OR REPLACE cascade hazard vs ON CONFLICT DO UPDATE preservation
  const beforeUpsert = db.prepare("select count(*) as c from notifications where user_id = 7").get().c;
  assert.equal(beforeUpsert, 2);
  db.prepare(
    "insert into users (email, name) values ('ada2@example.com', 'Ada L.') on conflict (email) do update set name = excluded.name"
  ).run();
  assert.equal(
    db.prepare("select count(*) as c from notifications where user_id = 7").get().c,
    2,
    "ON CONFLICT DO UPDATE must preserve child rows"
  );
  db.prepare("insert or replace into users (email, name) values ('ada2@example.com', 'Ada Replaced')").run();
  assert.equal(
    db.prepare("select count(*) as c from notifications").get().c,
    0,
    "INSERT OR REPLACE must demonstrate cascade deletion of child notifications"
  );

  // 6. Exclusive-arc FKs
  db.prepare("insert into posts (id) values (1)").run();
  db.prepare("insert into issues (id) values (1)").run();
  db.prepare("insert into comments (post_id, body) values (1, 'on post')").run();
  db.prepare("insert into comments (issue_id, body) values (1, 'on issue')").run();
  for (const badComment of [
    "insert into comments (body) values ('neither')",
    "insert into comments (post_id, issue_id, body) values (1, 1, 'both')",
  ]) {
    assert.throws(() => db.prepare(badComment).run(), /CHECK constraint/i, `SQLite exclusive arc should reject: ${badComment}`);
  }

  // 7. Duplicate-safe json_each list membership
  const uid = db.prepare("select id from users where email = 'ada2@example.com'").get().id;
  const dupRows = db
    .prepare("select id from users where id in (select cast(value as integer) from json_each(?))")
    .all(`[${uid}, ${uid}]`);
  assert.equal(dupRows.length, 1, "SQLite json_each duplicate-safe membership");

  // 8. Partial unique index
  db.prepare("insert into payment_methods (user_id, is_default) values (?, 0), (?, 0), (?, 1)").run(uid, uid, uid);
  assert.throws(
    () => db.prepare("insert into payment_methods (user_id, is_default) values (?, 1)").run(uid),
    /UNIQUE constraint/i,
    "SQLite partial unique index should reject second default"
  );

  // 9. Null-safe IS NOT (unlike !=, IS NOT keeps NULL rows)
  db.prepare("insert into users (id, email, name, deleted_at) values (99, 'archived@example.com', 'Arch', '2026-01-01')").run();
  const isNotCount = db
    .prepare("select count(*) as c from users where deleted_at is not '2026-01-01'")
    .get().c;
  const neqCount = db
    .prepare("select count(*) as c from users where deleted_at != '2026-01-01'")
    .get().c;
  assert.equal(isNotCount, 1, "SQLite IS NOT must include NULL deleted_at row");
  assert.equal(neqCount, 0, "SQLite != drops NULL rows");

  // 10. Foreign key integrity check
  const fkIssues = db.prepare("pragma foreign_key_check").all();
  assert.deepEqual(fkIssues, [], "SQLite foreign_key_check");

  const ver = db.prepare("select sqlite_version() as v").get().v;
  db.close();
  console.log(`PASS sqlite (${ver})`);
}

function runPsql(url, sql, { expectSqlstate = null } = {}) {
  const wrapped = `\\set VERBOSITY verbose\n${sql}`;
  try {
    const out = execFileSync("psql", [url, "-X", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], {
      input: wrapped,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (expectSqlstate) {
      throw new Error(`Postgres expected SQLSTATE ${expectSqlstate}, but succeeded:\n${sql}\nstdout: ${out}`);
    }
    return out.trim();
  } catch (err) {
    if (!err.stderr && !err.status) throw err;
    const stderr = err.stderr ? err.stderr.toString() : "";
    if (expectSqlstate) {
      if (!stderr.includes(`ERROR:  ${expectSqlstate}:`) && !stderr.includes(` ${expectSqlstate}:`)) {
        throw new Error(
          `Postgres expected SQLSTATE ${expectSqlstate}, got stderr:\n${stderr}\nfor SQL:\n${sql}`
        );
      }
      return stderr;
    }
    throw new Error(`Postgres failed:\n${sql}\nstderr:\n${stderr}`);
  }
}

function testPostgres(url) {
  const suffix = randHex();
  const schema = `deslop_ci_${suffix}`;
  const appRole = `deslop_app_${suffix}`;
  const ownerRole = `deslop_own_${suffix}`;
  let createdRoles = false;

  const verNum = Number(runPsql(url, "show server_version_num;"));
  const verStr = runPsql(url, "show server_version;");
  const isPg15Plus = verNum >= 150000;
  const isPg18Plus = verNum >= 180000;

  runPsql(url, `create schema ${schema};`);
  try {
    // 1. Core tables, composite tenant FKs, whitespace CHECK, triggers, case-insensitive email unique index
    runPsql(
      url,
      `
      set search_path to ${schema}, public;

      create table tenants (id bigint generated by default as identity primary key);
      create table projects (
        id bigint generated by default as identity primary key,
        tenant_id bigint not null references tenants (id),
        name text not null check (btrim(name, E' \\t\\r\\n') <> ''),
        unique (tenant_id, id)
      );
      create table tasks (
        id bigint generated by default as identity primary key,
        tenant_id bigint not null references tenants (id),
        project_id bigint,
        title text not null,
        foreign key (tenant_id, project_id) references projects (tenant_id, id)
          ${isPg15Plus ? "on delete set null (project_id)" : "on delete cascade"}
      );

      create table accounts (
        id bigint primary key,
        balance_cents bigint not null check (balance_cents >= 0),
        preferences jsonb not null default '{}'::jsonb
      );
      insert into accounts (id, balance_cents) values (1, 1000);

      create table users (
        id bigint generated by default as identity primary key,
        email text not null,
        updated_at timestamptz not null default '2026-06-01T00:00:00Z'
      );
      create unique index users_email_lower_uidx on users (lower(email));

      create function set_updated_at() returns trigger language plpgsql as $$
      begin
        if current_setting('app.keep_updated_at', true) = 'on' then
          return new;
        end if;
        new.updated_at := current_timestamp;
        return new;
      end $$;

      create trigger users_set_updated_at
        before update on users
        for each row
        when (old.* is distinct from new.*)
        execute function set_updated_at();

      insert into tenants (id) values (1), (2);
      insert into projects (id, tenant_id, name) values (10, 1, 'P1'), (20, 2, 'P2');
      insert into tasks (tenant_id, project_id, title) values (1, 10, 'ok');
      insert into users (id, email) values (1, 'Ada@Example.com');
      `
    );

    // Whitespace CHECK rejects tabs and newlines (unlike 1-arg btrim)
    runPsql(url, `insert into ${schema}.projects (tenant_id, name) values (1, E'\\t\\n');`, {
      expectSqlstate: "23514",
    });

    // Atomic jsonb_set + FOR NO KEY UPDATE preserve sibling keys
    runPsql(
      url,
      `
      begin;
      select id from ${schema}.accounts where id = 1 for no key update;
      update ${schema}.accounts
      set preferences = jsonb_set(coalesce(preferences, '{}'::jsonb), '{theme}', to_jsonb('dark'::text), true)
      where id = 1;
      update ${schema}.accounts
      set preferences = jsonb_set(coalesce(preferences, '{}'::jsonb), '{locale}', to_jsonb('en-US'::text), true)
      where id = 1;
      commit;
      `
    );
    const pgPrefs = JSON.parse(runPsql(url, `select preferences::text from ${schema}.accounts where id = 1;`));
    assert.deepEqual(pgPrefs, { theme: "dark", locale: "en-US" }, "PG jsonb_set preserves sibling keys");

    // Composite tenant FK blocks cross-tenant link (23503)
    runPsql(url, `insert into ${schema}.tasks (tenant_id, project_id, title) values (1, 20, 'cross');`, {
      expectSqlstate: "23503",
    });

    // PG 15+: ON DELETE SET NULL (project_id) nulls ONLY project_id while preserving NOT NULL tenant_id
    if (isPg15Plus) {
      runPsql(url, `delete from ${schema}.projects where id = 10;`);
      const afterDel = runPsql(url, `select tenant_id || ':' || coalesce(project_id::text, 'NULL') from ${schema}.tasks;`);
      assert.equal(afterDel, "1:NULL", "PG 15+ ON DELETE SET NULL (project_id) preserves tenant_id");

      runPsql(
        url,
        `
        set search_path to ${schema}, public;
        create table tasks_bad (
          id bigint generated by default as identity primary key,
          tenant_id bigint not null,
          project_id bigint,
          foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete set null
        );
        insert into projects (id, tenant_id, name) values (11, 1, 'P1b');
        insert into tasks_bad (tenant_id, project_id) values (1, 11);
        `
      );
      runPsql(url, `delete from ${schema}.projects where id = 11;`, { expectSqlstate: "23502" });
    }

    // Case-insensitive unique email index rejects 'ada@example.com' (23505)
    runPsql(url, `insert into ${schema}.users (id, email) values (2, 'ada@example.com');`, {
      expectSqlstate: "23505",
    });

    // NULLS NOT DISTINCT (PG 15+) vs partial unique index (PG 14)
    if (isPg15Plus) {
      runPsql(
        url,
        `
        create table ${schema}.products (
          id bigint generated by default as identity primary key,
          tenant_id bigint not null,
          external_id text,
          unique nulls not distinct (tenant_id, external_id)
        );
        insert into ${schema}.products (tenant_id, external_id) values (1, null);
        `
      );
      runPsql(url, `insert into ${schema}.products (tenant_id, external_id) values (1, null);`, {
        expectSqlstate: "23505",
      });
    } else {
      runPsql(
        url,
        `
        create table ${schema}.products (
          id bigint generated by default as identity primary key,
          tenant_id bigint not null,
          external_id text
        );
        create unique index products_null_ext_uidx on ${schema}.products (tenant_id) where external_id is null;
        insert into ${schema}.products (tenant_id, external_id) values (1, null);
        `
      );
      runPsql(url, `insert into ${schema}.products (tenant_id, external_id) values (1, null);`, {
        expectSqlstate: "23505",
      });
    }

    // updated_at resists stale backward write & honors SET LOCAL bypass
    const tsAfterStale = runPsql(
      url,
      `update ${schema}.users set email = 'b@example.com', updated_at = '2020-01-01T00:00:00Z' where id = 1 returning (updated_at > '2025-01-01T00:00:00Z');`
    );
    assert.equal(tsAfterStale, "t", "PG updated_at resists stale write");
    const tsBypass = runPsql(
      url,
      `begin; set local app.keep_updated_at = 'on'; update ${schema}.users set email = 'c@example.com', updated_at = '2024-01-02T00:00:00Z' where id = 1 returning (updated_at at time zone 'UTC')::date; commit;`
    );
    assert.equal(tsBypass.split("\n").pop(), "2024-01-02", "PG updated_at session bypass");

    // Atomic debit rejects negative amount
    const negDebit = runPsql(
      url,
      `update ${schema}.accounts set balance_cents = balance_cents - (-500) where id = 1 and (-500) > 0 and balance_cents >= (-500) returning balance_cents;`
    );
    assert.equal(negDebit, "", "PG negative debit updates 0 rows");
    assert.equal(runPsql(url, `select balance_cents from ${schema}.accounts where id = 1;`), "1000");

    // Poison-pill max_attempts guard stops reclaiming exhausted jobs
    runPsql(
      url,
      `
      set search_path to ${schema}, public;
      create table jobs (
        id bigint generated by default as identity primary key,
        status text not null check (status in ('queued', 'running', 'done', 'dead')),
        attempts integer not null default 0,
        max_attempts integer not null default 3,
        run_at timestamptz not null default now(),
        locked_until timestamptz
      );
      insert into jobs (status, attempts, max_attempts, locked_until)
      values ('running', 3, 3, now() - interval '10 minutes');
      `
    );
    const exhaustedClaim = runPsql(
      url,
      `
      with next_job as (
        select id from ${schema}.jobs
        where attempts < max_attempts
          and ((status = 'queued' and run_at <= now())
            or (status = 'running' and locked_until <= now()))
        order by run_at, id for update skip locked limit 1
      )
      update ${schema}.jobs j set status = 'running', attempts = attempts + 1
      from next_job where j.id = next_job.id returning j.id;
      `
    );
    assert.equal(exhaustedClaim, "", "PG queue claim must not reclaim attempts >= max_attempts");

    // timestamp(3) -> timestamptz (no rewrite under UTC) vs timestamp(3) -> timestamptz(3) (rewrites!)
    runPsql(
      url,
      `
      set search_path to ${schema}, public;
      create table ts_no_rewrite (id int primary key, created_at timestamp(3) not null);
      create table ts_does_rewrite (id int primary key, created_at timestamp(3) not null);
      insert into ts_no_rewrite values (1, '2026-01-01 00:00:00.123');
      insert into ts_does_rewrite values (1, '2026-01-01 00:00:00.123');
      `
    );
    const rfnBefore1 = runPsql(url, `select relfilenode from pg_class where oid = '${schema}.ts_no_rewrite'::regclass;`);
    const rfnBefore2 = runPsql(url, `select relfilenode from pg_class where oid = '${schema}.ts_does_rewrite'::regclass;`);
    runPsql(
      url,
      `
      begin;
      set local time zone 'UTC';
      alter table ${schema}.ts_no_rewrite alter column created_at type timestamptz;
      alter table ${schema}.ts_does_rewrite alter column created_at type timestamptz(3);
      commit;
      `
    );
    const rfnAfter1 = runPsql(url, `select relfilenode from pg_class where oid = '${schema}.ts_no_rewrite'::regclass;`);
    const rfnAfter2 = runPsql(url, `select relfilenode from pg_class where oid = '${schema}.ts_does_rewrite'::regclass;`);
    assert.equal(rfnAfter1, rfnBefore1, "timestamp(3) -> unbounded timestamptz under UTC skips table rewrite");
    assert.notEqual(rfnAfter2, rfnBefore2, "timestamp(3) -> timestamptz(3) triggers a full table rewrite");

    // NOT VALID -> repair -> VALIDATE + idempotent DO block
    runPsql(
      url,
      `
      set search_path to ${schema}, public;
      create table orders (id bigint primary key, total_cents bigint not null);
      insert into orders values (1, -50), (2, 100);
      begin;
      set local lock_timeout = '2s';
      alter table orders add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
      commit;
      update orders set total_cents = 50 where id = 1;
      alter table orders validate constraint orders_total_nonnegative;
      do $$
      begin
        if not exists (
          select 1 from pg_constraint
          where conname = 'orders_total_nonnegative'
            and conrelid = '${schema}.orders'::regclass
        ) then
          alter table orders add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
        end if;
      end $$;
      `
    );

    // Confirmed syntax hallucinations fail with 42601
    runPsql(
      url,
      `alter table ${schema}.orders add constraint if not exists orders_dup check (total_cents >= 0);`,
      { expectSqlstate: "42601" }
    );
    runPsql(url, `create policy if not exists p_test on ${schema}.orders for all using (true);`, {
      expectSqlstate: "42601",
    });

    // New enum value used in the same transaction fails with 55P04
    runPsql(
      url,
      `
      create type ${schema}.priority_t as enum ('low', 'high');
      create table ${schema}.tickets (id int primary key, prio ${schema}.priority_t not null);
      `
    );
    runPsql(
      url,
      `begin; alter type ${schema}.priority_t add value 'urgent'; insert into ${schema}.tickets values (1, 'urgent'); commit;`,
      { expectSqlstate: "55P04" }
    );

    // PG 18+: VIRTUAL generated columns cannot be indexed (0A000) & NOT NULL NOT VALID works
    if (isPg18Plus) {
      runPsql(
        url,
        `
        create table ${schema}.virt_t (
          id int primary key,
          email text not null,
          email_lower text generated always as (lower(email)) virtual,
          note text
        );
        insert into ${schema}.virt_t (id, email, note) values (1, 'a@b.com', 'ok');
        alter table ${schema}.virt_t add constraint virt_t_note_nn not null note not valid;
        alter table ${schema}.virt_t validate constraint virt_t_note_nn;
        `
      );
      runPsql(url, `create index virt_t_idx on ${schema}.virt_t (email_lower);`, {
        expectSqlstate: "0A000",
      });
    }

    // RLS: prove table owner bypasses RLS without FORCE, and FORCE closes the hole + NULLIF + WITH CHECK + security_invoker
    runPsql(
      url,
      `
      create role ${ownerRole} nologin nobypassrls;
      create role ${appRole} nologin nobypassrls;
      `
    );
    createdRoles = true;
    runPsql(
      url,
      `
      grant all on schema ${schema} to ${ownerRole};
      grant usage on schema ${schema} to ${appRole};

      set role ${ownerRole};
      create table ${schema}.documents (
        id bigint primary key,
        tenant_id bigint not null,
        title text not null,
        archived_at timestamptz
      );
      insert into ${schema}.documents values (1, 1, 't1 doc', null), (2, 2, 't2 doc', null);
      alter table ${schema}.documents enable row level security;
      create policy documents_tenant_isolation on ${schema}.documents
        for all to ${ownerRole}, ${appRole}
        using (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint))
        with check (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint));
      grant select, insert, update, delete on ${schema}.documents to ${appRole};
      ${
        isPg15Plus
          ? `create view ${schema}.active_documents with (security_invoker = true) as select id, tenant_id, title from ${schema}.documents where archived_at is null;
             grant select on ${schema}.active_documents to ${appRole};`
          : ""
      }
      reset role;
      `
    );

    const ownerLeak = runPsql(
      url,
      `set role ${ownerRole}; begin; select set_config('app.tenant_id', '1', true); select count(*) from ${schema}.documents; commit; reset role;`
    );
    assert.equal(ownerLeak.split("\n").pop(), "2", "Table owner without FORCE RLS bypasses policy (proves hazard)");

    runPsql(url, `alter table ${schema}.documents force row level security;`);
    const ownerForced = runPsql(
      url,
      `set role ${ownerRole}; begin; select set_config('app.tenant_id', '1', true); select count(*) from ${schema}.documents; commit; reset role;`
    );
    assert.equal(ownerForced.split("\n").pop(), "1", "FORCE RLS enforces policy on table owner");

    const targetRel = isPg15Plus ? `${schema}.active_documents` : `${schema}.documents`;
    const rlsOut = runPsql(
      url,
      `set role ${appRole}; begin; select set_config('app.tenant_id', '1', true); select count(*) from ${targetRel}; commit; select count(*) from ${targetRel}; reset role;`
    );
    assert.deepEqual(rlsOut.split("\n"), ["1", "1", "0"], "PG RLS + NULLIF after SET LOCAL");

    runPsql(
      url,
      `set role ${appRole}; begin; select set_config('app.tenant_id', '1', true); update ${schema}.documents set tenant_id = 2 where id = 1; commit;`,
      { expectSqlstate: "42501" }
    );

    // Extract and execute the unindexed-FK SQL query directly from references/dialect/postgres.md
    runPsql(
      url,
      `
      set search_path to ${schema}, public;
      create table p_one (id int primary key);
      create table p_pair (a int, b int, primary key (a, b));
      create table c_perm (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
      create index c_perm_ba_idx on c_perm (b, a);
      create table c_inc (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
      create index c_inc_a_inc_b_idx on c_inc (a) include (b);
      create table c_part (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
      create index c_part_ab_idx on c_part (a, b) where a is not null;
      create table c_brin (id int primary key, p_id int references p_one (id));
      create index c_brin_p_id_idx on c_brin using brin (p_id);
      create table c_hash (id int primary key, p_id int references p_one (id));
      create index c_hash_p_id_idx on c_hash using hash (p_id);
      create table c_pt (id int, p_id int references p_one (id)) partition by range (id);
      create table c_pt_1 partition of c_pt for values from (0) to (100);
      create index c_pt_1_p_id_idx on c_pt_1 (p_id);
      `
    );
    const pgDoc = fs.readFileSync(PG_PACK_MD, "utf8");
    const sqlBlocks = [...pgDoc.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]);
    const inspectSql = sqlBlocks.find((b) => b.includes("has_partial_index"));
    assert.ok(inspectSql, "dialect/postgres.md must contain the unindexed-FK SQL diagnostic query");
    const inspectOut = runPsql(url, inspectSql);
    const matchingLines = inspectOut
      .split("\n")
      .filter((l) => l.startsWith(`${schema}.c_`))
      .map((l) => {
        const cols = l.split("|");
        return `${cols[0]}:${cols[3]}`;
      });
    assert.deepEqual(
      matchingLines,
      [`${schema}.c_brin:f`, `${schema}.c_inc:f`, `${schema}.c_part:t`],
      "dialect/postgres.md unindexed-FK query must clear (b,a), hash, and indexed leaf partitions, while flagging BRIN, INCLUDE, and partial"
    );

    console.log(`PASS postgres (${verStr})`);
  } finally {
    runPsql(url, `drop schema if exists ${schema} cascade;`);
    if (createdRoles) {
      runPsql(
        url,
        `do $$ begin
           if exists (select 1 from pg_roles where rolname = '${appRole}') then
             execute 'drop owned by ${appRole} cascade';
             execute 'drop role ${appRole}';
           end if;
           if exists (select 1 from pg_roles where rolname = '${ownerRole}') then
             execute 'drop owned by ${ownerRole} cascade';
             execute 'drop role ${ownerRole}';
           end if;
         end $$;`
      );
    }
  }
}

function testMysql(urlStr) {
  const parsed = new URL(urlStr);
  const host = parsed.hostname || "127.0.0.1";
  const port = String(parsed.port || 3306);
  const user = parsed.username || "root";
  const env = { ...process.env };
  if (parsed.password) env.MYSQL_PWD = decodeURIComponent(parsed.password);
  const baseArgs = ["--protocol=TCP", "-h", host, "-P", port, "-u", user, "-N", "-B", "-r"];

  function mq(sql, { expectFail = false, expectCode = null } = {}) {
    try {
      const out = execFileSync("mysql", [...baseArgs, "-e", sql], {
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (expectFail || expectCode) {
        throw new Error(`MySQL expected failure, but succeeded:\n${sql}\nstdout: ${out}`);
      }
      return out.trim();
    } catch (err) {
      if (!err.stderr && !err.status) throw err;
      const stderr = err.stderr ? err.stderr.toString() : "";
      if (expectCode) {
        if (!stderr.includes(`ERROR ${expectCode}`)) {
          throw new Error(`MySQL expected ERROR ${expectCode}, got:\n${stderr}\nfor SQL:\n${sql}`);
        }
        return stderr;
      }
      if (expectFail) return stderr;
      throw new Error(`MySQL failed:\n${sql}\nstderr:\n${stderr}`);
    }
  }

  const db = `deslop_ci_${randHex()}`;
  mq(`create database ${db};`);
  try {
    mq(`
      use ${db};
      create table users (
        id bigint auto_increment primary key,
        email varchar(255) not null unique,
        name varchar(100) not null default '',
        updated_at datetime(6) not null default current_timestamp(6) on update current_timestamp(6)
      ) engine=InnoDB default charset=utf8mb4;
      insert into users (id, email, name) values (7, 'ada@example.com', 'Ada');

      create table user_sessions (
        id bigint auto_increment primary key,
        user_id bigint not null,
        token varchar(64) collate utf8mb4_0900_as_cs not null unique,
        foreign key (user_id) references users (id) on delete cascade
      ) engine=InnoDB default charset=utf8mb4;
      insert into user_sessions (user_id, token) values (7, 'AbC');

      create table notifications (
        id bigint auto_increment primary key,
        user_id bigint not null,
        config json not null,
        foreign key (user_id) references users (id),
        constraint notifications_config_chk check (json_schema_valid('{
          "type": "object",
          "oneOf": [
            {
              "properties": {
                "channel": { "enum": ["email"] },
                "address": { "type": "string", "minLength": 3 }
              },
              "required": ["channel", "address"],
              "additionalProperties": false
            },
            {
              "properties": {
                "channel": { "enum": ["webhook"] },
                "url": { "type": "string", "minLength": 1 },
                "secret_id": { "type": "string", "minLength": 1 }
              },
              "required": ["channel", "url", "secret_id"],
              "additionalProperties": false
            }
          ]
        }', config))
      ) engine=InnoDB default charset=utf8mb4;
      insert into notifications (user_id, config) values (7, '{"channel":"email","address":"a@b.com"}');
      insert into notifications (user_id, config) values (7, '{"channel":"webhook","url":"https://x","secret_id":"s1"}');

      create table posts (
        id bigint primary key,
        created_at datetime(6) not null,
        key posts_created_id_idx (created_at desc, id desc)
      ) engine=InnoDB;
      create table issues (id bigint primary key) engine=InnoDB;
      create table comments (
        id bigint auto_increment primary key,
        post_id bigint null,
        issue_id bigint null,
        body text not null,
        foreign key (post_id) references posts (id) on delete restrict,
        foreign key (issue_id) references issues (id) on delete restrict,
        check (((post_id is not null) + (issue_id is not null)) = 1)
      ) engine=InnoDB;
      insert into posts values (1, '2026-01-01 00:00:00.000000'), (2, '2026-01-02 00:00:00.000000');
      insert into issues values (1);
      insert into comments (post_id, body) values (1, 'ok');

      create table payment_methods (
        id bigint auto_increment primary key,
        user_id bigint not null,
        is_default boolean not null default false,
        default_user_id bigint generated always as (case when is_default then user_id end) stored,
        unique key payment_methods_one_default_uidx (default_user_id)
      ) engine=InnoDB;
      insert into payment_methods (user_id, is_default) values (7, false), (7, false), (7, true);
    `);

    // 1. Default utf8mb4_0900_ai_ci treats case variants as duplicates; utf8mb4_0900_as_cs distinguishes them
    mq(`use ${db}; insert into users (email) values ('ADA@EXAMPLE.COM');`, { expectCode: 1062 });
    mq(`use ${db}; insert into user_sessions (user_id, token) values (7, 'abc');`);
    assert.equal(mq(`use ${db}; select count(*) from user_sessions where user_id = 7;`), "2");

    // 2. Reject bad JSON Schema BEFORE REPLACE INTO deletes user 7 — assert exact CHECK error 3819!
    for (const badJson of [
      "{}",
      '{"channel":"email"}',
      '{"channel":"webhook","url":"https://x"}',
      '{"channel":"email","address":"a@b.com","extra":1}',
    ]) {
      const errOut = mq(`use ${db}; insert into notifications (user_id, config) values (7, '${badJson}');`, {
        expectCode: 3819,
      });
      assert.ok(
        errOut.includes("notifications_config_chk"),
        `Expected notifications_config_chk violation for ${badJson}, got: ${errOut}`
      );
    }

    // 3. ON DUPLICATE KEY UPDATE (row alias, not deprecated VALUES()) preserves children; REPLACE INTO cascades them!
    mq(
      `use ${db}; insert into users (email, name) values ('ada@example.com', 'Ada L.') as incoming on duplicate key update name = incoming.name;`
    );
    assert.equal(
      mq(`use ${db}; select count(*) from user_sessions where user_id = 7;`),
      "2",
      "ON DUPLICATE KEY UPDATE preserves child rows"
    );
    mq(`use ${db}; delete from notifications where user_id = 7;`);
    mq(`use ${db}; replace into users (email, name) values ('ada@example.com', 'Ada Replaced');`);
    assert.equal(
      mq(`use ${db}; select count(*) from user_sessions;`),
      "0",
      "REPLACE INTO demonstrates cascade deletion of child rows"
    );

    // 4. CHECK + mutating FK action (ON DELETE SET NULL) rejected with 3823 in MySQL 8
    mq(
      `use ${db}; create table bad_chk (id bigint primary key, p_id bigint, foreign key (p_id) references posts (id) on delete set null, check (p_id > 0));`,
      { expectCode: 3823 }
    );

    // 5. MariaDB-only syntax fails with 1064 on MySQL 8.4
    mq(`use ${db}; insert into issues (id) values (99) returning id;`, { expectCode: 1064 });
    mq(`use ${db}; create index if not exists posts_idx2 on posts (created_at);`, { expectCode: 1064 });

    // 6. Reject exclusive-arc violations and second default payment method
    mq(`use ${db}; insert into comments (body) values ('neither');`, { expectCode: 3819 });
    mq(`use ${db}; insert into comments (post_id, issue_id, body) values (1, 1, 'both');`, { expectCode: 3819 });
    mq(`use ${db}; insert into payment_methods (user_id, is_default) values (7, true);`, { expectCode: 1062 });

    // 7. Duplicate-safe JSON_TABLE membership
    const uId = mq(`use ${db}; select id from users where email = 'ada@example.com';`);
    const dupOut = mq(
      `use ${db}; select id from users where id in (select ids.id from json_table('[${uId}, ${uId}]', '$[*]' columns (id bigint path '$')) as ids);`
    );
    assert.equal(dupOut, uId, "MySQL json_table duplicate-safe membership");

    // 8. Real EXPLAIN access_type check: expanded OR uses `range`, tuple form falls back to `index`
    mq(`
      use ${db};
      insert into posts (id, created_at)
      with recursive seq(n) as (
        select 10 union all select n + 1 from seq where n < 300
      )
      select n, timestampadd(second, n, '2026-01-01 00:00:00.000000') from seq;
      analyze table posts;
    `);
    const expandedPlan = JSON.parse(
      mq(`
        use ${db};
        explain format=json select id from posts
        where created_at < '2026-01-01 00:01:00.000000'
           or (created_at = '2026-01-01 00:01:00.000000' and id < 60)
        order by created_at desc, id desc
        limit 10;
      `)
    );
    const expandedTable = expandedPlan.query_block.ordering_operation?.table || expandedPlan.query_block.table;
    assert.equal(
      expandedTable.access_type,
      "range",
      `MySQL expanded OR keyset must use access_type='range', got ${expandedTable.access_type}`
    );
    assert.equal(expandedTable.key, "posts_created_id_idx");

    const tuplePlan = JSON.parse(
      mq(`
        use ${db};
        explain format=json select id from posts
        where (created_at, id) < ('2026-01-01 00:01:00.000000', 60)
        order by created_at desc, id desc
        limit 10;
      `)
    );
    const tupleTable = tuplePlan.query_block.ordering_operation?.table || tuplePlan.query_block.table;
    assert.notEqual(
      tupleTable.access_type,
      "range",
      `MySQL tuple keyset should NOT achieve range access on DESC index (got ${tupleTable.access_type})`
    );

    const ver = mq("select version();");
    console.log(`PASS mysql (${ver}, expanded=${expandedTable.access_type}, tuple=${tupleTable.access_type})`);
  } finally {
    mq(`drop database if exists ${db};`);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const opts = {
    allowCreateDb: args.has("--allow-create-db"),
    allowDefaultPort: args.has("--allow-default-port"),
    allowRemoteTarget: args.has("--allow-remote-target"),
    requireAll: args.has("--require-all"),
  };

  await testSqlite();

  if (process.env.POSTGRES_URL) {
    checkTargetSafety(process.env.POSTGRES_URL, 5432, opts);
    testPostgres(process.env.POSTGRES_URL);
  } else if (opts.requireAll) {
    throw new Error("--require-all passed but POSTGRES_URL is not set");
  } else {
    console.log("SKIP postgres (set POSTGRES_URL + --allow-create-db to run)");
  }

  if (process.env.MYSQL_URL) {
    checkTargetSafety(process.env.MYSQL_URL, 3306, opts);
    testMysql(process.env.MYSQL_URL);
  } else if (opts.requireAll) {
    throw new Error("--require-all passed but MYSQL_URL is not set");
  } else {
    console.log("SKIP mysql (set MYSQL_URL + --allow-create-db to run)");
  }
}

main().catch((err) => {
  console.error(err.stack || err.message || err);
  process.exit(1);
});
