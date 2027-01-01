import { DESLOP_CORE_GUIDES, DESLOP_PACKS } from '@/lib/content';
import { loadGuideMarkdown, loadPackMarkdown, loadSkillMarkdown } from '@/lib/loader';

// `/llms-full.txt`: complete concatenated Markdown export (SKILL.md, all 6 core SQL guides, and
// every extension pack) for consumers that explicitly want the whole rulebook in one fetch.
export function loader() {
  const pages = [
    loadSkillMarkdown(),
    ...DESLOP_CORE_GUIDES.map((guide) => loadGuideMarkdown(guide.file)!),
    ...DESLOP_PACKS.map((pack) => loadPackMarkdown(pack.slug)!),
  ];
  return new Response(`${pages.map((page) => page.trimEnd()).join('\n\n')}\n`, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
}
