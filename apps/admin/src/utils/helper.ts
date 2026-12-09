import { cutMoney2 } from "@gogocash/contracts";
import {
  parsePhoneNumberFromString,
  AsYouType,
  CountryCode,
} from "libphonenumber-js";

import { trimTrailingChar } from "@/lib/securityPrimitives";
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

/** Fallback country used ONLY to derive grouping for numbers stored without a
 * dial code. Legacy MyCashback rows are Thai local format. */
const LOCAL_GROUPING_COUNTRY: CountryCode = "TH";

/**
 * Render a stored phone number for READ-ONLY display as `(+66) 81 000 0000`.
 *
 * Never use this on an input's value. Contact editing binds the raw string
 * straight to the request (`user-contact-otp.service.ts` only `.trim()`s it, and
 * `normalizeE164` is not called anywhere), so a formatted value in an editable
 * field would be SAVED with its punctuation — breaking phone search, MyCashback
 * phone comparison, and the production-unique `mobile_1` index.
 *
 * Grouping comes from libphonenumber rather than a hardcoded 2-3-4 mask, so each
 * country keeps its own convention (`+65 9123 4567` groups 4-4, not 2-3-4).
 *
 * Numbers stored WITHOUT a dial code are grouped but never given one: the Thai
 * hint below selects a grouping only, and `formatNational()` emits no country
 * code, so the output asserts nothing the stored data did not say. A value that
 * cannot be parsed is returned unchanged — display must never hide what is on
 * the record.
 */
export function formatPhoneDisplay(value?: string | null): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  if (raw.startsWith("+")) {
    const parsed = parsePhoneNumberFromString(raw);
    if (!parsed?.isValid()) return raw;
    // "+66 81 000 0000" -> "(+66) 81 000 0000"
    return parsed.formatInternational().replace(/^(\+\d+)\s/, "($1) ");
  }

  const parsed = parsePhoneNumberFromString(raw, LOCAL_GROUPING_COUNTRY);
  return parsed?.isValid() ? parsed.formatNational() : raw;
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
 * Pull the Drive file id out of whichever interstitial-serving shape the ref uses.
 * Mirror of `googleDriveFileIdFromUrl` in apps/app/src/api/mediaUrl.ts — keep the
 * two in sync so an admin Preview never shows a broken image where the customer
 * app shows the logo.
 *
 * Google serves an HTML interstitial (not image bytes) for every one of these:
 *   - `/uc?export=view&id=<id>` — the legacy hotlink shape
 *   - `/open?id=<id>`           — the "open in Drive" shape
 *   - `/file/d/<id>/view`       — what the Drive "Share" button copies, so it is
 *                                 the shape an operator is most likely to paste
 *
 * Returns "" for anything else (notably `/thumbnail`, which already works and
 * must be left untouched).
 */
function googleDriveFileIdFromUrl(parsed: URL): string {
  const path = trimTrailingChar(parsed.pathname, "/") || "/";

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
function rewriteDeadGoogleDriveViewUrl(
  url: string,
  variant: "square" | "banner",
): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "drive.google.com") {
      return url;
    }
    const id = googleDriveFileIdFromUrl(parsed);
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
    if (isPrivateStoredMediaUrl(trimmed)) {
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
    return "https://placehold.co/640x200/e2e8f0/64748b.png?text=Category+banner";
  }
  return "https://placehold.co/96x96/e2e8f0/64748b.png?text=Image";
};

/**
 * Withdraw slips and missing-order evidence are never rendered from a public
 * URL, whatever host the stored ref names (media, media-staging, r2.dev,
 * legacy GCS, or a gcs/ migrated copy). They load through the authenticated
 * BFF stream, so the public media hosts can block these folders.
 */
function isPrivateStoredMediaUrl(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  return /(^|\/)(withdraw-slips|missing-orders)\//.test(pathname);
}

/**
 * A private upload (missing-order evidence) loads through the authenticated
 * admin media stream. A bare legacy Drive id, the ref uploads stored before
 * the move to object storage, maps to its Drive thumbnail instead, as in
 * `pathImage`, because the admin stream refuses Drive ids.
 */
export function privateMediaUrl(ref: string): string {
  const trimmed = ref.trim();
  if (looksLikeGoogleDriveFileId(trimmed)) {
    return googleDriveThumbnailUrl(trimmed, "square");
  }
  return storedMediaStreamUrl(ref);
}

/** #3106: cut to 2 decimals, never rounded (24.958 is "24.95"). */
export const formatPrice = (price?: number) => {
  if (price == null || Number.isNaN(price)) return "N/A";
  return cutMoney2(price).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};
