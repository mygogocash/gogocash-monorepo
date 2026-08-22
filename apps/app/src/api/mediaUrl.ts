import {
  type OptimizedImageOptions,
  optimizedImageUrl,
} from "@mobile/api/optimizedImageUrl";

const LOCAL_MEDIA_PREFIX = "local-media:";
const REMOTE_URI_PREFIXES = ["https://", "http://", "data:", "blob:", "file:"] as const;

/**
 * Emergency rewrite: `media.gogocash.co` → the bucket's managed r2.dev host.
 *
 * 2026-07-27: custom-domain HITs hung (HTTP 200 + Content-Length, 0 body bytes)
 * for many brand logos, so this defaulted ON. 2026-08-22: the custom domain
 * streams real WebP bodies again, and the r2.dev host SSL-fails
 * (`ERR_SSL_UNRECOGNIZED_NAME_ALERT`) — every logo and home banner on
 * app.gogocash.co then falls back to initials. Default is therefore OFF.
 * Set `EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK=1` only if the custom domain hangs again.
 */
const MEDIA_CUSTOM_DOMAIN_PREFIX = "https://media.gogocash.co/";
const MEDIA_R2_DEV_FALLBACK_PREFIX =
  "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev/";

function isMediaR2DevFallbackEnabled(): boolean {
  return process.env.EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK === "1";
}

function rewriteBrokenMediaCustomDomain(url: string): string {
  if (!isMediaR2DevFallbackEnabled()) {
    return url;
  }
  const configured = process.env.EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK_BASE?.trim();
  const fallbackPrefix = configured
    ? configured.endsWith("/")
      ? configured
      : `${configured}/`
    : MEDIA_R2_DEV_FALLBACK_PREFIX;
  if (!url.startsWith(MEDIA_CUSTOM_DOMAIN_PREFIX)) {
    return url;
  }
  return `${fallbackPrefix}${url.slice(MEDIA_CUSTOM_DOMAIN_PREFIX.length)}`;
}

/**
 * Width requested from Drive's thumbnail endpoint when a surface does not declare
 * one. 640 keeps logos crisp on retina without pulling the full-resolution asset.
 */
const DRIVE_THUMBNAIL_DEFAULT_WIDTH = 640;

function looksLikeGoogleDriveFileId(value: string): boolean {
  return /^[A-Za-z0-9_-]{10,}$/.test(value);
}

function googleDriveThumbnailUrl(fileId: string, width: number): string {
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w${width}`;
}

/**
 * Pull the Drive file id out of whichever interstitial-serving shape the ref uses.
 *
 * Google serves an HTML interstitial (not image bytes) for every one of these, so
 * each renders as a broken <Image> until it is routed to `thumbnail`:
 *   - `/uc?export=view&id=<id>` — the legacy hotlink shape
 *   - `/open?id=<id>`           — the "open in Drive" shape
 *   - `/file/d/<id>/view`       — what the Drive "Share" button copies, so it is
 *                                 the shape an admin is most likely to paste
 *
 * Returns "" for anything else (notably `/thumbnail`, which already works and
 * must be left untouched).
 */
function googleDriveFileIdFromUrl(parsed: URL): string {
  const path = parsed.pathname.replace(/\/+$/, "") || "/";

  // The id is a PATH SEGMENT here, not a query param — stop at the next slash so
  // the trailing `/view` (or `/preview`, `/edit`) never gets glued onto the id.
  const shareMatch = /^\/file\/d\/([^/]+)/.exec(path);
  if (shareMatch) {
    return decodeURIComponent(shareMatch[1]).trim();
  }

  if (path === "/uc" || path === "/open") {
    return parsed.searchParams.get("id")?.trim() ?? "";
  }

  return "";
}

/** Rewrite dead Drive interstitial HTTPS refs to a working thumbnail URL. */
function rewriteDeadGoogleDriveViewUrl(url: string, width: number): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "drive.google.com") {
      return url;
    }
    const id = googleDriveFileIdFromUrl(parsed);
    if (!looksLikeGoogleDriveFileId(id)) {
      return url;
    }
    return googleDriveThumbnailUrl(id, width);
  } catch {
    return url;
  }
}

/** Resolve offer/catalog logo and banner refs to a fetchable absolute URI. */
export function resolveOfferMediaUrl(
  value: unknown,
  apiBaseUrl?: string,
  imageOptions?: OptimizedImageOptions,
): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  // Customer apps cannot call /admin/stored-media/stream (AuthAdminGuard). Treat
  // local-media refs as unresolved so UI falls back to initials instead of a
  // guaranteed 401 blank tile. Public HTTPS / relative paths still resolve below.
  if (trimmed.startsWith(LOCAL_MEDIA_PREFIX)) {
    return undefined;
  }

  return resolveRemoteImageUri(trimmed, apiBaseUrl, imageOptions);
}

export function resolveRemoteImageUri(
  value: unknown,
  apiBaseUrl?: string,
  imageOptions?: OptimizedImageOptions,
): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  // When a surface declares its render width, route allowlisted gogocash media
  // through the Cloudflare image transform; every other host is a passthrough.
  const optimize = (uri: string): string =>
    imageOptions ? (optimizedImageUrl(uri, imageOptions) ?? uri) : uri;

  if (trimmed.startsWith("/")) {
    const base = apiBaseUrl?.trim().replace(/\/+$/, "");
    return base ? `${base}${trimmed}` : trimmed;
  }

  if (REMOTE_URI_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    // Legacy rows sometimes stored the full dead hotlink URL, not a bare id.
    const driveRewritten = rewriteDeadGoogleDriveViewUrl(
      trimmed,
      imageOptions?.width ?? DRIVE_THUMBNAIL_DEFAULT_WIDTH,
    );
    // Emergency host rewrite for hung media.gogocash.co custom-domain objects.
    const rewritten = rewriteBrokenMediaCustomDomain(driveRewritten);
    return optimize(rewritten);
  }

  if (looksLikeGoogleDriveFileId(trimmed)) {
    // Google removed `uc?export=view` for image hotlinking — it now returns an
    // interstitial, so <img> loads fail and every Drive-hosted brand logo falls
    // back to initials. The `thumbnail` endpoint still serves the bytes directly
    // and takes a size, so it doubles as a right-sizing step. Verified in a real
    // browser: uc?export=view → error; thumbnail?sz=w320 → a 320px image.
    const width = imageOptions?.width ?? DRIVE_THUMBNAIL_DEFAULT_WIDTH;
    return googleDriveThumbnailUrl(trimmed, width);
  }

  return undefined;
}
