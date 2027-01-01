import { defineSite } from 'darjeeling/site';

// What the site is, for Darjeeling and for every page: the 404 page, robots.txt, the sitemap and the
// manifest come from it, and every absolute URL the site gives (canonical links, Open Graph and X
// tags, the Markdown's links between pages, the install command) is built from `url`. Changing the
// domain is changing that one line.
export default defineSite({
  name: 'Database Deslop',
  url: 'https://dbdeslop.com',
  repo: 'https://github.com/reylosql/database-deslop',
  title: 'Database Deslop — Schema modeling, transactions, and migrations',
  description: 'The 33 commandments of schema modeling, safe transactions, and sound migrations',
  /** The manifest's background and theme colour: the dark page's own (app/global.css). */
  color: '#0e0e0e',
});
