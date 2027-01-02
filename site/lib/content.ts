// Pure client- and build-safe metadata, types, and UI constants for the site. No rule prose or extension
// pack Markdown lives here: the skill's own Markdown (`skills/database-deslop/` in this repository)
// is read at build time by `lib/loader.ts`.
import site from '../docs.config.ts';

/** The site's address and repository, from docs.config.ts, the one place each is written. */
export const SITE_URL = site.url;
export const DESLOP_REPO_URL = site.repo;
export const DESLOP_REFS_BASE_URL = `${DESLOP_REPO_URL}/blob/main/skills/database-deslop/references`;

/**
 * How many numbered rules SKILL.md holds, as the page states it. `lib/loader.ts` and
 * `scripts/validate.mjs` fail when the skill's count differs, so the page never goes stale.
 */
export const RULE_COUNT = 33;

/** The line under the landing page's title, and its description: docs.config.ts's. */
export const TAGLINE = site.description!;

/** Every page's link preview (public/og/index.png), with its alternative text. */
export const OG_IMAGE = `${SITE_URL}/og/index.png`;
export const OG_IMAGE_ALT =
  'Database Deslop — red-penned SQL proof flagging an unindexed foreign key, a redundant boolean flag, and a nullable unique constraint';

export type RuleTag = 'audit' | 'design';

export type DeslopRule = {
  number: number;
  slug: string;
  subSlugs: string[];
  title: string;
  tag: RuleTag;
  body: string;
};

export type DeslopCategory = {
  id: string;
  title: string;
  range: string;
  rules: DeslopRule[];
};

export type CodeToken = [text: string, light: string, dark: string];
export type CodeLine = CodeToken[];

export type ExampleLang = 'sql' | 'ts' | 'sh' | 'yaml';

export type HighlightedExample = {
  lang: ExampleLang;
  avoidLabel: string;
  avoid: CodeLine[];
  useLabel: string;
  use: CodeLine[];
};

export type DeslopPackGroup = 'orm' | 'driver' | 'dialect' | 'platform';

export type DeslopPackMeta = {
  slug: string;
  label: string;
  monoLabel?: boolean;
  group: DeslopPackGroup;
  file: string;
  scope: string;
};

export type DeslopCoreGuide = {
  slug: string;
  file: string;
  label: string;
  summary: string;
  rawUrl: string;
  githubUrl: string;
};

export type InstallTab = {
  id: string;
  label: string;
  command: string;
  note: string;
};

export type PackListItem = {
  text: string;
  children?: PackListItem[];
};

export type PackDocBlock =
  | { type: 'heading'; level: 2 | 3; id: string; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: PackListItem[] }
  | { type: 'code'; lang: string; lines: CodeLine[]; raw: string }
  | { type: 'blockquote'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] };

export type PackRule = {
  number: number;
  slug: string;
  title: string;
  tag: RuleTag;
  coreSlugs: string[];
  blocks: PackDocBlock[];
};

export type PackTocItem = {
  title: string;
  url: string;
  depth: number;
};

export type ParsedPackPage = {
  pack: DeslopPackMeta;
  title: string;
  plainTitle: string;
  verified: string;
  intro: string;
  rules: PackRule[];
  appendixBlocks: PackDocBlock[];
  toc: PackTocItem[];
  githubUrl: string;
  rawUrl: string;
};

/**
 * Legacy `#rule-1` through `#rule-33` anchors from v0.2.0 mapped to their permanent semantic slugs
 * so shared links continue resolving cleanly after renumbering.
 */
export const LEGACY_RULE_REDIRECTS: Readonly<Record<string, string>> = {
  'rule-1': 'sql-invariants',
  'rule-2': 'single-source-of-truth',
  'rule-3': 'nulls-and-collation',
  'rule-4': 'polymorphic-rows',
  'rule-5': 'on-delete-actions',
  'rule-6': 'soft-deletes',
  'rule-7': 'lossless-decoding',
  'rule-8': 'normalize-and-key-tables',
  'rule-9': 'database-primitives',
  'rule-10': 'sound-dialect-types',
  'rule-11': 'custom-sql-migrations',
  'rule-12': 'review-pending-ddl',
  'rule-13': 'non-blocking-ddl',
  'rule-14': 'versioned-migrations',
  'rule-15': 'production-engine-parity',
  'rule-16': 'authorize-every-id',
  'rule-17': 'missing-filter-values',
  'rule-18': 'parameterize-raw-sql',
  'rule-19': 'composite-tenant-fks',
  'rule-20': 'harden-rls-views-and-roles',
  'rule-21': 'single-transaction-handle',
  'rule-22': 'guarded-writes',
  'rule-23': 'set-invariants-and-quotas',
  'rule-24': 'safe-upserts',
  'rule-25': 'safe-retries-and-idempotency',
  'rule-26': 'fenced-queue-leases',
  'rule-27': 'post-commit-side-effects',
  'rule-28': 'pools-errors-and-timeouts',
  'rule-29': 'null-and-range-traps',
  'rule-30': 'index-usable-predicates',
  'rule-31': 'bounded-keyset-pagination',
  'rule-32': 'index-joins-and-fks',
  'rule-33': 'eliminate-n-plus-one',
};

