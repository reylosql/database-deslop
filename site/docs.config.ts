import { defineSite } from 'darjeeling/site';

// What the site is, for Darjeeling and for every page: the 404 page, robots.txt, the sitemap and the
// manifest come from it, and every absolute URL the site gives (canonical links, Open Graph and X
// tags, the Markdown's links between pages, the install command) is built from `url`. Changing the
// domain is changing that one line.
export default defineSite({
  name: 'Database Deslop',
  url: 'https://databasedeslop.com',
  repo: 'https://github.com/reylosql/database-deslop',
  title: 'Database Deslop — Thirty-seven database rules for coding agents',
  description: 'Thirty-seven database rules for coding agents. Postgres, MySQL, and SQLite. Pure Markdown.',
  /** The manifest's background and theme colour: the dark page's own (app/global.css). */
  color: '#0e0e0e',
});
