// Prints the site's address for `darjeeling-check-links --site`, read from the build's robots.txt,
// which Darjeeling writes from docs.config.ts's `url`, so the address is written in that one place.
import { readFileSync } from 'node:fs';

const robots = readFileSync(new URL('../build/client/robots.txt', import.meta.url), 'utf8');
const url = /^Sitemap: (\S+)\/sitemap\.xml$/m.exec(robots)?.[1];
if (!url) throw new Error('build/client/robots.txt names no sitemap: run `vite build` first');
console.log(url);
