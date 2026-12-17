// The site's icons, drawn at build time from the repository's logo, so a new logo redraws them:
// /favicon.ico (a PNG in an ICO, 48px, assets/logo.svg alone), and assets/logo-dark.svg on the dark
// page's ground for a home screen, which fills a transparent icon with its own colour: /apple-icon.png
// (180px) and the manifest's /icon-192.png and /icon-512.png. One module for the four routes
// (vite.config.ts), each telling it apart by its path. Drawn by @vercel/og's ImageResponse
// (Satori), which Darjeeling's link previews use too.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import site from '@/docs.config';
import { LOGO_PATH } from '@/lib/logo';

/** A home screen's launcher masks an icon to a circle or squircle: the logo keeps inside its safe zone. */
const HOME_SCREEN_SHARE = 0.66;

/** One of the logo's files, refused when it no longer draws the path the site's header draws (lib/logo.ts). */
function logoSvg(file: 'logo.svg' | 'logo-dark.svg'): string {
  const svg = readFileSync(path.resolve(process.cwd(), '..', 'assets', file), 'utf8');
  if (!svg.includes(`d="${LOGO_PATH}"`)) throw new Error(`assets/${file} no longer draws lib/logo.ts's LOGO_PATH: update one to match the other`);
  return svg;
}

async function png(size: number, tile: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const { ImageResponse } = await import('@vercel/og');
  const logo = `data:image/svg+xml;base64,${Buffer.from(logoSvg(tile ? 'logo-dark.svg' : 'logo.svg')).toString('base64')}`;
  const inner = tile ? Math.round(size * HOME_SCREEN_SHARE) : size;
  const image = new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: tile ? site.color : 'transparent' }}>
        <img src={logo} width={inner} height={inner} />
      </div>
    ),
    { width: size, height: size },
  );
  return new Uint8Array(await image.arrayBuffer());
}

/** One PNG in an ICO file: the directory, its one entry, then the PNG, which an ICO may hold since Windows Vista. */
function ico(image: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const header = new DataView(new ArrayBuffer(22));
  header.setUint16(2, 1, true); // an icon
  header.setUint16(4, 1, true); // one image
  header.setUint8(6, size);
  header.setUint8(7, size);
  header.setUint16(10, 1, true); // planes
  header.setUint16(12, 32, true); // bits per pixel
  header.setUint32(14, image.length, true);
  header.setUint32(18, 22, true); // where the image starts
  const out = new Uint8Array(22 + image.length);
  out.set(new Uint8Array(header.buffer), 0);
  out.set(image, 22);
  return out;
}

export async function loader({ request }: { request: Request }) {
  // A prerender asks for the route's data too, at `<path>.data`.
  const name = new URL(request.url).pathname.slice(1).replace(/\.data$/, '');
  if (name === 'favicon.ico') return new Response(ico(await png(48, false), 48), { headers: { 'Content-Type': 'image/x-icon' } });
  const size = { 'apple-icon.png': 180, 'icon-192.png': 192, 'icon-512.png': 512 }[name];
  if (!size) throw new Response('Not found', { status: 404 });
  return new Response(await png(size, true), { headers: { 'Content-Type': 'image/png' } });
}
