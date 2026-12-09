#!/usr/bin/env node
/**
 * Zero-dependency static candidate scanner for database-deslop.
 * Emits high-signal file:line leads for an agent to verify or refute with a counterexample.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  "coverage",
  ".svelte-kit",
  "generated",
]);

function collectFiles(targetPath, out) {
  let stat;
  try {
    stat = fs.statSync(targetPath);
  } catch {
    return;
  }
  if (stat.isFile()) {
    const ext = path.extname(targetPath);
    if (CODE_EXTS.has(ext) && !targetPath.endsWith(".d.ts")) {
      out.push(targetPath);
    }
    return;
  }
  if (!stat.isDirectory()) return;
  const base = path.basename(targetPath);
  if (SKIP_DIRS.has(base)) return;
  for (const ent of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
    collectFiles(path.join(targetPath, ent.name), out);
  }
}

function getDiffFiles(root, baseRef) {
  const args = ["diff", "--name-only", "--diff-filter=ACMR", `${baseRef}...HEAD`];
  let out;
  try {
    out = execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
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
    .filter(Boolean)
    .map((rel) => path.resolve(root, rel))
    .filter((f) => fs.existsSync(f) && CODE_EXTS.has(path.extname(f)) && !f.endsWith(".d.ts"));
}

function stripLineComment(line) {
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const prev = i > 0 ? line[i - 1] : "";
    if (ch === "'" && !inDouble && !inTemplate && prev !== "\\") inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inTemplate && prev !== "\\") inDouble = !inDouble;
    else if (ch === "`" && !inSingle && !inDouble && prev !== "\\") inTemplate = !inTemplate;
    else if (ch === "/" && line[i + 1] === "/" && !inSingle && !inDouble && !inTemplate) {
      return line.slice(0, i);
    }
  }
  return line;
}

function findOuterHandleInTx(lines, relPath, findings) {
  // Match common TS transaction callback openings:
  //   db.transaction(async (tx) => {
  //   prisma.$transaction(async (tx) => {
  //   sql.begin(async (tx) => {
  //   dataSource.transaction(async (manager) => {
  //   knex.transaction(async (trx) => {
  const txOpenRe =
    /\b([A-Za-z_$][\w$]*)\s*\.\s*(?:\$?transaction|begin|transactional)\s*\(\s*(?:async\s*)?\(\s*([A-Za-z_$][\w$]*)(?:\s*:[^,)]+)?\s*(?:,|\))/;

  let i = 0;
  while (i < lines.length) {
    const code = stripLineComment(lines[i]);
    const m = code.match(txOpenRe);
    if (!m) {
      i++;
      continue;
    }
    const outerName = m[1];
    const txName = m[2];
    if (outerName === txName || outerName === "this") {
      i++;
      continue;
    }

    // Walk balanced braces starting at the callback body
    let depth = 0;
    let started = false;
    const outerCallRe = new RegExp(
      `\\b${outerName}\\s*(?:\\.\\s*(?!transaction\\b|\\$transaction\\b|begin\\b|transactional\\b)[A-Za-z_$][\\w$]*|\\()`
    );
    const reyloRunRe = new RegExp(`\\.run(?:Sync)?\\s*\\(\\s*${outerName}\\b`);

    for (let j = i; j < Math.min(lines.length, i + 250); j++) {
      const ln = stripLineComment(lines[j]);
      for (let k = 0; k < ln.length; k++) {
        if (ln[k] === "{") {
          depth++;
          started = true;
        } else if (ln[k] === "}") {
          depth--;
        }
      }
      if (j > i && started && depth > 0) {
        if (reyloRunRe.test(ln) || outerCallRe.test(ln)) {
          findings.push({
            file: relPath,
            line: j + 1,
            rule: "tx-escape",
            severity: "high",
            snippet: lines[j].trim().slice(0, 140),
            note: `Outer handle '${outerName}' referenced inside '${txName}' transaction callback`,
          });
        }
        if (/\.forEach\s*\(\s*async\b/.test(ln)) {
          findings.push({
            file: relPath,
            line: j + 1,
            rule: "tx-escape",
            severity: "high",
            snippet: lines[j].trim().slice(0, 140),
            note: "forEach(async ...) inside transaction callback returns before writes settle",
          });
        }
      }
      if (started && depth <= 0) {
        i = j;
        break;
      }
    }
    i++;
  }
}

export function scanFile(filePath, rootDir) {
  const relPath = path.relative(rootDir, filePath);
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  const findings = [];

  const importsBetterSqlite3 = /['"](?:better-sqlite3|drizzle-orm\/better-sqlite3)['"]/.test(text);
  const isTestFile = /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(
    relPath
  );

  // Line-by-line rules (skipping block comments)
  let inBlockComment = false;
  for (let idx = 0; idx < lines.length; idx++) {
    let raw = lines[idx];
    if (inBlockComment) {
      const end = raw.indexOf("*/");
      if (end === -1) continue;
      raw = raw.slice(end + 2);
      inBlockComment = false;
    }
    while (raw.includes("/*")) {
      const start = raw.indexOf("/*");
      const end = raw.indexOf("*/", start + 2);
      if (end === -1) {
        raw = raw.slice(0, start);
        inBlockComment = true;
        break;
      }
      raw = raw.slice(0, start) + raw.slice(end + 2);
    }

    const code = stripLineComment(raw);
    const trimmed = lines[idx].trim().slice(0, 140);
    const lineNo = idx + 1;

    // 1. Unsafe raw SQL calls with interpolation, concatenation, or non-literal arg
    const rawCall = code.match(
      /\b(?:\$(?:query|execute)RawUnsafe|Prisma\.raw|sql\.(?:raw|unsafe)|(?:sequelize|Sequelize)\.literal|knex\.raw)\s*\((.*)/
    );
    if (rawCall) {
      const arg = rawCall[1];
      const isPureStaticLiteral = /^\s*(?:"[^"]*"|'[^']*'|`[^`$]*`)\s*[,)]/.test(arg);
      if (!isPureStaticLiteral) {
        findings.push({
          file: relPath,
          line: lineNo,
          rule: "raw-sql-injection",
          severity: "high",
          snippet: trimmed,
          note: "Unsafe/raw SQL call with non-literal argument — verify parameterization or strict allowlist",
        });
      }
    }

    // 2. Drizzle .where(undefined) or conditional ternary returning undefined
    if (/\.where\s*\(\s*(?:undefined\b|[^;]*\?[^;]*:\s*undefined\b)/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "undefined-filter",
        severity: "high",
        snippet: trimmed,
        note: ".where(...) can evaluate to undefined and silently drop the WHERE predicate",
      });
    }

    // 3. better-sqlite3 async transaction callback
    if (importsBetterSqlite3 && /\.transaction\s*\(\s*async\b/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "tx-escape",
        severity: "high",
        snippet: trimmed,
        note: "async callback passed to better-sqlite3 transaction throws and can auto-commit post-await writes",
      });
    }

    // 4. Disabled TLS certificate verification
    if (/rejectUnauthorized\s*:\s*false\b/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "tls-disabled",
        severity: "high",
        snippet: trimmed,
        note: "TLS certificate verification disabled (rejectUnauthorized: false)",
      });
    }

    // 5. Production schema auto-sync
    if (
      !isTestFile &&
      (/\bsynchronize\s*:\s*true\b/.test(code) ||
        /\.sync\s*\(\s*\{[^}]*\b(?:alter|force)\s*:\s*true\b/.test(code) ||
        /\.updateSchema\s*\(/.test(code))
    ) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "auto-sync-prod",
        severity: "high",
        snippet: trimmed,
        note: "ORM schema auto-sync enabled — verify it cannot run against staging or production",
      });
    }

    // 6. mysql2 multipleStatements: true
    if (!isTestFile && /\bmultipleStatements\s*:\s*true\b/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "raw-sql-injection",
        severity: "medium",
        snippet: trimmed,
        note: "mysql2 multipleStatements: true turns any injection into stacked DDL/DML",
      });
    }

    // 7. pool.query("BEGIN") / START TRANSACTION on pooled handle
    if (/\bpool\.query\s*\(\s*['"`]\s*(?:BEGIN|START\s+TRANSACTION)\b/i.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "tx-escape",
        severity: "high",
        snippet: trimmed,
        note: "Transaction started on pool.query() instead of a single checked-out client",
      });
    }

    // 8. onConflictDoNothing().returning()
    if (/\.onConflictDoNothing\s*\([^)]*\)\s*\.returning\s*\(/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "upsert-mismatch",
        severity: "medium",
        snippet: trimmed,
        note: "onConflictDoNothing().returning() returns [] on existing rows — verify caller handles undefined",
      });
    }

    // 9. INSERT OR REPLACE / REPLACE INTO
    if (/\b(?:INSERT\s+OR\s+REPLACE|REPLACE\s+INTO)\b/i.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "upsert-mismatch",
        severity: "medium",
        snippet: trimmed,
        note: "REPLACE deletes and reinserts rows — check child ON DELETE CASCADE FKs and surrogate PKs",
      });
    }

    // 10. TypeORM @VersionColumn lead
    if (/@VersionColumn\s*\(/.test(code)) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "lost-update",
        severity: "medium",
        snippet: trimmed,
        note: "TypeORM @VersionColumn does not filter .save() by previous version — verify explicit WHERE version check",
      });
    }

    // 11. Mocked DB modules in tests
    if (
      isTestFile &&
      /\b(?:vi|jest)\.mock\s*\(\s*['"`][^'"`]*(?:db|database|prisma|drizzle|pool|knex|kysely)[^'"`]*['"`]/i.test(
        code
      )
    ) {
      findings.push({
        file: relPath,
        line: lineNo,
        rule: "dev-parity",
        severity: "low",
        snippet: trimmed,
        note: "Test mocks database module — verify SQL constraints, triggers, and transactions also run on a real engine",
      });
    }
  }

  // Multi-line transaction handle escape & forEach(async) tracker
  findOuterHandleInTx(lines, relPath, findings);

  return findings;
}

