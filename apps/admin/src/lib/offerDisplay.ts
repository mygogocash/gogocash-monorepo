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
 * URL params, resize hints). Two refs that point at the same host + path are the
 * same asset even when their query strings differ.
 *
 * Mirror of `mediaRefIdentity` in apps/api/src/offer/offer-logo.util.ts and
 * apps/app/src/api/offerLogo.ts — keep all three in sync.
 */
function mediaRefIdentity(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/, "");
    const driveId =
      parsed.hostname.toLowerCase() === "drive.google.com"
        ? parsed.searchParams.get("id")?.trim()
        : "";
    if (driveId) {
      return `${parsed.host.toLowerCase()}${path}?id=${encodeURIComponent(driveId)}`;
    }
    return `${parsed.host.toLowerCase()}${path}`;
  } catch {
    return value;
  }
}

/**
 * Admin write paths mirror the uploaded banner into `logo_circle` (offer.service
 * `bannerAsset`, admin.service `nextLogoCircle`), so a circle that equals the banner
 * is shop cover art, not a brand logo. Compare on identity rather than raw equality:
 * a row whose circle drifted from the banner by a query string (cache bust, signed
 * URL, resize param) must still be rejected, or a wide cover renders in a circle.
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
 * Square brand logo for admin lists/thumbs. Admin is the pre-promote QA surface,
 * so this MUST resolve to the same asset the customer app renders — it is a
 * mirror of `resolvePublicOfferLogo` in apps/api/src/offer/offer-logo.util.ts and
 * apps/app/src/api/offerLogo.ts. Keep all three in sync.
 *
 * The admin "Logo" upload is a square 1:1 that FormOffer labels "shown on
 * product/brand cards across the app"; it lands on `logo_desktop`/`logo_mobile`,
 * and saving a banner nulls `logo_circle`. So the square upload — not the
 * deprecated `logo_circle` — is the source of truth for the card:
 * 1. Non-Drive `logo_desktop` / `logo_mobile` (the admin square upload).
 * 2. Distinct `logo_circle` when it is not a banner copy (legacy 1:1 tiles that
 *    predate the square upload). A bare Drive id on desktop is legacy Involve
 *    media, not a new upload, so it stays in step 3 and a real circle wins for it.
 * 3. Remaining fallbacks (Drive desktop/mobile, Involve `logo`), still skipping banners.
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

  for (const value of [desktop, mobile, circle, legacy]) {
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
