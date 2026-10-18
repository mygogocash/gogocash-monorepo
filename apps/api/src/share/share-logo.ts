import sharp from 'sharp';

import { OG_LOGO_SIZE } from './share-og-image';

/**
 * Hosts a shop logo may be fetched from for a share image: our own media
 * buckets and Involve's image CDN, which serves the legacy partner logos.
 * The API is about to make an outbound request on behalf of an anonymous
 * caller, so an offer row pointing anywhere else simply gets no logo.
 */
const LOGO_HOSTS = new Set([
  'media.gogocash.co',
  'media-staging.gogocash.co',
  'cdn.gogocash.co',
  'img.involve.asia',
]);
const LOGO_TIMEOUT_MS = 2_500;
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** Decoder ceiling, well under sharp's default, for a logo that is a bomb. */
const LOGO_MAX_PIXELS = 4096 * 4096;
const RASTER_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif']);

function configuredMediaHost(): string {
  try {
    const url = new URL(process.env.R2_PUBLIC_BASE_URL?.trim() ?? '');
    return url.protocol === 'https:' ? url.hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/** The logo URL when it is plain https on an allowlisted host, else null. */
export function allowedLogoUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  return LOGO_HOSTS.has(host) || host === configuredMediaHost() ? url : null;
}

async function readCapped(response: Response): Promise<Buffer | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > LOGO_MAX_BYTES) return null;
  if (!response.body) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > LOGO_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch a shop logo and re-encode it as a square PNG on white, ready to embed.
 *
 * Never throws and never waits long: a logo is decoration, so anything other
 * than a small raster image from an allowlisted host, served promptly without
 * a redirect, returns null and the card draws the shop's initial instead.
 * SVG logos are refused on purpose — the bytes are only ever decoded as a
 * raster.
 */
export async function fetchShareLogo(
  value: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer | null> {
  const url = allowedLogoUrl(value);
  if (!url) return null;
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'image/png,image/jpeg,image/webp,image/gif' },
      redirect: 'error',
      signal: AbortSignal.timeout(LOGO_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const bytes = await readCapped(response);
    if (!bytes?.length) return null;

    const image = sharp(bytes, { limitInputPixels: LOGO_MAX_PIXELS });
    const { format } = await image.metadata();
    if (!format || !RASTER_FORMATS.has(format)) return null;
    return await image
      .resize(OG_LOGO_SIZE, OG_LOGO_SIZE, {
        fit: 'contain',
        background: '#FFFFFF',
      })
      .flatten({ background: '#FFFFFF' })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}
