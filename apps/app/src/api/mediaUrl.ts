import {
  type OptimizedImageOptions,
  optimizedImageUrl,
} from "@mobile/api/optimizedImageUrl";

const LOCAL_MEDIA_PREFIX = "local-media:";
const REMOTE_URI_PREFIXES = [
  "https://",
  "http://",
  "data:",
  "blob:",
  "file:",
] as const;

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
 * Extract the Drive file id from any of the share URL shapes an admin may have
 * pasted into a media field: `/uc?id=`, `/open?id=`, and `/file/d/<id>/view`.
 * Returns "" for `/thumbnail` (already correct) and anything unrecognised.
 */
function driveFileIdFromUrl(parsed: URL): string {
  const path = parsed.pathname.replace(/\/+$/, "") || "/";

  if (path === "/uc" || path === "/open") {
    return parsed.searchParams.get("id")?.trim() ?? "";
  }

  const fileMatch = /^\/file\/d\/([^/]+)/.exec(path);
  if (fileMatch) {
    return fileMatch[1].trim();
  }

  return "";
}

/**
 * Rewrite legacy Drive hotlink refs to the thumbnail endpoint. Google no longer
 * serves image bytes for `uc`/`open`/`file/d` URLs — they return an interstitial,
 * so every one of those shapes renders as a broken image.
 */
function rewriteDeadGoogleDriveViewUrl(url: string, width: number): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "drive.google.com") {
      return url;
    }
    const id = driveFileIdFromUrl(parsed);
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
    const rewritten = rewriteDeadGoogleDriveViewUrl(
      trimmed,
      imageOptions?.width ?? DRIVE_THUMBNAIL_DEFAULT_WIDTH,
    );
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
