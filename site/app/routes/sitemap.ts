import { urlOf } from 'darjeeling/site';
import site from '@/docs.config';
import { DESLOP_PACKS } from '@/lib/content';

// `/sitemap.xml`: the landing page, then each extension pack's page, with no `lastmod` (it would be the
// build's time, not the page's), as Darjeeling's own sitemap writes it.
export function loader() {
  const urls = ['', ...DESLOP_PACKS.map((pack) => pack.slug)].map((slug) => `  <url><loc>${urlOf(site, slug)}</loc></url>\n`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('')}</urlset>\n`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
