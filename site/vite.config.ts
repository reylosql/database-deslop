import { docsRoutes, route } from 'darjeeling/routes';
import { darjeeling } from 'darjeeling/vite';
import { defineConfig } from 'vite';
import { DESLOP_CORE_GUIDE_FILES, DESLOP_PACK_SLUGS } from './lib/content.ts';

// The site's routes, each written to a file in build/client at build time: the landing page at `/`,
// each extension pack at `/<slug>`, each page's Markdown at `/index.md`, `/guides/<file>`, and
// `/<slug>.md`, the compact `/llms.txt` index and full `/llms-full.txt` export, and the icons;
// then Darjeeling's 404, robots.txt, manifest, and sitemap.
const routes = [
  route('', 'routes/home.tsx'),
  route(':slug', 'routes/pack.tsx', { prerender: DESLOP_PACK_SLUGS.map((slug) => `/${slug}`) }),
  ...['index', ...DESLOP_PACK_SLUGS].map((name) => route(`${name}.md`, 'routes/markdown.ts', { id: `markdown/${name}.md` })),
  ...DESLOP_CORE_GUIDE_FILES.map((file) => route(`guides/${file}`, 'routes/markdown.ts', { id: `markdown/guides/${file}` })),
  route('llms-full.txt', 'routes/llms-full.ts', { id: 'llms-full' }),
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
