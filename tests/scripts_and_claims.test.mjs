import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkCommand } from "../skills/database-deslop/scripts/guard-url.mjs";
import { runInventory } from "../skills/database-deslop/scripts/inventory.mjs";
import { lintSql } from "../skills/database-deslop/scripts/migration-lint.mjs";
import { runScan } from "../skills/database-deslop/scripts/scan.mjs";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deslop-test-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 1. inventory.mjs
// ---------------------------------------------------------------------------
test("inventory detects stack and routes only matching reference packs", () => {
  withTempDir((dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: {
          "drizzle-orm": "^0.38.0",
          pg: "^8.13.0",
          next: "^15.0.0",
        },
        devDependencies: {
          "drizzle-kit": "^0.30.0",
        },
      })
    );
    fs.writeFileSync(path.join(dir, "drizzle.config.ts"), `export default { dialect: "postgresql" };`);
    fs.writeFileSync(path.join(dir, "docker-compose.yml"), `services:\n  db:\n    image: postgres:16-alpine\n`);
    fs.mkdirSync(path.join(dir, "drizzle"));
    fs.writeFileSync(path.join(dir, ".deslop.md"), "# Prod DB notes\n");
    // Ensure .env secrets are never read or returned
    fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgres://secret:supersecret@prod.example.com/app\n");

    const inv = runInventory(dir);
    assert.deepEqual(inv.engines, ["postgres"]);
    assert.ok(inv.recommendedPacks.includes("references/core-patterns.md"));
    assert.ok(inv.recommendedPacks.includes("references/engine/postgres.md"));
    assert.ok(inv.recommendedPacks.includes("references/orm/drizzle.md"));
    assert.ok(inv.recommendedPacks.includes("references/driver/pg-postgresjs.md"));
    assert.ok(inv.recommendedPacks.includes("references/runtime/runtimes.md"));
    assert.ok(!inv.recommendedPacks.includes("references/engine/mysql.md"));
    assert.ok(!inv.recommendedPacks.includes("references/orm/prisma.md"));
    assert.deepEqual(inv.contextCards, [".deslop.md"]);
    assert.ok(!JSON.stringify(inv).includes("supersecret"), "inventory must never read .env secrets");
  });
});

// ---------------------------------------------------------------------------
// 2. scan.mjs — buggy fixtures vs clean twin controls
// ---------------------------------------------------------------------------
test("scan catches high-signal TS defects and emits zero noise on clean twins", () => {
  withTempDir((dir) => {
    const buggy = path.join(dir, "buggy.ts");
    fs.writeFileSync(
      buggy,
      `
import Database from "better-sqlite3";
const db = new Database(":memory:");

export async function badTx(tenantId: string | undefined, items: string[], userInput: string) {
  await prisma.$transaction(async (tx) => {
    await tx.order.create({ data: { tenantId } });
    await prisma.balance.update({ where: { id: 1 }, data: { amount: 0 } });
    items.forEach(async (item) => {
      await tx.item.create({ data: { item } });
    });
  });

  await drizzleDb.delete(tasks).where(tenantId ? eq(tasks.tenantId, tenantId) : undefined);
  await drizzleDb.execute(sql.raw("SELECT * FROM users WHERE name = '" + userInput + "'"));
  await drizzleDb.insert(users).values({ email: "a@b.com" }).onConflictDoNothing().returning();
  await pool.query("BEGIN");

  const runSyncBad = db.transaction(async () => {
    await Promise.resolve();
  });

  const cfg = { ssl: { rejectUnauthorized: false }, synchronize: true };
  return { runSyncBad, cfg };
}
`
    );

    const clean = path.join(dir, "clean.ts");
    fs.writeFileSync(
      clean,
      `
import Database from "better-sqlite3";
const db = new Database(":memory:");

export async function goodTx(tenantId: string, items: string[], email: string) {
  await prisma.$transaction(async (tx) => {
    await tx.order.create({ data: { tenantId } });
    await tx.balance.update({ where: { id: 1, tenantId }, data: { amount: 0 } });
    for (const item of items) {
      await tx.item.create({ data: { item, tenantId } });
    }
  });

  // Safe static literal in sql.raw and concrete where predicate
  await drizzleDb.delete(tasks).where(eq(tasks.tenantId, tenantId));
  await drizzleDb.execute(sql.raw("SELECT 1"));

  const runSyncGood = db.transaction(() => {
    db.prepare("insert into log (msg) values (?)").run(email);
  });

  const cfg = { ssl: { rejectUnauthorized: true }, synchronize: false };
  return { runSyncGood, cfg };
}
`
    );

    const buggyRes = runScan({ root: dir, targets: ["buggy.ts"] });
    const rules = new Set(buggyRes.findings.map((f) => f.rule));
    assert.ok(rules.has("tx-escape"), "should catch outer handle, forEach(async), better-sqlite3 async tx, pool.query BEGIN");
    assert.ok(rules.has("undefined-filter"), "should catch ternary-to-undefined .where()");
    assert.ok(rules.has("raw-sql-injection"), "should catch interpolated sql.raw()");
    assert.ok(rules.has("upsert-mismatch"), "should catch onConflictDoNothing().returning()");
    assert.ok(rules.has("tls-disabled"), "should catch rejectUnauthorized: false");
    assert.ok(rules.has("auto-sync-prod"), "should catch synchronize: true");

    const cleanRes = runScan({ root: dir, targets: ["clean.ts"] });
    assert.deepEqual(cleanRes.findings, [], `Clean twin should produce 0 leads, got: ${JSON.stringify(cleanRes.findings)}`);
  });
});

