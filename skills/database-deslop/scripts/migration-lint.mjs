#!/usr/bin/env node
/**
 * Zero-dependency SQL migration linter for database-deslop.
 * Checks pending SQL migrations for locking DDL, syntax hallucinations,
 * destructive drop+add pairs, and dialect traps while respecting tables
 * newly created inside the same migration file.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next"]);

function collectSqlFiles(target, out) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return;
  }
  if (stat.isFile()) {
    if (target.endsWith(".sql")) out.push(target);
    return;
  }
  if (!stat.isDirectory()) return;
  for (const ent of fs.readdirSync(target, { withFileTypes: true })) {
    if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
    collectSqlFiles(path.join(target, ent.name), out);
  }
}

function getDiffSqlFiles(root, baseRef) {
  let out;
  try {
    out = execFileSync("git", ["diff", "--name-only", "--diff-filter=ACMR", `${baseRef}...HEAD`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    out = execFileSync("git", ["diff", "--name-only", "--diff-filter=ACMR", baseRef], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.endsWith(".sql"))
    .map((rel) => path.resolve(root, rel))
    .filter((f) => fs.existsSync(f));
}

/**
 * Replace SQL comments and single-quoted string contents with spaces,
 * preserving exact newline positions so line numbers stay 1:1.
 */