export const DESLOP_PACK_GROUP_LABELS: Record<DeslopPackGroup, { title: string }> = {
  orm: { title: 'ORMs' },
  driver: { title: 'Drivers' },
  dialect: { title: 'Dialects' },
  platform: { title: 'Platforms' },
};

export const DESLOP_PACK_GROUP_ORDER: readonly DeslopPackGroup[] = ['dialect', 'orm', 'driver', 'platform'];

/**
 * The extension packs, one per file of `skills/database-deslop/references/{orm,driver,dialect,platform}/`,
 * each at `/<slug>` and `/<slug>.md`. `lib/loader.ts` fails the build when a pack's file is missing or
 * a file there has no entry here.
 */
export const DESLOP_PACKS: readonly DeslopPackMeta[] = [
  // Dialects
  {
    slug: 'postgres',
    label: 'Postgres',
    group: 'dialect',
    file: 'dialect/postgres.md',
    scope: '14–18, locks, & MVCC',
  },
  {
    slug: 'mysql',
    label: 'MySQL',
    group: 'dialect',
    file: 'dialect/mysql.md',
    scope: '8.0–8.4, InnoDB, & utf8mb4',
  },
  {
    slug: 'sqlite',
    label: 'SQLite',
    group: 'dialect',
    file: 'dialect/sqlite.md',
    scope: 'STRICT, WAL, & D1 / libSQL',
  },
  // ORMs
  {
    slug: 'prisma',
    label: 'Prisma',
    group: 'orm',
    file: 'orm/prisma.md',
    scope: 'v6–8, Migrate, & filters',
  },
  {
    slug: 'drizzle',
    label: 'Drizzle',
    group: 'orm',
    file: 'orm/drizzle.md',
    scope: 'v0.3x–1.0 & drizzle-kit',
  },
  {
    slug: 'kysely',
    label: 'Kysely',
    group: 'orm',
    file: 'orm/kysely.md',
    scope: 'v0.27–0.29 & Migrator',
  },
  {
    slug: 'knex',
    label: 'Knex',
    group: 'orm',
    file: 'orm/knex.md',
    scope: 'v2–3 & tarn pools',
  },
  {
    slug: 'typeorm',
    label: 'TypeORM',
    group: 'orm',
    file: 'orm/typeorm.md',
    scope: 'v0.3 & 1.1 DataSource',
  },
  {
    slug: 'sequelize',
    label: 'Sequelize',
    group: 'orm',
    file: 'orm/sequelize.md',
    scope: 'v6 hooks & includes',
  },
  {
    slug: 'mikro-orm',
    label: 'MikroORM',
    group: 'orm',
    file: 'orm/mikro-orm.md',
    scope: 'v5–6 & Unit of Work',
  },
  {
    slug: 'reylo',
    label: 'Reylo',
    group: 'orm',
    file: 'orm/reylo.md',
    scope: '.sql imports & Migrate',
  },
  // Drivers
  {
    slug: 'pg',
    label: 'pg',
    monoLabel: true,
    group: 'driver',
    file: 'driver/pg.md',
    scope: 'node-postgres v8',
  },
  {
    slug: 'postgres-js',
    label: 'postgres.js',
    monoLabel: true,
    group: 'driver',
    file: 'driver/postgres-js.md',
    scope: 'v3 & 4.2 tagged SQL',
  },
  {
    slug: 'mysql2',
    label: 'mysql2',
    monoLabel: true,
    group: 'driver',
    file: 'driver/mysql2.md',
    scope: 'v3 pools & prepared SQL',
  },
  {
    slug: 'better-sqlite3',
    label: 'better-sqlite3',
    monoLabel: true,
    group: 'driver',
    file: 'driver/better-sqlite3.md',
    scope: 'Sync SQLite bindings',
  },
  {
    slug: 'node-sqlite',
    label: 'node:sqlite',
    monoLabel: true,
    group: 'driver',
    file: 'driver/node-sqlite.md',
    scope: 'Node built-in DatabaseSync',
  },
  {
    slug: 'libsql',
    label: '@libsql/client',
    monoLabel: true,
    group: 'driver',
    file: 'driver/libsql.md',
    scope: 'Turso & HTTP batches',
  },
  {
    slug: 'supabase-js',
    label: 'supabase-js',
    monoLabel: true,
    group: 'driver',
    file: 'driver/supabase-js.md',
    scope: 'PostgREST v2 & RPCs',
  },
  {
    slug: 'planetscale',
    label: 'PlanetScale',
    monoLabel: false,
    group: 'driver',
    file: 'driver/planetscale.md',
    scope: 'Vitess HTTP v1.19 & 2.0',
  },
  // Platforms
  {
    slug: 'cloudflare',
    label: 'Cloudflare',
    group: 'platform',
    file: 'platform/cloudflare.md',
    scope: 'Workers, Hyperdrive, & D1',
  },
  {
    slug: 'vercel',
    label: 'Vercel',
    group: 'platform',
    file: 'platform/vercel.md',
    scope: 'Fluid compute & Cron Jobs',
  },
  {
    slug: 'nextjs',
    label: 'Next.js',
    group: 'platform',
    file: 'platform/nextjs.md',
    scope: 'use cache & after()',
  },
  {
    slug: 'pgbouncer',
    label: 'PgBouncer',
    group: 'platform',
    file: 'platform/pgbouncer.md',
    scope: 'Transaction pooling & Neon',
  },
];

