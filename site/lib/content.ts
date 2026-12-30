// Pure client- and build-safe metadata, types, and UI constants for the site. No rule prose or extension
// pack Markdown lives here: the skill's own Markdown (`skills/database-deslop/` in this repository)
// is read at build time by `lib/loader.ts`.
import site from '../docs.config.ts';

/** The site's address and repository, from docs.config.ts, the one place each is written. */
export const SITE_URL = site.url;
export const DESLOP_REPO_URL = site.repo;
export const DESLOP_REFS_BASE_URL = `${DESLOP_REPO_URL}/blob/main/skills/database-deslop/references`;

/**
 * How many numbered rules SKILL.md holds, as the page states it. `lib/loader.ts` fails the build when
 * the skill's count differs, so the page never goes stale.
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
  file: string;
  label: string;
  url: string;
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
  blocks: PackDocBlock[];
  toc: PackTocItem[];
  githubUrl: string;
  rawUrl: string;
};

export const DESLOP_PACK_GROUP_LABELS: Record<DeslopPackGroup, { title: string }> = {
  orm: { title: 'ORMs' },
  driver: { title: 'Drivers' },
  dialect: { title: 'Dialects' },
  platform: { title: 'Platforms' },
};

export const DESLOP_PACK_GROUP_ORDER: readonly DeslopPackGroup[] = ['orm', 'driver', 'dialect', 'platform'];

/**
 * The extension packs, one per file of `skills/database-deslop/references/{orm,driver,dialect,platform}/`,
 * each at `/<slug>` and `/<slug>.md`. `lib/loader.ts` fails the build when a pack's file is missing or
 * a file there has no entry here.
 */
export const DESLOP_PACKS: readonly DeslopPackMeta[] = [
  // ORMs (8)
  {
    slug: 'prisma',
    label: 'Prisma',
    group: 'orm',
    file: 'orm/prisma.md',
    scope: 'Prisma 6 / 7',
  },
  {
    slug: 'drizzle',
    label: 'Drizzle',
    group: 'orm',
    file: 'orm/drizzle.md',
    scope: 'Drizzle ORM 0.3x–0.4x',
  },
  {
    slug: 'kysely',
    label: 'Kysely',
    group: 'orm',
    file: 'orm/kysely.md',
    scope: 'Kysely 0.27–0.29',
  },
  {
    slug: 'knex',
    label: 'Knex',
    group: 'orm',
    file: 'orm/knex.md',
    scope: 'Knex 2–3',
  },
  {
    slug: 'typeorm',
    label: 'TypeORM',
    group: 'orm',
    file: 'orm/typeorm.md',
    scope: 'TypeORM 0.3 / 1.1',
  },
  {
    slug: 'sequelize',
    label: 'Sequelize',
    group: 'orm',
    file: 'orm/sequelize.md',
    scope: 'Sequelize 6',
  },
  {
    slug: 'mikro-orm',
    label: 'MikroORM',
    group: 'orm',
    file: 'orm/mikro-orm.md',
    scope: 'MikroORM 5–6',
  },
  {
    slug: 'reylo',
    label: 'Reylo',
    group: 'orm',
    file: 'orm/reylo.md',
    scope: 'Reylo .sql imports & Migrate',
  },
  // Drivers (8)
  {
    slug: 'pg',
    label: 'pg',
    monoLabel: true,
    group: 'driver',
    file: 'driver/pg.md',
    scope: 'node-postgres 8.x',
  },
  {
    slug: 'postgres-js',
    label: 'postgres.js',
    monoLabel: true,
    group: 'driver',
    file: 'driver/postgres-js.md',
    scope: 'postgres 3.x / 4.2',
  },
  {
    slug: 'mysql2',
    label: 'mysql2',
    monoLabel: true,
    group: 'driver',
    file: 'driver/mysql2.md',
    scope: 'mysql2 3.x / mysql2/promise',
  },
  {
    slug: 'better-sqlite3',
    label: 'better-sqlite3',
    monoLabel: true,
    group: 'driver',
    file: 'driver/better-sqlite3.md',
    scope: 'better-sqlite3 13.x',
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
    scope: '@libsql/client 0.18 (Turso)',
  },
  {
    slug: 'supabase-js',
    label: 'supabase-js',
    monoLabel: true,
    group: 'driver',
    file: 'driver/supabase-js.md',
    scope: '@supabase/supabase-js 2.x (PostgREST)',
  },
  {
    slug: 'planetscale',
    label: 'PlanetScale',
    monoLabel: false,
    group: 'driver',
    file: 'driver/planetscale.md',
    scope: '@planetscale/database 1.19 / 2.0 (Vitess)',
  },
  // Dialects (2)
  {
    slug: 'mysql',
    label: 'MySQL',
    group: 'dialect',
    file: 'dialect/mysql.md',
    scope: 'MySQL 8 and 8.4 dialect equivalents',
  },
  {
    slug: 'sqlite',
    label: 'SQLite',
    group: 'dialect',
    file: 'dialect/sqlite.md',
    scope: 'SQLite, D1, and libSQL dialect equivalents',
  },
  // Platforms
  {
    slug: 'cloudflare',
    label: 'Cloudflare',
    group: 'platform',
    file: 'platform/cloudflare.md',
    scope: 'Workers, Hyperdrive, and D1',
  },
  {
    slug: 'vercel',
    label: 'Vercel',
    group: 'platform',
    file: 'platform/vercel.md',
    scope: 'Fluid compute, waitUntil, and Cron Jobs',
  },
  {
    slug: 'nextjs',
    label: 'Next.js',
    group: 'platform',
    file: 'platform/nextjs.md',
    scope: 'use cache, Route Handlers, and after()',
  },
  {
    slug: 'pgbouncer',
    label: 'PgBouncer',
    group: 'platform',
    file: 'platform/pgbouncer.md',
    scope: 'Transaction pooling, Supavisor, and Neon',
  },
];

