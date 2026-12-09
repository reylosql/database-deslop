#!/usr/bin/env node
/**
 * Zero-dependency stack inventory for database-deslop.
 * Inspects package manifests, ORM/runtime configs, and CI/Compose images
 * (NEVER reads .env* secret values) and outputs the exact stack packs to load.
 */

import fs from "node:fs";
import path from "node:path";

const ORM_PKGS = [
  "@prisma/client",
  "prisma",
  "drizzle-orm",
  "drizzle-kit",
  "kysely",
  "knex",
  "typeorm",
  "sequelize",
  "@mikro-orm/core",
  "reylo",
];

const DRIVER_PKGS = [
  "pg",
  "postgres",
  "@neondatabase/serverless",
  "@vercel/postgres",
  "mysql2",
  "better-sqlite3",
  "@libsql/client",
];

const RUNTIME_PKGS = [
  "next",
  "wrangler",
  "@cloudflare/workers-types",
  "@sveltejs/kit",
  "nitro",
];

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readJsonSafe(filePath) {
  const txt = readTextSafe(filePath);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

function collectPackageJsons(root) {
  const results = [];
  const rootPkg = path.join(root, "package.json");
  if (fs.existsSync(rootPkg)) results.push(rootPkg);

  for (const sub of ["apps", "packages", "services", "api", "web", "server"]) {
    const dir = path.join(root, sub);
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const p = path.join(dir, ent.name, "package.json");
      if (fs.existsSync(p)) results.push(p);
    }
  }
  return results;
}

function resolveInstalledVersion(root, pkgName, lockJson) {
  const nmPkg = readJsonSafe(path.join(root, "node_modules", pkgName, "package.json"));
  if (nmPkg?.version) return nmPkg.version;
  if (lockJson?.packages?.[`node_modules/${pkgName}`]?.version) {
    return lockJson.packages[`node_modules/${pkgName}`].version;
  }
  if (lockJson?.dependencies?.[pkgName]?.version) {
    return lockJson.dependencies[pkgName].version;
  }
  return null;
}

function detectEngineImages(root) {
  const images = [];
  const candidates = [];
  for (const name of [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
  ]) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) candidates.push(p);
  }
  const wfDir = path.join(root, ".github", "workflows");
  if (fs.existsSync(wfDir)) {
    try {
      for (const f of fs.readdirSync(wfDir)) {
        if (f.endsWith(".yml") || f.endsWith(".yaml")) {
          candidates.push(path.join(wfDir, f));
        }
      }
    } catch {
      // ignore
    }
  }

  const imageRe = /image:\s*['"]?((?:[\w.-]+\/)?(?:postgres|pgvector\/pgvector|postgis\/postgis|mysql|mariadb)[^'"\s]*)['"]?/gi;
  for (const file of candidates) {
    const txt = readTextSafe(file);
    if (!txt) continue;
    let m;
    while ((m = imageRe.exec(txt)) !== null) {
      images.push({
        file: path.relative(root, file),
        image: m[1],
      });
    }
  }
  return images;
}

function findMigrationDirs(root) {
  const known = [
    "prisma/migrations",
    "drizzle",
    "migrations",
    "db/migrations",
    "src/db/migrations",
    "src/migrations",
    "sql/migrations",
  ];
  return known.filter((rel) => fs.existsSync(path.join(root, rel)));
}

function inspectPrisma(root) {
  for (const rel of ["prisma/schema.prisma", "schema.prisma"]) {
    const txt = readTextSafe(path.join(root, rel));
    if (!txt) continue;
    const providerMatch = txt.match(/datasource\s+\w+\s*\{[\s\S]*?provider\s*=\s*"([^"]+)"/);
    const strictUndefined = /strictUndefinedChecks/.test(txt);
    return {
      file: rel,
      provider: providerMatch ? providerMatch[1] : null,
      strictUndefinedChecks: strictUndefined,
    };
  }
  return null;
}

