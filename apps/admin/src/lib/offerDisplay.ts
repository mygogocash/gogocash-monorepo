import type { Offer } from "@/types/api";
import type { OfferID } from "@/types/coupon";

type OfferLike = Pick<
  Offer | OfferID,
  "_id" | "offer_name" | "offer_name_display" | "countries"
>;

export type AdminOfferLogoFields = {
  logo_desktop?: string | null;
  logo_mobile?: string | null;
  logo_circle?: string | null;
  logo?: string | null;
  banner?: string | null;
  banner_mobile?: string | null;
};

export type { OfferLike };

function trimRef(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isBareDriveFileId(value: string): boolean {
  return /^[A-Za-z0-9_-]{10,}$/.test(value);
}

/**
 * Identity of a media ref, ignoring incidental query noise (cache busts, signed
 * URL params, resize hints). Keep in sync with apps/api/src/offer/offer-logo.util.ts.
 */
function mediaRefIdentity(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.host.toLowerCase()}${path}`;
  } catch {
    return value;
  }
}

/**
 * Compare on identity rather than raw equality so a row whose `logo_circle`
 * drifted from the banner by a query string still falls through to the square
 * upload — otherwise admin previews a wide banner as the square brand logo.
 */
function isBannerDuplicate(
  value: string,
  banner: string,
  bannerMobile: string,
): boolean {
  if (!value) return false;
  const identity = mediaRefIdentity(value);
  return (
    (Boolean(banner) && identity === mediaRefIdentity(banner)) ||
    (Boolean(bannerMobile) && identity === mediaRefIdentity(bannerMobile))
  );
}

/** Comma-separated country codes → display string, or em dash when empty. */
export function formatOfferCountries(
  countries: string | null | undefined,
): string {
  const formatted = String(countries ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean)
    .join(", ");
  return formatted || "—";
}

export function getOfferDisplayName(
  offer: OfferLike | null | undefined,
): string {
  if (!offer) return "—";
  return offer.offer_name_display || offer.offer_name || "—";
}

/**
 * Square brand logo for admin lists/thumbs — mirrors customer card resolution
 * (non-Drive desktop/mobile, then `logo_circle` for legacy Drive rows, then
 * fallbacks). Keep the order identical to apps/api/src/offer/offer-logo.util.ts so
 * an admin thumbnail never disagrees with what the customer app renders.
 */
export function resolveAdminOfferLogoPath(
  offer: AdminOfferLogoFields | null | undefined,
): string {
  if (!offer) return "";
  const desktop = trimRef(offer.logo_desktop);
  const mobile = trimRef(offer.logo_mobile);
  const circle = trimRef(offer.logo_circle);
  const legacy = trimRef(offer.logo);
  const banner = trimRef(offer.banner);
  const bannerMobile = trimRef(offer.banner_mobile);

  if (desktop && !isBareDriveFileId(desktop)) return desktop;
  if (mobile && !isBareDriveFileId(mobile)) return mobile;

  if (circle && !isBannerDuplicate(circle, banner, bannerMobile)) {
    return circle;
  }

  // `circle` is deliberately absent: a non-banner circle already returned above,
  // and a banner-duplicate circle can never satisfy the guard below.
  for (const value of [desktop, mobile, legacy]) {
    if (value && !isBannerDuplicate(value, banner, bannerMobile)) {
      return value;
    }
  }
  return "";
}

/**
 * Logos & media "Logo" field preview: show the square upload slots first
 * (`logo_desktop` / `logo_mobile`), including legacy bare Drive ids (rendered via
 * `pathImage` thumbnails). Falls back to the card resolver when those are empty.
 */
export function resolveAdminSquareLogoUploadPath(
  offer: AdminOfferLogoFields | null | undefined,
): string {
  if (!offer) return "";
  return (
    trimRef(offer.logo_desktop) ||
    trimRef(offer.logo_mobile) ||
    resolveAdminOfferLogoPath(offer)
  );
}

/**
 * Brand reference strip: partner Involve `logo` when it is a normal HTTPS asset,
 * otherwise the same card-logo resolution used elsewhere in admin.
 */
export function resolveAdminPartnerFeedLogoPath(
  offer: AdminOfferLogoFields | null | undefined,
): string {
  if (!offer) return "";
  const partner = trimRef(offer.logo);
  if (/^https?:\/\//i.test(partner)) {
    return partner;
  }
  return resolveAdminOfferLogoPath(offer);
}

/** Unique, searchable label for brand Autocomplete options. */
export function brandSearchOptionLabel(offer: OfferLike): string {
  const name = getOfferDisplayName(offer);
  const location = formatOfferCountries(offer.countries);
  const locationSuffix = location === "—" ? "" : ` · ${location}`;
  const uniqueSuffix = offer.offer_name?.match(/#\d+/)?.[0] ?? offer._id;
  return `${name}${locationSuffix} · ${uniqueSuffix}`;
}