export function runScan({ root = process.cwd(), targets = [], diffBase = null } = {}) {
  const absRoot = path.resolve(root);
  let files = [];
  if (diffBase) {
    files = getDiffFiles(absRoot, diffBase);
  } else if (targets.length) {
    for (const t of targets) {
      collectFiles(path.resolve(absRoot, t), files);
    }
  } else {
    collectFiles(absRoot, files);
  }
  files = [...new Set(files)].sort();

  const findings = [];
  for (const f of files) {
    findings.push(...scanFile(f, absRoot));
  }
  return {
    root: absRoot,
    filesScanned: files.length,
    findings,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scan.mjs [paths...] [--diff <base>] [--root <dir>] [--json] [--fail-on-findings]");
    process.exit(0);
  }
  let diffBase = null;
  let root = process.cwd();
  let asJson = false;
  let failOnFindings = false;
  const targets = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--diff" && args[i + 1]) diffBase = args[++i];
    else if (a === "--root" && args[i + 1]) root = args[++i];
    else if (a === "--json") asJson = true;
    else if (a === "--fail-on-findings") failOnFindings = true;
    else if (!a.startsWith("-")) targets.push(a);
  }

  const res = runScan({ root, targets, diffBase });
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Scanned ${res.filesScanned} file(s); ${res.findings.length} lead(s) to verify:`);
    for (const f of res.findings) {
      console.log(`- ${f.file}:${f.line} [${f.rule}] ${f.note}`);
    }
  }
  if (failOnFindings && res.findings.length > 0) process.exit(1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) main();
