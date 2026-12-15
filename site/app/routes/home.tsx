import type { Route } from 'darjeeling/route';
import { urlOf } from 'darjeeling/site';
import { LandingPage } from '@/components/landing';
import site from '@/docs.config';
import { OG_IMAGE, OG_IMAGE_ALT } from '@/lib/content';

// The landing page at `/`: every rule of SKILL.md with its example, the stack packs and the install.
export async function loader() {
  const [{ loadDeslopIndex }, { highlightDeslopExamples }] = await Promise.all([import('@/lib/loader'), import('@/lib/highlight')]);
  const index = loadDeslopIndex();
  const examples = await highlightDeslopExamples();
  return {
    version: index.version,
    categories: index.categories,
    skillMarkdown: index.skillMarkdown,
    examples,
  };
}

export function meta(): Route.MetaDescriptors {
  const url = urlOf(site, '');
  return [
    { title: site.title },
    { name: 'description', content: site.description },
    { tagName: 'link', rel: 'canonical', href: url },
    { tagName: 'link', rel: 'alternate', type: 'text/markdown', href: `${site.url}/index.md` },
    { property: 'og:title', content: site.title },
    { property: 'og:description', content: site.description },
    { property: 'og:url', content: url },
    { property: 'og:site_name', content: site.name },
    { property: 'og:type', content: 'article' },
    { property: 'og:image', content: OG_IMAGE },
    { property: 'og:image:type', content: 'image/png' },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:image:alt', content: OG_IMAGE_ALT },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: site.title },
    { name: 'twitter:description', content: site.description },
    { name: 'twitter:image', content: OG_IMAGE },
    { name: 'twitter:image:alt', content: OG_IMAGE_ALT },
  ];
}

export default function Home({ loaderData }: Route.ComponentProps<typeof loader>) {
  return (
    <LandingPage
      version={loaderData.version}
      categories={loaderData.categories}
      skillMarkdown={loaderData.skillMarkdown}
      examples={loaderData.examples}
    />
  );
}
