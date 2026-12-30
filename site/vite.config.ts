import { docsRoutes, route } from 'darjeeling/routes';
import { darjeeling } from 'darjeeling/vite';
import { defineConfig } from 'vite';
import { DESLOP_PACK_SLUGS } from './lib/content.ts';

// The site's routes, each written to a file in build/client at build time: the landing page at `/`,
// each extension pack at `/<slug>`, each page's Markdown at `/index.md` and `/<slug>.md`, and the icons;
// then Darjeeling's page for a missing address (also written to 404.html, which Vercel serves),
// robots.txt and the manifest, beside the site's own /llms.txt and sitemap. The pages are not MDX,
// so Darjeeling's page, Markdown and link-preview routes are left out.
const routes = [
  route('', 'routes/home.tsx'),
  route(':slug', 'routes/pack.tsx', { prerender: DESLOP_PACK_SLUGS.map((slug) => `/${slug}`) }),
  ...['index', ...DESLOP_PACK_SLUGS].map((name) => route(`${name}.md`, 'routes/markdown.ts', { id: `markdown/${name}.md` })),
  ...['favicon.ico', 'apple-icon.png', 'icon-192.png', 'icon-512.png'].map((file) => route(file, 'routes/icon.tsx', { id: `icon/${file}` })),
  ...docsRoutes({ page: false, markdown: false, llms: 'routes/llms.ts', sitemap: 'routes/sitemap.ts', og: false }),
];

// Darjeeling's plugins (`darjeeling/vite`): Tailwind 4, the routes and the renderer. `@/` is the
// site's root.
export default defineConfig({
  plugins: darjeeling({ root: 'app/root.tsx', routes }),
  resolve: {
    alias: {
      '@': import.meta.dirname,
    },
  },
  // The build writes build/ inside the site; a dev server watching it would reload every page on each build.
  server: { watch: { ignored: ['**/build/**'] } },
});
