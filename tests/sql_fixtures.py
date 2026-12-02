#!/usr/bin/env python3
"""Executable accept/reject SQL fixture suite across SQLite, Postgres, and MySQL.

Uses only Python 3 stdlib plus `psql` (when POSTGRES_URL is set) and `mysql`
(when MYSQL_HOST/MYSQL_PORT or MYSQL_URL is set). Pass `--require-all` in CI
to fail if Postgres or MySQL is not configured.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import subprocess
import sys
from urllib.parse import urlparse


def assert_eq(actual, expected, label: str) -> None:
    if actual != expected:
        raise AssertionError(f"{label}: expected {expected!r}, got {actual!r}")


def test_sqlite() -> None:
    conn = sqlite3.connect(":memory:")
    conn.execute("pragma foreign_keys = on;")
    conn.executescript(
        """
        create table users (
          id integer primary key,
          email text not null unique,
          active integer not null default 1 check (active in (0, 1)),
          updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ) strict;

        create trigger users_set_updated_at
          after update on users
          for each row
          when new.updated_at = old.updated_at
        begin
          update users
          set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          where id = old.id;
        end;

        create table notifications (
          id integer primary key,
          user_id integer not null references users (id),
          config text not null check (
            case
              when json_valid(config) and json_type(config) is 'object' then
                (
                  json_extract(config, '$.channel') is 'email'
                  and json_type(config, '$.address') is 'text'
                  and json_type(config, '$.url') is null
                  and json_type(config, '$.secret_id') is null
                )
                or (
                  json_extract(config, '$.channel') is 'webhook'
                  and json_type(config, '$.url') is 'text'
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
        """
    )

    conn.execute("insert into users (id, email) values (7, 'ada@example.com')")

    # STRICT + boolean CHECK rejects wrong storage classes, NULL, and out-of-range ints
    for bad_sql, params in [
        ("insert into users (id, email, active) values (8, 'b@example.com', 'yes')", ()),
        ("insert into users (id, email, active) values (8, 'b@example.com', 2)", ()),
        ("insert into users (id, email, active) values (8, 'b@example.com', null)", ()),
    ]:
        try:
            conn.execute(bad_sql, params)
            raise AssertionError(f"SQLite should have rejected: {bad_sql}")
        except sqlite3.IntegrityError:
            pass

    # SQLite discriminated union: accept valid email & webhook
    conn.execute(
        "insert into notifications (user_id, config) values (7, ?)",
        ('{"channel":"email","address":"ada@example.com"}',),
    )
    conn.execute(
        "insert into notifications (user_id, config) values (7, ?)",
        ('{"channel":"webhook","url":"https://example.com","secret_id":"sec_1"}',),
    )
    # Reject invalid payloads that fail open on naive CHECKs
    for bad_payload in [
        "{}",
        '{"channel":"email"}',
        '{"channel":"webhook","url":"https://example.com"}',
        '{"channel":"email","address":"ada@example.com","url":"https://evil"}',
        "not json",
        "[]",
    ]:
        try:
            conn.execute("insert into notifications (user_id, config) values (7, ?)", (bad_payload,))
            raise AssertionError(f"SQLite union CHECK failed open on: {bad_payload}")
        except sqlite3.IntegrityError:
            pass

    # Exclusive-arc FKs
    conn.execute("insert into posts (id) values (1)")
    conn.execute("insert into issues (id) values (1)")
    conn.execute("insert into comments (post_id, body) values (1, 'on post')")
    conn.execute("insert into comments (issue_id, body) values (1, 'on issue')")
    for bad_comment in [
        "insert into comments (body) values ('neither')",
        "insert into comments (post_id, issue_id, body) values (1, 1, 'both')",
    ]:
        try:
            conn.execute(bad_comment)
            raise AssertionError(f"SQLite exclusive arc should reject: {bad_comment}")
        except sqlite3.IntegrityError:
            pass

    # Duplicate-safe list membership via IN (SELECT ... FROM json_each(?))
    rows = conn.execute(
        "select id from users where id in (select cast(value as integer) from json_each(?))",
        ("[7, 7]",),
    ).fetchall()
    assert_eq(rows, [(7,)], "SQLite json_each duplicate-safe membership")

    # Partial unique index
    conn.execute("insert into payment_methods (user_id, is_default) values (7, 0), (7, 0), (7, 1)")
    try:
        conn.execute("insert into payment_methods (user_id, is_default) values (7, 1)")
        raise AssertionError("SQLite partial unique index should reject second default")
    except sqlite3.IntegrityError:
        pass

    # Null-safe IS NOT
    conn.execute("insert into users (id, email) values (9, 'grace@example.com')")
    fk_issues = conn.execute("pragma foreign_key_check").fetchall()
    assert_eq(fk_issues, [], "SQLite foreign_key_check")
    print(f"PASS sqlite ({sqlite3.sqlite_version})")


def run_psql(url: str, sql: str, expect_fail: bool = False) -> str:
    proc = subprocess.run(
        ["psql", url, "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A", "-c", sql],
        capture_output=True,
        text=True,
    )
    if expect_fail:
        if proc.returncode == 0:
            raise AssertionError(f"Postgres expected failure, but succeeded:\n{sql}\nstdout: {proc.stdout}")
        return proc.stderr
    if proc.returncode != 0:
        raise AssertionError(f"Postgres failed:\n{sql}\nstderr: {proc.stderr}")
    return proc.stdout.strip()


def test_postgres(url: str) -> None:
    schema = "deslop_test"
    run_psql(url, f"drop schema if exists {schema} cascade; create schema {schema};")
    try:
        # 1. Core tables, SSoT, NULLS NOT DISTINCT, composite tenant FKs, triggers, archive on composite PK
        run_psql(
            url,
            f"""
            set search_path to {schema}, public;

            create table tenants (id bigint generated by default as identity primary key);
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

            create table order_items (
              id bigint generated by default as identity primary key,
              unit_price_cents bigint not null check (unit_price_cents >= 0),
              quantity integer not null check (quantity > 0),
              total_cents bigint generated always as (unit_price_cents * quantity) stored
            );

            create table products (
              id bigint generated by default as identity primary key,
              tenant_id bigint not null,
              external_id text,
              price_cents bigint not null check (price_cents > 0),
              unique nulls not distinct (tenant_id, external_id)
            );

            create table accounts (
              id bigint primary key,
              balance_cents bigint not null check (balance_cents >= 0)
            );
            insert into accounts (id, balance_cents) values (1, 1000);

            create table users (
              id bigint generated by default as identity primary key,
              email text not null,
              updated_at timestamptz not null default '2026-06-01T00:00:00Z'
            );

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

            create table roles (id bigint primary key);
            create table user_roles (
              user_id bigint not null references users (id) on delete cascade,
              role_id bigint not null references roles (id) on delete cascade,
              primary key (user_id, role_id)
            );

            create table deleted_records (
              archive_id bigint generated by default as identity primary key,
              table_name text not null,
              payload jsonb not null,
              deleted_at timestamptz not null default now()
            );

            create function archive_deleted_row() returns trigger language plpgsql as $$
            begin
              insert into {schema}.deleted_records (table_name, payload)
              values (tg_table_name, to_jsonb(old));
              return old;
            end $$;

            create trigger user_roles_archive_delete
              after delete on user_roles
              for each row execute function archive_deleted_row();

            insert into tenants (id) values (1), (2);
            insert into projects (id, tenant_id, name) values (10, 1, 'P1'), (20, 2, 'P2');
            insert into tasks (tenant_id, project_id, title) values (1, 10, 'ok');

            insert into users (id, email) values (1, 'a@example.com');
            insert into roles (id) values (1);
            insert into user_roles (user_id, role_id) values (1, 1);
            delete from user_roles where user_id = 1 and role_id = 1;
            """,
        )

        # Verify archive trigger succeeded on composite-PK table
        archived = run_psql(url, f"select count(*) from {schema}.deleted_records where table_name = 'user_roles';")
        assert_eq(archived, "1", "PG composite-PK archive trigger")

        # Verify composite tenant FK blocks cross-tenant link
        run_psql(
            url,
            f"insert into {schema}.tasks (tenant_id, project_id, title) values (1, 20, 'cross-tenant');",
            expect_fail=True,
        )

        # Verify NULLS NOT DISTINCT rejects second NULL
        run_psql(url, f"insert into {schema}.products (tenant_id, external_id, price_cents) values (1, null, 100);")
        run_psql(
            url,
            f"insert into {schema}.products (tenant_id, external_id, price_cents) values (1, null, 200);",
            expect_fail=True,
        )

        # Verify updated_at trigger cannot move backwards on stale write, and honors session bypass
        ts_after_stale = run_psql(
            url,
            f"update {schema}.users set email = 'b@example.com', updated_at = '2020-01-01T00:00:00Z' where id = 1 returning (updated_at > '2025-01-01T00:00:00Z');",
        )
        assert_eq(ts_after_stale, "t", "PG updated_at resists stale write")
        ts_bypass = run_psql(
            url,
            f"begin; set local app.keep_updated_at = 'on'; update {schema}.users set email = 'c@example.com', updated_at = '2024-01-02T00:00:00Z' where id = 1 returning (updated_at at time zone 'UTC')::date; commit;",
        )
        assert_eq(ts_bypass.splitlines()[-1], "2024-01-02", "PG updated_at session bypass")

        # Verify atomic debit rejects negative amount
        neg_debit = run_psql(
            url,
            f"update {schema}.accounts set balance_cents = balance_cents - (-500) where id = 1 and (-500) > 0 and balance_cents >= (-500) returning balance_cents;",
        )
        assert_eq(neg_debit, "", "PG negative debit updates 0 rows")
        bal = run_psql(url, f"select balance_cents from {schema}.accounts where id = 1;")
        assert_eq(bal, "1000", "PG balance unchanged after negative debit")

        # Verify NOT VALID -> repair -> VALIDATE + idempotent DO block
        run_psql(
            url,
            f"""
            set search_path to {schema}, public;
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
                  and conrelid = '{schema}.orders'::regclass
              ) then
                alter table orders add constraint orders_total_nonnegative check (total_cents >= 0) not valid;
              end if;
            end $$;
            """,
        )

        # Verify gapless generate_series buckets in explicit timezone with strict < end
        buckets = run_psql(
            url,
            f"""
            with bounds as (
              select '2026-03-01'::date::timestamp as start_local,
                     '2026-03-04'::date::timestamp as end_local,
                     'America/Los_Angeles'::text as tz
            ),
            days as (
              select d::date as bucket_date
              from bounds b,
                   generate_series(b.start_local, b.end_local - interval '1 day', interval '1 day') as d
            )
            select count(*) from days;
            """,
        )
        assert_eq(buckets, "3", "PG generate_series half-open [Mar 1, Mar 4) = 3 days")

        # Verify RLS + NULLIF after SET LOCAL + WITH CHECK + security_invoker view
        run_psql(
            url,
            f"""
            set search_path to {schema}, public;
            do $$ begin
              if not exists (select 1 from pg_roles where rolname = 'deslop_app_user') then
                create role deslop_app_user nologin nobypassrls;
              end if;
            end $$;
            grant usage on schema {schema} to deslop_app_user;
            create table documents (
              id bigint primary key,
              tenant_id bigint not null,
              title text not null,
              archived_at timestamptz
            );
            insert into documents values (1, 1, 't1 doc', null), (2, 2, 't2 doc', null);
            alter table documents enable row level security;
            alter table documents force row level security;
            create policy documents_tenant_isolation on documents
              for all to deslop_app_user
              using (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint))
              with check (tenant_id = (select nullif(current_setting('app.tenant_id', true), '')::bigint));
            create view active_documents with (security_invoker = true) as
              select id, tenant_id, title from documents where archived_at is null;
            grant select, insert, update, delete on documents to deslop_app_user;
            grant select on active_documents to deslop_app_user;
            """,
        )
        # Tenant 1 sees 1 row via security_invoker view, and empty setting after commit returns 0 rows (no cast error!)
        rls_out = run_psql(
            url,
            f"""
            set role deslop_app_user;
            begin;
            select set_config('app.tenant_id', '1', true);
            select count(*) from {schema}.active_documents;
            commit;
            select count(*) from {schema}.active_documents;
            reset role;
            """,
        )
        assert_eq(rls_out.splitlines(), ["1", "1", "0"], "PG RLS security_invoker view + NULLIF after SET LOCAL")
        # Tenant 1 cannot reassign tenant_id to 2 (WITH CHECK blocks it)
        run_psql(
            url,
            f"""
            set role deslop_app_user;
            begin;
            select set_config('app.tenant_id', '1', true);
            update {schema}.documents set tenant_id = 2 where id = 1;
            commit;
            """,
            expect_fail=True,
        )

        # Verify unindexed-FK catalog query handles INCLUDE, (b, a) permutation, and partial indexes
        run_psql(
            url,
            f"""
            set search_path to {schema}, public;
            create table p_pair (a int, b int, primary key (a, b));
            create table c_perm (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
            create index c_perm_ba_idx on c_perm (b, a);
            create table c_inc (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
            create index c_inc_a_inc_b_idx on c_inc (a) include (b);
            create table c_part (id int primary key, a int, b int, foreign key (a, b) references p_pair (a, b));
            create index c_part_ab_idx on c_part (a, b) where a is not null;
            """,
        )
        fk_report = run_psql(
            url,
            f"""
            select
              c.conrelid::regclass::text || ':' ||
              exists (
                select 1
                from pg_index i
                where i.indrelid = c.conrelid
                  and i.indisvalid
                  and i.indpred is not null
                  and (string_to_array(i.indkey::text, ' ')::int2[])[1:least(i.indnkeyatts, array_length(c.conkey, 1))] @> c.conkey
              )::text
            from pg_constraint c
            where c.connamespace = '{schema}'::regnamespace
              and c.contype = 'f'
              and c.conrelid::regclass::text in ('{schema}.c_perm', '{schema}.c_inc', '{schema}.c_part')
              and not exists (
                select 1
                from pg_index i
                where i.indrelid = c.conrelid
                  and i.indisvalid
                  and i.indpred is null
                  and i.indnkeyatts >= array_length(c.conkey, 1)
                  and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] @> c.conkey
              )
            order by 1;
            """,
        )
        assert_eq(
            fk_report.splitlines(),
            [f"{schema}.c_inc:false", f"{schema}.c_part:true"],
            "PG unindexed-FK query (perm covered, INCLUDE caught, partial flagged for review)",
        )

        # Optional pg_jsonschema check when installed on the server
        has_js = run_psql(url, "select count(*) from pg_available_extensions where name = 'pg_jsonschema';")
        if has_js == "1":
            run_psql(
                url,
                f"""
                create extension if not exists pg_jsonschema;
                set search_path to {schema}, public;
                create table pg_notifications (
                  id bigint generated by default as identity primary key,
                  config jsonb not null check (jsonb_matches_schema('{{
                    "type": "object",
                    "oneOf": [
                      {{
                        "properties": {{
                          "channel": {{ "const": "email" }},
                          "address": {{ "type": "string", "minLength": 3, "pattern": "^[^@\\\\s]+@[^@\\\\s]+\\\\.[^@\\\\s]+$" }}
                        }},
                        "required": ["channel", "address"],
                        "additionalProperties": false
                      }},
                      {{
                        "properties": {{
                          "channel": {{ "const": "webhook" }},
                          "url": {{ "type": "string", "minLength": 1 }},
                          "secret_id": {{ "type": "string", "minLength": 1 }}
                        }},
                        "required": ["channel", "url", "secret_id"],
                        "additionalProperties": false
                      }}
                    ]
                  }}', config))
                );
                insert into pg_notifications (config) values ('{{"channel":"email","address":"a@b.com"}}');
                insert into pg_notifications (config) values ('{{"channel":"webhook","url":"https://x","secret_id":"s1"}}');
                """,
            )
            for bad_json in [
                '{"channel":"email","address":"not-an-email"}',
                '{"channel":"email","address":"a@b.com","extra":1}',
                '{"channel":"webhook","url":"https://x"}',
            ]:
                run_psql(
                    url,
                    f"insert into {schema}.pg_notifications (config) values ('{bad_json}'::jsonb);",
                    expect_fail=True,
                )

        ver = run_psql(url, "show server_version;")
        print(f"PASS postgres ({ver}, pg_jsonschema={'yes' if has_js == '1' else 'not installed'})")
    finally:
        run_psql(url, f"drop schema if exists {schema} cascade;")


def run_mysql(args_base: list[str], sql: str, expect_fail: bool = False) -> str:
    proc = subprocess.run(
        [*args_base, "-N", "-B", "-e", sql],
        capture_output=True,
        text=True,
    )
    if expect_fail:
        if proc.returncode == 0:
            raise AssertionError(f"MySQL expected failure, but succeeded:\n{sql}\nstdout: {proc.stdout}")
        return proc.stderr
    if proc.returncode != 0:
        raise AssertionError(f"MySQL failed:\n{sql}\nstderr: {proc.stderr}")
    return proc.stdout.strip()


def test_mysql(url: str) -> None:
    parsed = urlparse(url)
    host = parsed.hostname or "127.0.0.1"
    port = str(parsed.port or 3306)
    user = parsed.username or "root"
    env = os.environ.copy()
    if parsed.password:
        env["MYSQL_PWD"] = parsed.password
    base = ["mysql", "--protocol=TCP", "-h", host, "-P", port, "-u", user]

    def mq(sql: str, expect_fail: bool = False) -> str:
        proc = subprocess.run([*base, "-N", "-B", "-e", sql], capture_output=True, text=True, env=env)
        if expect_fail:
            if proc.returncode == 0:
                raise AssertionError(f"MySQL expected failure, but succeeded:\n{sql}\nstdout: {proc.stdout}")
            return proc.stderr
        if proc.returncode != 0:
            raise AssertionError(f"MySQL failed:\n{sql}\nstderr: {proc.stderr}")
        return proc.stdout.strip()

    db = "deslop_test"
    mq(f"drop database if exists {db}; create database {db};")
    try:
        mq(
            f"""
            use {db};
            create table users (
              id bigint auto_increment primary key,
              email varchar(255) not null,
              updated_at datetime(6) not null default current_timestamp(6) on update current_timestamp(6)
            );
            insert into users (id, email) values (7, 'ada@example.com');

            create table notifications (
              id bigint auto_increment primary key,
              user_id bigint not null,
              config json not null,
              foreign key (user_id) references users (id),
              check (json_schema_valid('{{
                "type": "object",
                "oneOf": [
                  {{
                    "properties": {{
                      "channel": {{ "enum": ["email"] }},
                      "address": {{ "type": "string", "minLength": 3 }}
                    }},
                    "required": ["channel", "address"],
                    "additionalProperties": false
                  }},
                  {{
                    "properties": {{
                      "channel": {{ "enum": ["webhook"] }},
                      "url": {{ "type": "string", "minLength": 1 }},
                      "secret_id": {{ "type": "string", "minLength": 1 }}
                    }},
                    "required": ["channel", "url", "secret_id"],
                    "additionalProperties": false
                  }}
                ]
              }}', config))
            );
            insert into notifications (user_id, config) values (7, '{{"channel":"email","address":"a@b.com"}}');
            insert into notifications (user_id, config) values (7, '{{"channel":"webhook","url":"https://x","secret_id":"s1"}}');

            create table posts (id bigint primary key, created_at datetime(6) not null, key posts_created_id_idx (created_at desc, id desc));
            create table issues (id bigint primary key);
            create table comments (
              id bigint auto_increment primary key,
              post_id bigint null,
              issue_id bigint null,
              body text not null,
              foreign key (post_id) references posts (id) on delete restrict,
              foreign key (issue_id) references issues (id) on delete restrict,
              check (((post_id is not null) + (issue_id is not null)) = 1)
            );
            insert into posts values (1, '2026-01-01 00:00:00.000000'), (2, '2026-01-02 00:00:00.000000');
            insert into issues values (1);
            insert into comments (post_id, body) values (1, 'ok');

            create table payment_methods (
              id bigint auto_increment primary key,
              user_id bigint not null,
              is_default boolean not null default false,
              default_user_id bigint generated always as (case when is_default then user_id end) stored,
              unique key payment_methods_one_default_uidx (default_user_id)
            );
            insert into payment_methods (user_id, is_default) values (7, false), (7, false), (7, true);
            """
        )

        # Reject bad JSON Schema rows
        for bad_json in [
            "{}",
            '{"channel":"email"}',
            '{"channel":"webhook","url":"https://x"}',
            '{"channel":"email","address":"a@b.com","extra":1}',
        ]:
            mq(f"use {db}; insert into notifications (user_id, config) values (7, '{bad_json}');", expect_fail=True)

        # Reject bad exclusive-arc rows
        mq(f"use {db}; insert into comments (body) values ('neither');", expect_fail=True)
        mq(f"use {db}; insert into comments (post_id, issue_id, body) values (1, 1, 'both');", expect_fail=True)

        # Reject second default payment method
        mq(f"use {db}; insert into payment_methods (user_id, is_default) values (7, true);", expect_fail=True)

        # Duplicate-safe json_table list membership
        dup_out = mq(
            f"""
            use {db};
            select id from users
            where id in (select ids.id from json_table('[7, 7]', '$[*]' columns (id bigint path '$')) as ids);
            """
        )
        assert_eq(dup_out, "7", "MySQL json_table duplicate-safe membership")

        # Verify expanded OR keyset predicate uses index range scan (not ALL) on larger table
        mq(
            f"""
            use {db};
            insert into posts (id, created_at)
            with recursive seq(n) as (
              select 10 union all select n + 1 from seq where n < 200
            )
            select n, timestampadd(second, n, '2026-01-01 00:00:00.000000') from seq;
            analyze table posts;
            """
        )
        plan_type = mq(
            f"""
            use {db};
            explain select id from posts
            where created_at < '2026-01-01 00:01:00.000000'
               or (created_at = '2026-01-01 00:01:00.000000' and id < 60)
            order by created_at desc, id desc
            limit 10;
            """
        )
        assert "posts_created_id_idx" in plan_type, f"MySQL expanded keyset should use index: {plan_type}"

        ver = mq("select version();")
        print(f"PASS mysql ({ver})")
    finally:
        mq(f"drop database if exists {db};")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--require-all", action="store_true", help="Fail if POSTGRES_URL or MYSQL_URL is unset")
    args = parser.parse_args()

    test_sqlite()

    pg_url = os.environ.get("POSTGRES_URL")
    if pg_url:
        test_postgres(pg_url)
    elif args.require_all:
        print("ERROR: POSTGRES_URL not set", file=sys.stderr)
        return 1
    else:
        print("SKIP postgres (set POSTGRES_URL to run)")

    mysql_url = os.environ.get("MYSQL_URL")
    if mysql_url:
        test_mysql(mysql_url)
    elif args.require_all:
        print("ERROR: MYSQL_URL not set", file=sys.stderr)
        return 1
    else:
        print("SKIP mysql (set MYSQL_URL to run)")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