// ---------------------------------------------------------------------------
// 3. migration-lint.mjs — buggy vs clean migrations (with same-file CREATE TABLE awareness)
// ---------------------------------------------------------------------------
test("migration-lint flags unsafe Postgres & MySQL DDL and passes safe migrations", () => {
  const badPg = `
SET LOCAL lock_timeout = '2s';
CREATE INDEX orders_tenant_idx ON orders (tenant_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_status_idx ON orders (status);
ALTER TABLE orders ADD CONSTRAINT IF NOT EXISTS orders_pos CHECK (total >= 0);
CREATE POLICY IF NOT EXISTS p_ord ON orders FOR ALL USING (true);
ALTER TABLE orders ADD COLUMN phone TEXT NOT NULL;
ALTER TABLE orders ADD COLUMN total_dup BIGINT GENERATED ALWAYS AS (total * 2) STORED;
ALTER TABLE orders DROP COLUMN legacy_name;
ALTER TABLE orders ADD COLUMN display_name TEXT;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
`;
  const pgRes = lintSql(badPg, "0002_bad.sql", "postgres");
  const pgRules = new Set(pgRes.findings.map((f) => f.rule));
  assert.ok(pgRules.has("pg-set-local-outside-tx"));
  assert.ok(pgRules.has("pg-index-blocking"));
  assert.ok(pgRules.has("pg-concurrently-if-not-exists"));
  assert.ok(pgRules.has("pg-unsupported-if-not-exists"));
  assert.ok(pgRules.has("pg-not-null-no-default"));
  assert.ok(pgRules.has("pg-stored-generated-rewrite"));
  assert.ok(pgRules.has("ddl-drop-and-add"));
  assert.ok(pgRules.has("pg-rls-no-force"));

  // Clean greenfield migration: CREATE TABLE + CREATE INDEX + ENABLE & FORCE RLS -> 0 findings!
  const cleanGreenfieldPg = `
CREATE TABLE invoices (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL,
  total_cents BIGINT NOT NULL CHECK (total_cents >= 0)
);
CREATE INDEX invoices_tenant_idx ON invoices (tenant_id);
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
`;
  const cleanGreenRes = lintSql(cleanGreenfieldPg, "0001_init.sql", "postgres");
  assert.deepEqual(cleanGreenRes.findings, [], `Greenfield init migration should have 0 findings: ${JSON.stringify(cleanGreenRes.findings)}`);

  // Clean existing-table Postgres migration using lock_timeout + NOT VALID + CONCURRENTLY
  const cleanAlterPg = `
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN note TEXT DEFAULT '' NOT NULL;
ALTER TABLE orders ADD CONSTRAINT orders_total_chk CHECK (total_cents >= 0) NOT VALID;
COMMIT;
ALTER TABLE orders VALIDATE CONSTRAINT orders_total_chk;
CREATE INDEX CONCURRENTLY orders_created_idx ON orders (created_at);
`;
  const cleanAlterRes = lintSql(cleanAlterPg, "0003_safe.sql", "postgres");
  assert.deepEqual(cleanAlterRes.findings, [], `Safe alter migration should have 0 findings: ${JSON.stringify(cleanAlterRes.findings)}`);

  // MariaDB hallucinations on MySQL 8
  const badMysql = `
CREATE TABLE logs (id BIGINT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(255)) ENGINE=MyISAM DEFAULT CHARSET=utf8;
CREATE INDEX IF NOT EXISTS logs_msg_idx ON logs (msg);
ALTER TABLE logs ADD COLUMN IF NOT EXISTS extra TEXT;
INSERT INTO logs (msg) VALUES ('hi') RETURNING id;
`;
  const mysqlRes = lintSql(badMysql, "0001_mysql.sql", "mysql");
  const mysqlRules = new Set(mysqlRes.findings.map((f) => f.rule));
  assert.ok(mysqlRules.has("mysql-non-innodb"));
  assert.ok(mysqlRules.has("mysql-utf8mb3"));
  assert.ok(mysqlRules.has("mysql-mariadb-only"));
});

