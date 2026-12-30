import { loadPackMarkdown, loadSkillMarkdown } from '@/lib/loader';

// Each page as Markdown, at its address with `.md` after it: the rulebook (SKILL.md) at `/index.md`
// and each extension pack at `/<slug>.md`, written to build/client at build time. vercel.json also
// answers `/` and `/<slug>` with them when a client sends `Accept: text/markdown`.
export function loader({ request }: { request: Request }) {
  // A prerender asks for the route's data too, at `<path>.data`.
  const name = new URL(request.url).pathname.replace(/^\/|\.md(?:\.data)?$/g, '');
  const markdown = name === 'index' ? loadSkillMarkdown() : loadPackMarkdown(name);
  if (markdown === null) throw new Response('Not found', { status: 404 });
  return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