export const DESLOP_PACK_SLUGS: readonly string[] = DESLOP_PACKS.map((p) => p.slug);

export function findDeslopPack(slug: string): DeslopPackMeta | undefined {
  return DESLOP_PACKS.find((p) => p.slug === slug);
}

export const DESLOP_CORE_GUIDES: readonly DeslopCoreGuide[] = [
  {
    file: 'modeling-and-primitives.md',
    label: 'modeling-and-primitives.md',
    url: `${DESLOP_REFS_BASE_URL}/modeling-and-primitives.md`,
  },
  {
    file: 'migrations-and-ddl.md',
    label: 'migrations-and-ddl.md',
    url: `${DESLOP_REFS_BASE_URL}/migrations-and-ddl.md`,
  },
  {
    file: 'access-and-tenancy.md',
    label: 'access-and-tenancy.md',
    url: `${DESLOP_REFS_BASE_URL}/access-and-tenancy.md`,
  },
  {
    file: 'transactions-and-concurrency.md',
    label: 'transactions-and-concurrency.md',
    url: `${DESLOP_REFS_BASE_URL}/transactions-and-concurrency.md`,
  },
  {
    file: 'dialects-and-indexing.md',
    label: 'dialects-and-indexing.md',
    url: `${DESLOP_REFS_BASE_URL}/dialects-and-indexing.md`,
  },
  {
    file: 'orm-and-round-trips.md',
    label: 'orm-and-round-trips.md',
    url: `${DESLOP_REFS_BASE_URL}/orm-and-round-trips.md`,
  },
];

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

export const DESLOP_USAGE_PROMPTS = `# PR or branch diff review
Audit the schema, migrations, and queries in this diff with database-deslop.

# Full codebase audit
Audit our database layer with database-deslop and rank confirmed defects.

# Schema design
Design billing and webhook tables with database-deslop and SQL fixtures.`;