function inspectDrizzleConfig(root) {
  for (const name of [
    "drizzle.config.ts",
    "drizzle.config.mts",
    "drizzle.config.js",
    "drizzle.config.mjs",
  ]) {
    const txt = readTextSafe(path.join(root, name));
    if (!txt) continue;
    const dialectMatch = txt.match(/dialect\s*:\s*['"]([^'"]+)['"]/);
    return {
      file: name,
      dialect: dialectMatch ? dialectMatch[1] : null,
    };
  }
  return null;
}

function inspectWrangler(root) {
  for (const name of ["wrangler.toml", "wrangler.json", "wrangler.jsonc"]) {
    const txt = readTextSafe(path.join(root, name));
    if (!txt) continue;
    return {
      file: name,
      hyperdrive: /hyperdrive/i.test(txt),
      d1: /d1_databases/i.test(txt),
    };
  }
  return null;
}

function detectNodeSqlite(root) {
  const srcDir = path.join(root, "src");
  const start = fs.existsSync(srcDir) ? srcDir : root;
  const stack = [start];
  let visited = 0;
  while (stack.length && visited < 300) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "dist") continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (/\.(?:ts|tsx|mts|js|mjs|cjs)$/.test(ent.name)) {
        visited++;
        const txt = readTextSafe(full);
        if (txt && /['"]node:sqlite['"]/.test(txt)) return true;
      }
    }
  }
  return false;
}

