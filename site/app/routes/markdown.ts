import { loadGuideMarkdown, loadPackMarkdown, loadSkillMarkdown } from '@/lib/loader';

// Each page as Markdown: the rulebook (`SKILL.md`) at `/index.md`, each core SQL guide at
// `/guides/<name>.md`, and each extension pack at `/<slug>.md`, written to build/client at build
// time. vercel.json also answers `/` and `/<slug>` with them when a client sends `Accept: text/markdown`.
export function loader({ request }: { request: Request }) {
  const pathname = new URL(request.url).pathname.replace(/\.data$/, '');
  let markdown: string | null = null;
  if (pathname === '/index.md') {
    markdown = loadSkillMarkdown();
  } else if (pathname.startsWith('/guides/') && pathname.endsWith('.md')) {
    markdown = loadGuideMarkdown(pathname.slice('/guides/'.length));
  } else if (pathname.startsWith('/') && pathname.endsWith('.md')) {
    markdown = loadPackMarkdown(pathname.slice(1, -'.md'.length));
  }
  if (markdown === null) throw new Response('Not found', { status: 404 });
  return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
