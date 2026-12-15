import type { Route } from 'darjeeling/route';
import { urlOf } from 'darjeeling/site';
import { PackPage } from '@/components/pack-page';
import site from '@/docs.config';
import { OG_IMAGE, OG_IMAGE_ALT } from '@/lib/content';

// A stack pack's page at `/<slug>`, one per entry of DESLOP_PACKS (lib/content.ts).
export async function loader({ params }: Route.LoaderArgs) {
  const slug = params.slug ?? '';
  const { loadPackPage } = await import('@/lib/loader');
  const data = await loadPackPage(slug);
  if (!data) throw new Response('Not found', { status: 404 });
  return { data };
}

export function meta({ loaderData }: Route.MetaArgs<typeof loader>): Route.MetaDescriptors {
  if (!loaderData) return [];
  const { data } = loaderData;
  const url = urlOf(site, data.pack.slug);
  const title = `${data.plainTitle} — ${site.name}`;
  const description = `${data.pack.label} audit & design checklist for coding agents (${data.pack.scope}). Pure Markdown stack pack from ${site.name}.`;
  return [
    { title },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: url },
    { tagName: 'link', rel: 'alternate', type: 'text/markdown', href: `${url}.md` },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:url', content: url },
    { property: 'og:site_name', content: site.name },
    { property: 'og:type', content: 'article' },
    { property: 'og:image', content: OG_IMAGE },
    { property: 'og:image:type', content: 'image/png' },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:image:alt', content: OG_IMAGE_ALT },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: OG_IMAGE },
    { name: 'twitter:image:alt', content: OG_IMAGE_ALT },
  ];
}

export default function Pack({ loaderData }: Route.ComponentProps<typeof loader>) {
  return <PackPage data={loaderData.data} />;
}
