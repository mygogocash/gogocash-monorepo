import {
  parsePhoneNumberFromString,
  AsYouType,
  CountryCode,
} from "libphonenumber-js";
export function formatPhone(value: string, country?: string) {
  return new AsYouType(country as CountryCode).input(value);
}

export function validatePhone(phone: string, country?: CountryCode) {
  const parsed = parsePhoneNumberFromString(phone, country as CountryCode);
  return parsed?.isValid() ?? false;
}
export function normalizeE164(phone: string, country?: CountryCode) {
  const parsed = parsePhoneNumberFromString(phone, country as CountryCode);
  return parsed?.format("E.164") ?? null;
}

const STORED_MEDIA_PROXY_PATH = "/api/backend/admin/stored-media/stream";

function storedMediaStreamUrl(ref: string): string {
  return `${STORED_MEDIA_PROXY_PATH}?ref=${encodeURIComponent(ref)}`;
}

function looksLikeGoogleDriveFileId(value: string): boolean {
  return /^[A-Za-z0-9_-]{10,}$/.test(value);
}

/**
 * Google removed `uc?export=view` hotlinking — browsers get an interstitial and
 * Next/img shows a broken Preview. The thumbnail endpoint still serves bytes
 * (same approach as apps/app `resolveRemoteImageUri`).
 */
function googleDriveThumbnailUrl(
  fileId: string,
  variant: "square" | "banner",
): string {
  const width = variant === "banner" ? 1200 : 640;
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w${width}`;
}

/**
 * Extract the Drive file id from any of the share URL shapes an admin may have
 * pasted into a media field: `/uc?id=`, `/open?id=`, and `/file/d/<id>/view`.
 * Returns "" for `/thumbnail` (already correct) and anything unrecognised.
 * Keep in sync with apps/app/src/api/mediaUrl.ts.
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

/** Rewrite legacy stored Drive hotlink refs to a working thumbnail URL. */
function rewriteDeadGoogleDriveViewUrl(
  url: string,
  variant: "square" | "banner",
): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "drive.google.com") {
      return url;
    }
    const id = driveFileIdFromUrl(parsed);
    if (!looksLikeGoogleDriveFileId(id)) {
      return url;
    }
    return googleDriveThumbnailUrl(id, variant);
  } catch {
    return url;
  }
}

/**
 * Resolves image URLs for admin previews.
 * - `http(s)://`, `/public` paths, `blob:`, `data:` — returned as-is (Drive view URLs rewritten).
 * - Private GCS objects — proxied through the authenticated admin API stream.
 * - Bare legacy Drive ids — mapped to Drive thumbnail (uc?export=view is dead).
 */
export const pathImage = (
  path?: string | null,
  variant: "square" | "banner" = "square",
) => {
  if (path == null) return "";
  const trimmed = String(path).trim();
  if (!trimmed) return "";

  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:")
  ) {
    if (isPrivateGcsMediaUrl(trimmed)) {
      return storedMediaStreamUrl(trimmed);
    }
    if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
      return rewriteDeadGoogleDriveViewUrl(trimmed, variant);
    }
    return trimmed;
  }

  if (trimmed.startsWith("local-media:")) {
    return storedMediaStreamUrl(trimmed);
  }

  if (looksLikeGoogleDriveFileId(trimmed)) {
    return googleDriveThumbnailUrl(trimmed, variant);
  }

  if (trimmed.startsWith("uploads/")) {
    return trimmed;
  }

  if (variant === "banner") {
    return "https://placehold.co/640x200.png/e2e8f0/64748b?text=Category+banner";
  }
  return "https://placehold.co/96x96.png/e2e8f0/64748b?text=Image";
};

function isPrivateGcsMediaUrl(url: string): boolean {
  return /storage\.googleapis\.com\/[^/]+\/(withdraw-slips|missing-orders)\//.test(
    url,
  );
}

export const formatPrice = (price?: number) => {
  if (price == null || Number.isNaN(price)) return "N/A";
  return price.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};