export function runInventory(rootDir) {
  const root = path.resolve(rootDir || process.cwd());
  const lockJson = readJsonSafe(path.join(root, "package-lock.json"));
  const pkgFiles = collectPackageJsons(root);

  const declared = {};
  for (const file of pkgFiles) {
    const pkg = readJsonSafe(file);
    if (!pkg) continue;
    for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
      const deps = pkg[section];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, range] of Object.entries(deps)) {
        if (!declared[name]) {
          declared[name] = {
            range: String(range),
            installed: resolveInstalledVersion(root, name, lockJson),
          };
        }
      }
    }
  }

  const pick = (names) => {
    const out = {};
    for (const n of names) {
      if (declared[n]) out[n] = declared[n];
    }
    return out;
  };

  const orms = pick(ORM_PKGS);
  const drivers = pick(DRIVER_PKGS);
  const runtimes = pick(RUNTIME_PKGS);
  const usesNodeSqlite = detectNodeSqlite(root);
  if (usesNodeSqlite) {
    drivers["node:sqlite"] = { range: "built-in", installed: process.version };
  }

  const prisma = inspectPrisma(root);
  const drizzle = inspectDrizzleConfig(root);
  const wrangler = inspectWrangler(root);
  const hasReyloConfig = fs.existsSync(path.join(root, ".reylo.yaml"));
  const images = detectEngineImages(root);
  const migrationDirs = findMigrationDirs(root);
  const contextCards = [".deslop.md", "DATABASE.md"].filter((f) =>
    fs.existsSync(path.join(root, f))
  );

  // Infer engines
  const engines = new Set();
  if (drivers.pg || drivers.postgres || drivers["@neondatabase/serverless"] || drivers["@vercel/postgres"]) {
    engines.add("postgres");
  }
  if (drivers.mysql2) engines.add("mysql");
  if (drivers["better-sqlite3"] || drivers["@libsql/client"] || drivers["node:sqlite"]) {
    engines.add("sqlite");
  }
  if (prisma?.provider) {
    if (prisma.provider.includes("postgres")) engines.add("postgres");
    if (prisma.provider.includes("mysql")) engines.add("mysql");
    if (prisma.provider.includes("sqlite")) engines.add("sqlite");
  }
  if (drizzle?.dialect) {
    if (drizzle.dialect.includes("postgres")) engines.add("postgres");
    if (drizzle.dialect.includes("mysql")) engines.add("mysql");
    if (drizzle.dialect.includes("sqlite") || drizzle.dialect.includes("turso")) engines.add("sqlite");
  }
  if (wrangler?.d1) engines.add("sqlite");
  if (wrangler?.hyperdrive) engines.add("postgres");
  for (const img of images) {
    if (/postgres|pgvector|postgis/i.test(img.image)) engines.add("postgres");
    if (/mysql|mariadb/i.test(img.image)) engines.add("mysql");
  }

  // Compute exact recommended reference packs
  const packs = ["references/core-patterns.md"];
  for (const eng of ["postgres", "mysql", "sqlite"]) {
    if (engines.has(eng)) packs.push(`references/engine/${eng}.md`);
  }
  if (orms["@prisma/client"] || orms.prisma || prisma) packs.push("references/orm/prisma.md");
  if (orms["drizzle-orm"] || orms["drizzle-kit"] || drizzle) packs.push("references/orm/drizzle.md");
  if (orms.kysely || orms.knex) packs.push("references/orm/kysely-knex.md");
  if (orms.typeorm || orms.sequelize || orms["@mikro-orm/core"]) {
    packs.push("references/orm/typeorm-sequelize-mikro.md");
  }
  if (orms.reylo || hasReyloConfig) packs.push("references/orm/reylo.md");

  if (drivers.pg || drivers.postgres || drivers["@neondatabase/serverless"] || drivers["@vercel/postgres"]) {
    packs.push("references/driver/pg-postgresjs.md");
  }
  if (drivers.mysql2) packs.push("references/driver/mysql2.md");
  if (drivers["better-sqlite3"] || drivers["@libsql/client"] || drivers["node:sqlite"]) {
    packs.push("references/driver/sqlite-drivers.md");
  }
  if (
    runtimes.next ||
    runtimes.wrangler ||
    runtimes["@cloudflare/workers-types"] ||
    wrangler ||
    drivers["@neondatabase/serverless"] ||
    drivers["@vercel/postgres"]
  ) {
    packs.push("references/runtime/runtimes.md");
  }

  return {
    root,
    engines: [...engines],
    orms,
    drivers,
    runtimes,
    configs: { prisma, drizzle, wrangler, hasReyloConfig },
    images,
    migrationDirs,
    contextCards,
    recommendedPacks: packs,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node inventory.mjs [repo-root] [--json]");
    process.exit(0);
  }
  const asJson = args.includes("--json");
  const positional = args.filter((a) => !a.startsWith("-"));
  const result = runInventory(positional[0] || process.cwd());

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Root: ${result.root}`);
  console.log(`Engines: ${result.engines.length ? result.engines.join(", ") : "(unknown)"}`);
  const fmtDeps = (obj) =>
    Object.entries(obj)
      .map(([k, v]) => `${k}@${v.installed || v.range}`)
      .join(", ") || "(none)";
  console.log(`ORMs / Query layers: ${fmtDeps(result.orms)}`);
  console.log(`Drivers: ${fmtDeps(result.drivers)}`);
  console.log(`Runtimes: ${fmtDeps(result.runtimes)}`);
  if (result.images.length) {
    console.log(
      `Container images: ${result.images.map((i) => `${i.image} (${i.file})`).join(", ")}`
    );
  }
  if (result.configs.prisma) {
    console.log(
      `Prisma schema: ${result.configs.prisma.file} (provider=${result.configs.prisma.provider}, strictUndefinedChecks=${result.configs.prisma.strictUndefinedChecks})`
    );
  }
  if (result.configs.wrangler) {
    console.log(
      `Wrangler: ${result.configs.wrangler.file} (hyperdrive=${result.configs.wrangler.hyperdrive}, d1=${result.configs.wrangler.d1})`
    );
  }
  console.log(
    `Migration dirs: ${result.migrationDirs.length ? result.migrationDirs.join(", ") : "(none detected)"}`
  );
  if (result.contextCards.length) {
    console.log(`Context cards found (read first): ${result.contextCards.join(", ")}`);
  }
  console.log("Recommended stack packs:");
  for (const p of result.recommendedPacks) {
    console.log(`  - ${p}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) main();