export const DESLOP_PACK_SLUGS: readonly string[] = DESLOP_PACKS.map((p) => p.slug);

export function findDeslopPack(slug: string): DeslopPackMeta | undefined {
  return DESLOP_PACKS.find((p) => p.slug === slug);
}

export const DESLOP_CORE_GUIDES: readonly DeslopCoreGuide[] = [
  {
    slug: 'modeling-and-primitives',
    file: 'modeling-and-primitives.md',
    label: 'modeling-and-primitives.md',
    summary: 'Invariants, single source of truth, NULL/whitespace, polymorphism, keys, time, money, and dialect types',
    rawUrl: '/guides/modeling-and-primitives.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/modeling-and-primitives.md`,
  },
  {
    slug: 'migrations-and-ddl',
    file: 'migrations-and-ddl.md',
    label: 'migrations-and-ddl.md',
    summary: 'Custom SQL migrations, runner transaction scopes, pending DDL, online locks, expand-and-contract, and parity',
    rawUrl: '/guides/migrations-and-ddl.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/migrations-and-ddl.md`,
  },
  {
    slug: 'access-and-tenancy',
    file: 'access-and-tenancy.md',
    label: 'access-and-tenancy.md',
    summary: 'By-id and branch authorization, missing filter values, raw SQL, secret hashing, tenant FKs, and roles/RLS',
    rawUrl: '/guides/access-and-tenancy.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/access-and-tenancy.md`,
  },
  {
    slug: 'transactions-and-concurrency',
    file: 'transactions-and-concurrency.md',
    label: 'transactions-and-concurrency.md',
    summary: 'Transaction scope, guarded writes, atomic JSON, quotas, upserts, idempotency, fenced queues, and pools',
    rawUrl: '/guides/transactions-and-concurrency.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/transactions-and-concurrency.md`,
  },
  {
    slug: 'dialects-and-indexing',
    file: 'dialects-and-indexing.md',
    label: 'dialects-and-indexing.md',
    summary: 'Wire-to-driver precision, NULL/range traps, sargable predicates, keyset pagination, and FK/composite indexes',
    rawUrl: '/guides/dialects-and-indexing.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/dialects-and-indexing.md`,
  },
  {
    slug: 'orm-and-round-trips',
    file: 'orm-and-round-trips.md',
    label: 'orm-and-round-trips.md',
    summary: 'N+1 loops, sibling-collection joins, DISTINCT fan-out masks, and single-statement SQL replacements',
    rawUrl: '/guides/orm-and-round-trips.md',
    githubUrl: `${DESLOP_REFS_BASE_URL}/orm-and-round-trips.md`,
  },
];

export const DESLOP_CORE_GUIDE_FILES: readonly string[] = DESLOP_CORE_GUIDES.map((g) => g.file);

export function findCoreGuide(fileOrSlug: string): DeslopCoreGuide | undefined {
  const clean = fileOrSlug.replace(/\.md$/, '');
  return DESLOP_CORE_GUIDES.find((g) => g.slug === clean || g.file === fileOrSlug);
}

export const DESLOP_INSTALL_TABS: InstallTab[] = [
  {
    id: 'skills',
    label: 'npx skills',
    command: 'npx skills add reylosql/database-deslop',
    note: 'Installs the skill, core guides, and extension packs via the Skills CLI.',
  },
  {
    id: 'claude',
    label: 'Claude Code',
    command: '/plugin install database-deslop --marketplace reylosql/database-deslop',
    note: 'Run inside Claude Code to install from the reylosql/database-deslop marketplace.',
  },
  {
    id: 'degit',
    label: 'degit',
    command: 'npx degit reylosql/database-deslop/skills/database-deslop .agents/skills/database-deslop',
    note: 'Copies the Markdown skill folder directly into your repository.',
  },
  {
    id: 'curl',
    label: 'curl',
    command: `curl -fsSL ${SITE_URL}/index.md`,
    note: 'Fetches the rulebook directly as text/markdown.',
  },
];

export const DESLOP_USAGE_PROMPTS = `# Review a branch
Audit the schema, migrations, and queries in this branch with database-deslop.

# Full codebase audit
Audit this codebase's database layer with database-deslop.

# Design a schema
Design billing and webhook tables with database-deslop.`;