function maskSql(sql) {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];
    // Line comment --
    if (ch === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    // Block comment /* ... */
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) {
        out += sql[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < n) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    // Single-quoted string literal '...'
    if (ch === "'") {
      out += "'";
      i++;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += "  ";
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          out += "'";
          i++;
          break;
        }
        out += sql[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function splitStatements(maskedSql) {
  const stmts = [];
  let start = 0;
  let dollarTag = null;
  const n = maskedSql.length;

  for (let i = 0; i < n; i++) {
    if (maskedSql[i] === "$") {
      const m = maskedSql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        if (!dollarTag) dollarTag = tag;
        else if (dollarTag === tag) dollarTag = null;
        i += tag.length - 1;
        continue;
      }
    }
    if (maskedSql[i] === ";" && !dollarTag) {
      const text = maskedSql.slice(start, i);
      if (text.trim()) {
        const leadingWs = text.match(/^\s*/)[0].length;
        const offset = start + leadingWs;
        const line = maskedSql.slice(0, offset).split("\n").length;
        stmts.push({ text: text.trim(), line });
      }
      start = i + 1;
    }
  }
  const tail = maskedSql.slice(start);
  if (tail.trim()) {
    const leadingWs = tail.match(/^\s*/)[0].length;
    const offset = start + leadingWs;
    const line = maskedSql.slice(0, offset).split("\n").length;
    stmts.push({ text: tail.trim(), line });
  }
  return stmts;
}

function normalizeIdent(raw) {
  return raw
    .trim()
    .replace(/^["`\[\s]+|["`\]\s]+$/g, "")
    .split(".")
    .pop()
    .replace(/^["`\[]+|["`\]]+$/g, "")
    .toLowerCase();
}

function detectDialect(maskedSql, requested) {
  if (requested && requested !== "auto") return requested;
  if (/\b(?:ENGINE\s*=\s*|AUTO_INCREMENT|TINYINT|DATETIME\(\d\)|CHARSET\s*=|CHARACTER\s+SET|ALGORITHM\s*=)/i.test(maskedSql)) {
    return "mysql";
  }
  if (/\b(?:PRAGMA\s+|WITHOUT\s+ROWID|AUTOINCREMENT\b|INSERT\s+OR\s+REPLACE)\b/i.test(maskedSql) || /\)\s*STRICT\s*$/im.test(maskedSql)) {
    return "sqlite";
  }
  return "postgres";
}

export function lintSql(sqlText, filePath = "<memory>", requestedDialect = "auto") {
  const masked = maskSql(sqlText);
  const dialect = detectDialect(masked, requestedDialect);
  const stmts = splitStatements(masked);
  const findings = [];

  const createdTables = new Set();
  const droppedColsByTable = new Map();
  const addedColsByTable = new Map();
  const rlsEnabledTables = new Map();
  const rlsForcedTables = new Set();

  let inExplicitTx = false;
  let hasLockTimeout = false;
  const alterExistingLines = [];

  for (const st of stmts) {
    const s = st.text;

    if (/^BEGIN\b(?:\s+TRANSACTION|\s+WORK|\s+IMMEDIATE|\s+DEFERRED)?/i.test(s) || /^START\s+TRANSACTION\b/i.test(s)) {
      inExplicitTx = true;
      continue;
    }
    if (/^(?:COMMIT|ROLLBACK|END)\b/i.test(s)) {
      inExplicitTx = false;
      continue;
    }

    // Track lock_timeout
    if (/\bSET\s+(?:LOCAL\s+)?lock_timeout\b/i.test(s)) {
      hasLockTimeout = true;
    }

    // SET LOCAL outside explicit BEGIN ... COMMIT
    if (dialect === "postgres" && /^SET\s+LOCAL\b/i.test(s) && !inExplicitTx) {
      findings.push({
        file: filePath,
        line: st.line,
        rule: "pg-set-local-outside-tx",
        severity: "high",
        message: "SET LOCAL outside an explicit BEGIN ... COMMIT block has no effect in autocommit mode",
      });
    }

    // Track CREATE TABLE in this migration
    const createTableMatch = s.match(
      /^CREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)/i
    );
    if (createTableMatch) {
      createdTables.add(normalizeIdent(createTableMatch[1]));
      if (dialect === "mysql") {
        if (/\bENGINE\s*=\s*(?:MyISAM|MEMORY)\b/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "mysql-non-innodb",
            severity: "high",
            message: "MySQL non-InnoDB engine skips transactions and foreign keys — use ENGINE=InnoDB",
          });
        }
        if (/\b(?:CHARSET\s*=\s*|CHARACTER\s+SET\s+)utf8\b(?!mb4)/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "mysql-utf8mb3",
            severity: "medium",
            message: "MySQL utf8 is 3-byte utf8mb3 — use utf8mb4 for full Unicode/emoji support",
          });
        }
      }
      continue;
    }

    // CREATE INDEX rules
    const createIdxMatch = s.match(
      /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(IF\s+NOT\s+EXISTS\s+)?(?:[^\s]+\s+)?ON\s+(?:ONLY\s+)?([^\s(]+)/i
    );
    if (createIdxMatch) {
      const hasConcurrently = Boolean(createIdxMatch[1]);
      const hasIfNotExists = Boolean(createIdxMatch[2]);
      const tbl = normalizeIdent(createIdxMatch[3]);

      if (dialect === "postgres") {
        if (hasConcurrently && hasIfNotExists) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-concurrently-if-not-exists",
            severity: "high",
            message: "CREATE INDEX CONCURRENTLY IF NOT EXISTS silently skips INVALID indexes from failed runs — drop first",
          });
        } else if (!hasConcurrently && !createdTables.has(tbl)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-index-blocking",
            severity: "high",
            message: `CREATE INDEX on existing table '${tbl}' without CONCURRENTLY takes a SHARE lock blocking writes`,
          });
        }
      } else if (dialect === "mysql" && hasIfNotExists) {
        findings.push({
          file: filePath,
          line: st.line,
          rule: "mysql-mariadb-only",
          severity: "high",
          message: "CREATE INDEX IF NOT EXISTS is MariaDB syntax and a syntax error on MySQL 8.0/8.4",
        });
      }
      continue;
    }

    // Postgres syntax hallucinations: CREATE POLICY/TYPE IF NOT EXISTS
    if (dialect === "postgres" && /^CREATE\s+(?:POLICY|TYPE)\s+IF\s+NOT\s+EXISTS\b/i.test(s)) {
      findings.push({
        file: filePath,
        line: st.line,
        rule: "pg-unsupported-if-not-exists",
        severity: "high",
        message: "Postgres does not support CREATE POLICY/TYPE IF NOT EXISTS — guard with a pg_policies/pg_type DO block",
      });
    }

    // MySQL MariaDB-only RETURNING
    if (dialect === "mysql" && /^(?:INSERT|UPDATE|DELETE)\b[\s\S]*\bRETURNING\b/i.test(s)) {
      findings.push({
        file: filePath,
        line: st.line,
        rule: "mysql-mariadb-only",
        severity: "high",
        message: "INSERT/UPDATE/DELETE ... RETURNING is MariaDB-only and a syntax error on MySQL 8.0/8.4",
      });
    }

    // SQLite / MySQL REPLACE hazard
    if (/\b(?:INSERT\s+OR\s+REPLACE|REPLACE\s+INTO)\b/i.test(s)) {
      findings.push({
        file: filePath,
        line: st.line,
        rule: "upsert-replace-cascade",
        severity: "medium",
        message: "REPLACE deletes and reinserts matching rows, firing ON DELETE CASCADE on child tables — prefer ON CONFLICT / ON DUPLICATE KEY UPDATE",
      });
    }

    // ALTER TABLE checks
    const alterMatch = s.match(/^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([^\s;]+)/i);
    if (alterMatch) {
      const tbl = normalizeIdent(alterMatch[1]);
      const isExisting = !createdTables.has(tbl);

      if (isExisting) {
        alterExistingLines.push({ line: st.line, table: tbl });
      }

      if (dialect === "postgres") {
        if (/\bADD\s+CONSTRAINT\s+IF\s+NOT\s+EXISTS\b/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-unsupported-if-not-exists",
            severity: "high",
            message: "Postgres does not support ADD CONSTRAINT IF NOT EXISTS — check pg_constraint in a DO block",
          });
        }
        if (
          isExisting &&
          /\bADD\s+(?:CONSTRAINT\s+[^\s]+\s+)?(?:CHECK|FOREIGN\s+KEY)\b/i.test(s) &&
          !/\bNOT\s+VALID\b/i.test(s)
        ) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-constraint-blocking",
            severity: "high",
            message: `Adding CHECK/FOREIGN KEY to existing table '${tbl}' without NOT VALID scans the table under a blocking lock`,
          });
        }
        if (
          isExisting &&
          /\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[^\s,]+\s+[^,;]*\bNOT\s+NULL\b/i.test(s) &&
          !/\bDEFAULT\b/i.test(s) &&
          !/\bGENERATED\b/i.test(s)
        ) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-not-null-no-default",
            severity: "high",
            message: `ADD COLUMN ... NOT NULL without DEFAULT on existing table '${tbl}' fails if the table has any rows`,
          });
        }
        if (isExisting && /\bADD\s+(?:COLUMN\s+)?[^;]*\bGENERATED\s+ALWAYS\s+AS\b[^;]*\bSTORED\b/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-stored-generated-rewrite",
            severity: "high",
            message: `Adding a STORED generated column to existing table '${tbl}' rewrites the entire table under ACCESS EXCLUSIVE`,
          });
        }
        if (isExisting && /\bALTER\s+(?:COLUMN\s+)?[^\s]+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "pg-alter-column-type",
            severity: "medium",
            message: `ALTER COLUMN TYPE on existing table '${tbl}' can rewrite the heap and rebuilds indexes under ACCESS EXCLUSIVE — verify rewrite & index impact`,
          });
        }
        if (/\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(s)) {
          rlsEnabledTables.set(tbl, st.line);
        }
        if (/\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(s)) {
          rlsForcedTables.add(tbl);
        }
      } else if (dialect === "mysql") {
        if (/\bADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\b/i.test(s)) {
          findings.push({
            file: filePath,
            line: st.line,
            rule: "mysql-mariadb-only",
            severity: "high",
            message: "ALTER TABLE ... ADD COLUMN IF NOT EXISTS is MariaDB syntax and a syntax error on MySQL 8.0/8.4",
          });
        }
      }

      if (/\bDROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?[^\s,;]+/i.test(s)) {
        droppedColsByTable.set(tbl, st.line);
      }
      if (/\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?!CONSTRAINT\b|PRIMARY\b|UNIQUE\b|FOREIGN\b|CHECK\b|INDEX\b|KEY\b)[^\s,;]+/i.test(s)) {
        addedColsByTable.set(tbl, st.line);
      }
    }
  }

  // Cross-statement checks within the same migration
  for (const [tbl, dropLine] of droppedColsByTable.entries()) {
    if (addedColsByTable.has(tbl) && !createdTables.has(tbl)) {
      findings.push({
        file: filePath,
        line: dropLine,
        rule: "ddl-drop-and-add",
        severity: "high",
        message: `Table '${tbl}' has both DROP COLUMN and ADD COLUMN in the same migration — verify this is not an accidental ORM rename destroying data`,
      });
    }
  }

  if (dialect === "postgres") {
    for (const [tbl, rlsLine] of rlsEnabledTables.entries()) {
      if (!rlsForcedTables.has(tbl)) {
        findings.push({
          file: filePath,
          line: rlsLine,
          rule: "pg-rls-no-force",
          severity: "medium",
          message: `Table '${tbl}' enables RLS without FORCE ROW LEVEL SECURITY — table owners bypass policies`,
        });
      }
    }
    if (alterExistingLines.length > 0 && !hasLockTimeout) {
      findings.push({
        file: filePath,
        line: alterExistingLines[0].line,
        rule: "pg-alter-no-lock-timeout",
        severity: "medium",
        message: `ALTER TABLE on existing table '${alterExistingLines[0].table}' has no lock_timeout — queued DDL can pile up traffic behind a long query`,
      });
    }
  }

  return { dialect, findings };
}