// ---------------------------------------------------------------------------
// 4. guard-url.mjs — blocks non-local destructive commands & redacts secrets
// ---------------------------------------------------------------------------
test("guard-url blocks non-local destructive commands without leaking credentials", () => {
  const blocked = checkCommand({
    command: "npx prisma migrate reset --force",
    env: { DATABASE_URL: "postgres://admin:TopSecretPass123@ep-cool-prod.us-east-2.aws.neon.tech:5432/neondb?sslmode=require" },
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reason.includes("ep-cool-prod.us-east-2.aws.neon.tech"));
  assert.ok(!blocked.reason.includes("TopSecretPass123"), "guard-url must NEVER print passwords");
  assert.ok(!blocked.reason.includes("admin"), "guard-url must NEVER print usernames");

  const allowedLocal = checkCommand({
    command: "npx prisma migrate reset --force",
    env: { DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:55432/app" },
  });
  assert.equal(allowedLocal.allowed, true);

  const allowedReadOnlyProd = checkCommand({
    command: "npx prisma migrate status",
    env: { DATABASE_URL: "postgres://admin:secret@prod.rds.amazonaws.com:5432/app" },
  });
  assert.equal(allowedReadOnlyProd.allowed, true);

  const blockedEmbedded = checkCommand({
    command: `psql "postgres://root:pw@db.supabase.co:5432/postgres" -c "DROP SCHEMA public CASCADE"`,
    env: {},
  });
  assert.equal(blockedEmbedded.allowed, false);
  assert.ok(!blockedEmbedded.reason.includes("pw"));
});

// ---------------------------------------------------------------------------
// 5. Executable TypeScript / Node runtime boundary claims
// ---------------------------------------------------------------------------
test("node:sqlite defaults and JS runtime boundary claims hold on this Node version", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");

  // Claim: node:sqlite enables foreign_keys=1 by default
  const fk = db.prepare("pragma foreign_keys").get();
  assert.equal(fk.foreign_keys, 1, "node:sqlite enables foreign_keys=1 by default");

  // Claim: >2^53 integer throws in node:sqlite unless readBigInts: true is set
  db.exec("create table bigs (id integer primary key) strict; insert into bigs (id) values (9007199254740993);");
  assert.throws(
    () => db.prepare("select id from bigs").get(),
    RangeError,
    "node:sqlite throws RangeError on >2^53 integer without readBigInts"
  );
  const stmtBig = db.prepare("select id from bigs");
  stmtBig.setReadBigInts(true);
  assert.equal(stmtBig.get().id, 9007199254740993n);
  db.close();

  // Claim: JSON.stringify throws on BigInt without a replacer/conversion
  assert.throws(() => JSON.stringify({ id: 9007199254740993n }), TypeError);

  // Claim: JS Date truncates Postgres microsecond timestamps to milliseconds
  const pgMicros = "2026-03-01T00:00:00.000499Z";
  assert.equal(new Date(pgMicros).toISOString(), "2026-03-01T00:00:00.000Z");
});
