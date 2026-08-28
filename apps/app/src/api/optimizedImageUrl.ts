/**
 * Cloudflare Image Resizing rewrite for gogocash-hosted media.
 *
 * Historically we prefixed allowlisted media hosts with
 * `/cdn-cgi/image/<options>/` so large admin PNG banners shrank to ~1–2% of
 * bytes. Catalog uploads are now WebP at upload time, and as of 2026-07-27 the
 * same `/cdn-cgi/image/` path on `media.gogocash.co` / `media-staging` often
 * hangs for 6–12s with 0 bytes while the raw object returns in <50ms — which
 * made every brand logo and cover look "stuck loading".
 *
 * Resizing is therefore **opt-in** via `EXPO_PUBLIC_CF_IMAGE_RESIZING=1`.
 * Default is passthrough. When re-enabled, `onerror=redirect` still falls back
 * to the original asset on processing errors (not on hangs).
 *
 * media.gogocash.co is allowlisted alongside media-staging: both are subdomains
 * of the SAME gogocash.co zone.
 */

// Per-surface transform widths. Shared constants so the same asset resolves to
// the same URL everywhere (one CDN variant, one expo-image cache entry) when
// resizing is enabled.
export const HERO_BANNER_IMAGE_WIDTH = 1920;
export const SIDE_BANNER_IMAGE_WIDTH = 800;
// #493 — the shop-detail hero fills full device width, so it shares the home hero's
// 1920px variant (the admin/design target). A 1080 request undersampled 1920 art
// and upscaled on high-DPR phones. fit=scale-down will not invent pixels if the
// stored file is smaller — that needs a re-upload.

export const SHOP_BANNER_IMAGE_WIDTH = HERO_BANNER_IMAGE_WIDTH;
export const BRAND_LOGO_IMAGE_WIDTH = 320;
// The app-open popup is a full-bleed launch modal — it fills the viewport on a
// phone and a large centered card on desktop, so it sits at the hero tier, not
// the logo tier. Aliasing HERO_BANNER_IMAGE_WIDTH (rather than repeating 1920)
// means a popup reusing a hero asset resolves to the SAME CDN variant and the
// same expo-image cache entry instead of forcing a second transform.
export const APP_OPEN_POPUP_IMAGE_WIDTH = HERO_BANNER_IMAGE_WIDTH;

const DEFAULT_IMAGE_QUALITY = 78;
const CDN_IMAGE_SEGMENT = "cdn-cgi/image/";
const OPTIMIZED_IMAGE_URL_PREFIXES = [
  "https://media-staging.gogocash.co/",
  "https://media.gogocash.co/",
] as const;

function isCloudflareImageResizingEnabled(): boolean {
  return process.env.EXPO_PUBLIC_CF_IMAGE_RESIZING === "1";
}

/**
 * The set of hosts routed through Cloudflare Image Resizing. The built-in media
 * hosts are always included; `EXPO_PUBLIC_MEDIA_HOST` extends it so that if the
 * API's `R2_PUBLIC_BASE_URL` is ever repointed to a new host, setting the
 * matching env keeps optimization working instead of silently serving raw. Read
 * per call (not memoized) so the value stays correct under env changes/tests.
 */
function optimizedImagePrefixes(): string[] {
  const prefixes: string[] = [...OPTIMIZED_IMAGE_URL_PREFIXES];
  const configured = process.env.EXPO_PUBLIC_MEDIA_HOST?.trim();
  if (configured) {
    const origin = configured.startsWith("http")
      ? configured
      : `https://${configured}`;
    const withSlash = origin.endsWith("/") ? origin : `${origin}/`;
    if (!prefixes.includes(withSlash)) {
      prefixes.push(withSlash);
    }
  }
  return prefixes;
}

export type OptimizedImageOptions = {
  width: number;
  quality?: number;
};

export function optimizedImageUrl(
  url: string | undefined,
  options: OptimizedImageOptions,
): string | undefined {
  if (!url) {
    return url;
  }

  if (!isCloudflareImageResizingEnabled()) {
    return url;
  }

  const prefix = optimizedImagePrefixes().find((candidate) =>
    url.startsWith(candidate),
  );
  if (!prefix) {
    return url;
  }

  const path = url.slice(prefix.length);
  if (!path || path.startsWith(CDN_IMAGE_SEGMENT)) {
    return url;
  }

  const quality = options.quality ?? DEFAULT_IMAGE_QUALITY;
  const transform = `width=${options.width},quality=${quality},fit=scale-down,format=auto,onerror=redirect`;
  return `${prefix}${CDN_IMAGE_SEGMENT}${transform}/${path}`;
}
