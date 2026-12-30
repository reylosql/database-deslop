import { DESLOP_PACKS } from '@/lib/content';
import { loadPackMarkdown, loadSkillMarkdown } from '@/lib/loader';

// `/llms.txt`: the whole site as Markdown for an agent, as Darjeeling joins a site of several pages:
// the rulebook (`/index.md`), then every extension pack (`/<slug>.md`) in the landing page's order.
export function loader() {
  const pages = [loadSkillMarkdown(), ...DESLOP_PACKS.map((pack) => loadPackMarkdown(pack.slug)!)];
  return new Response(`${pages.map((page) => page.trimEnd()).join('\n\n')}\n`, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
}