export function runMigrationLint({ root = process.cwd(), targets = [], diffBase = null, dialect = "auto" } = {}) {
  const absRoot = path.resolve(root);
  let files = [];
  if (diffBase) {
    files = getDiffSqlFiles(absRoot, diffBase);
  } else if (targets.length) {
    for (const t of targets) {
      collectSqlFiles(path.resolve(absRoot, t), files);
    }
  } else {
    for (const dir of ["prisma/migrations", "drizzle", "migrations", "db/migrations", "src/db/migrations"]) {
      collectSqlFiles(path.join(absRoot, dir), files);
    }
  }
  files = [...new Set(files)].sort();

  const findings = [];
  for (const f of files) {
    const rel = path.relative(absRoot, f);
    const sql = fs.readFileSync(f, "utf8");
    const res = lintSql(sql, rel, dialect);
    findings.push(...res.findings);
  }

  return { filesLinted: files.length, findings };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage: node migration-lint.mjs [files-or-dirs...] [--diff <base>] [--dialect postgres|mysql|sqlite|auto] [--root <dir>] [--json]"
    );
    process.exit(0);
  }
  let diffBase = null;
  let root = process.cwd();
  let dialect = "auto";
  let asJson = false;
  const targets = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--diff" && args[i + 1]) diffBase = args[++i];
    else if (a === "--root" && args[i + 1]) root = args[++i];
    else if (a === "--dialect" && args[i + 1]) dialect = args[++i];
    else if (a === "--json") asJson = true;
    else if (!a.startsWith("-")) targets.push(a);
  }

  const res = runMigrationLint({ root, targets, diffBase, dialect });
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.findings.length === 0) {
    console.log(`OK: linted ${res.filesLinted} SQL file(s), 0 findings`);
  } else {
    console.log(`Linted ${res.filesLinted} SQL file(s), ${res.findings.length} finding(s):`);
    for (const f of res.findings) {
      console.log(`- ${f.file}:${f.line} [${f.rule}] ${f.message}`);
    }
  }
  process.exit(res.findings.length > 0 ? 1 : 0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) main();
