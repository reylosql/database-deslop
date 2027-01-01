import {
  DESLOP_CORE_GUIDES,
  DESLOP_PACK_GROUP_LABELS,
  DESLOP_PACK_GROUP_ORDER,
  DESLOP_PACKS,
  RULE_COUNT,
  SITE_URL,
  TAGLINE,
} from '@/lib/content';

// Compact `/llms.txt` directory index so coding agents fetch only the core guides and extension
// packs their repository actually uses. For a single concatenated export, use `/llms-full.txt`.
export function loader() {
  const lines: string[] = [
    '# Database Deslop',
    '',
    `> ${TAGLINE}. ${RULE_COUNT} atomic SQL rules for Postgres, MySQL, and SQLite, plus numbered extension packs for ORMs, drivers, dialects, and platforms.`,
    '',
    'Start with `/index.md`, then fetch only the core guides and extension packs matching your stack.',
    '',
    '## Rulebook',
    '',
    `- [SKILL.md](${SITE_URL}/index.md): Full audit and design workflow plus all ${RULE_COUNT} core rules with permanent \`#slug\` anchors`,
    `- [Complete single-file export](${SITE_URL}/llms-full.txt): Concatenated rulebook, all core SQL guides, and all extension packs`,
    '',
    '## Core SQL guides',
    '',
    ...DESLOP_CORE_GUIDES.map((g) => `- [${g.label}](${SITE_URL}${g.rawUrl}): ${g.summary}`),
    '',
    '## Extension packs',
    '',
  ];

  for (const group of DESLOP_PACK_GROUP_ORDER) {
    lines.push(`### ${DESLOP_PACK_GROUP_LABELS[group].title}`, '');
    for (const pack of DESLOP_PACKS.filter((p) => p.group === group)) {
      lines.push(`- [${pack.label}](${SITE_URL}/${pack.slug}.md): ${pack.scope}`);
    }
    lines.push('');
  }

  return new Response(`${lines.join('\n').trimEnd()}\n`, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
}
