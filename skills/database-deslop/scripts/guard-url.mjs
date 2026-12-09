#!/usr/bin/env node
/**
 * Zero-dependency destructive database command URL guard for database-deslop.
 * Refuses (exit 2) destructive DB commands targeting any non-local host without
 * ever printing credentials, passwords, or query strings.
 */

import fs from "node:fs";
import path from "node:path";

const DESTRUCTIVE_PATTERNS = [
  { name: "prisma migrate reset", re: /\bprisma\s+migrate\s+reset\b/i },
  { name: "prisma db push", re: /\bprisma\s+db\s+push\b/i },
  { name: "--accept-data-loss", re: /--accept-data-loss\b/i },
  { name: "--force-reset", re: /--force-reset\b/i },
  { name: "drizzle-kit push", re: /\bdrizzle-kit\s+push\b/i },
  { name: "drizzle-kit drop", re: /\bdrizzle-kit\s+drop\b/i },
  { name: "typeorm schema:drop", re: /\bschema:drop\b/i },
  { name: "knex rollback --all", re: /\bknex\s+migrate:rollback\b[^\n]*--all\b/i },
  { name: "DROP DATABASE/SCHEMA", re: /\bDROP\s+(?:DATABASE|SCHEMA)\b/i },
  { name: "TRUNCATE TABLE", re: /\bTRUNCATE\s+(?:TABLE\s+)?["`\w.]+/i },
];

const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
  "host.docker.internal",
]);

const CONTAINER_SERVICE_HOSTS = new Set([
  "postgres",
  "postgresql",
  "pg",
  "mysql",
  "mariadb",
  "db",
  "database",
]);

function isLocalHost(host) {
  if (!host) return true;
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (LOCAL_HOSTS.has(h) || LOCAL_HOSTS.has(`[${h}]`)) return true;
  if (CONTAINER_SERVICE_HOSTS.has(h)) return true;
  if (h.endsWith(".local") || h.endsWith(".localhost")) return true;
  if (h.startsWith("/")) return true; // unix socket path
  return false;
}

function redactUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname || "(local)";
    const port = u.port ? `:${u.port}` : "";
    const db = u.pathname && u.pathname !== "/" ? u.pathname : "";
    return { scheme: u.protocol.replace(/:$/, ""), host, redacted: `${u.protocol}//${host}${port}${db}` };
  } catch {
    return { scheme: "unknown", host: null, redacted: "<unparseable-url-redacted>" };
  }
}

function extractTargets(cmd, explicitUrl, env) {
  const targets = [];

  if (explicitUrl) {
    targets.push({ source: "--url", ...redactUrl(explicitUrl) });
  }

  // Embedded DB URLs in the command string
  const urlRe = /\b(?:postgres(?:ql)?|mysql2?|mariadb|libsql|sqlite):\/\/[^\s'"`]+/gi;
  let m;
  while ((m = urlRe.exec(cmd)) !== null) {
    targets.push({ source: "command-url", ...redactUrl(m[0]) });
  }

  // Explicit CLI host flags (-h host / --host host / --host=host)
  const hostFlagRe = /(?:^|\s)(?:-h|--host)(?:=|\s+)([^\s'"`]+)/g;
  while ((m = hostFlagRe.exec(cmd)) !== null) {
    const h = m[1];
    targets.push({ source: "--host", scheme: "cli", host: h, redacted: `host:${h}` });
  }

  // Fall back to environment variables only when command didn't specify a target explicitly
  if (targets.length === 0 && env) {
    for (const key of ["DATABASE_URL", "DIRECT_URL", "POSTGRES_URL", "MYSQL_URL", "PGHOST"]) {
      const val = env[key];
      if (!val) continue;
      if (key === "PGHOST") {
        targets.push({ source: key, scheme: "postgres", host: val, redacted: `PGHOST=${val}` });
      } else if (/^file:|\.sqlite\b|\.db\b|^:memory:$/i.test(val)) {
        targets.push({ source: key, scheme: "sqlite", host: "localhost", redacted: "sqlite:<local-file>" });
      } else {
        targets.push({ source: key, ...redactUrl(val) });
      }
    }
  }

  return targets;
}

export function checkCommand({ command = "", url = null, env = process.env } = {}) {
  const matched = DESTRUCTIVE_PATTERNS.filter((p) => p.re.test(command)).map((p) => p.name);
  if (matched.length === 0) {
    return { allowed: true, reason: "Command is not classified as destructive", matched: [], blockedTargets: [] };
  }

  const targets = extractTargets(command, url, env);
  const blockedTargets = targets.filter((t) => t.host === null || !isLocalHost(t.host));

  if (blockedTargets.length > 0) {
    return {
      allowed: false,
      reason: `Refusing destructive command (${matched.join(", ")}) targeting non-local host: ${blockedTargets
        .map((t) => `${t.redacted} [${t.source}]`)
        .join(", ")}`,
      matched,
      blockedTargets,
    };
  }

  return {
    allowed: true,
    reason: targets.length
      ? `Destructive command (${matched.join(", ")}) targets local host only`
      : `Destructive command (${matched.join(", ")}) has no remote target detected`,
    matched,
    blockedTargets: [],
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node guard-url.mjs --cmd \"<command>\" [--url \"<url>\"] [--json]");
    console.log("       node guard-url.mjs --stdin-hook < hook-event.json");
    process.exit(0);
  }

  let command = "";
  let url = null;
  let asJson = false;
  let stdinHook = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--cmd" && args[i + 1] !== undefined) command = args[++i];
    else if (a === "--url" && args[i + 1] !== undefined) url = args[++i];
    else if (a === "--json") asJson = true;
    else if (a === "--stdin-hook") stdinHook = true;
  }

  if (stdinHook) {
    try {
      const raw = fs.readFileSync(0, "utf8");
      const payload = JSON.parse(raw || "{}");
      command = payload?.tool_input?.command || payload?.command || "";
    } catch {
      process.exit(0);
    }
  }

  const res = checkCommand({ command, url, env: process.env });
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else if (!res.allowed) {
    console.error(`BLOCKED: ${res.reason}`);
  } else {
    console.log(`OK: ${res.reason}`);
  }
  process.exit(res.allowed ? 0 : 2);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) main();
