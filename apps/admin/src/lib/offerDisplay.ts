import { trimTrailingChar } from "@/lib/securityPrimitives";
import type { Offer } from "@/types/api";
import type { OfferID } from "@/types/coupon";

type OfferLike = Pick<
  Offer | OfferID,
  "_id" | "offer_name" | "offer_name_display" | "countries"
> & { partner_display_name?: string };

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
    const path = trimTrailingChar(parsed.pathname, "/");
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
 * Historical admin writes mirrored the uploaded banner into multiple logo fields.
 * A logo that equals the banner is therefore shop cover art, not a brand logo.
 * Compare on identity rather than raw equality so query-string drift cannot make
 * the same wide cover render in a square card.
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

/**
 * The two conversions GoGoCash mints for itself, and what an admin should read
 * instead of the reserved name they carry on the wire.
 *
 * Kept in step with `SYNTHETIC_PAYOUT_OFFER_NAMES` in
 * apps/api/src/withdraw/synthetic-payout-conversion.ts, and with the customer
 * app's own copy in apps/app/src/api/walletTransactions.ts — all three name the
 * same two rows, so all three move together.
 */
const PAYOUT_NAME_BY_OFFER_NAME: Readonly<Record<string, string>> = {
  referral_bonus_conversion: "Referral bonus",
  reward_conversion_quest: "GoGoQuest prize",
};

type ConversionLike = {
  offer_name?: unknown;
  offer_name_display?: unknown;
  quest_synthetic_reward?: unknown;
};

/**
 * What to show in the brand column of a conversion list.
 *
 * A payout we minted joins no offer, so `offer_name_display` is always empty for
 * it and the raw sentinel would otherwise reach the screen. Everything else
 * keeps the existing rule: admin catalogue name first, network name second.
 */
export function conversionDisplayName(
  conversion: ConversionLike | null | undefined,
): string {
  if (!conversion) return "—";
  const rawName = trimRef(conversion.offer_name);
  const minted =
    PAYOUT_NAME_BY_OFFER_NAME[rawName] ??
    (conversion.quest_synthetic_reward === true
      ? PAYOUT_NAME_BY_OFFER_NAME.reward_conversion_quest
      : "");
  if (minted) return minted;
  return trimRef(conversion.offer_name_display) || rawName || "—";
}

export function getOfferDisplayName(
  offer: OfferLike | null | undefined,
  fallback = "—",
): string {
  if (!offer) return fallback;
  return (
    trimRef(offer.offer_name_display) ||
    trimRef(offer.offer_name) ||
    trimRef(offer.partner_display_name) ||
    fallback
  );
}

/**
 * Square brand logo for admin lists/thumbs. Admin is the pre-promote QA surface,
 * so this MUST resolve to the same asset the customer app renders — it is a
 * mirror of `resolvePublicOfferLogo` in apps/api/src/offer/offer-logo.util.ts and
 * apps/app/src/api/offerLogo.ts. Keep all three in sync.
 *
 * The admin "Logo" upload is a square 1:1 that FormOffer labels "shown on
 * product/brand cards across the app"; it lands on `logo_desktop`/`logo_mobile`
 * and is projected to `logo_circle` for compatibility. It is the card source of truth:
 * 1. Non-Drive `logo_desktop` / `logo_mobile` (the admin square upload).
 * 2. Distinct `logo_circle` when it is not a banner copy (legacy 1:1 tiles that
 *    predate the square upload). A bare Drive id on desktop is legacy Involve
 *    media, not a new upload, so it stays in step 3 and a real circle wins for it.
 * 3. Remaining fallbacks (Drive desktop/mobile, Involve `logo`), still skipping banners.
 */
/**
 * Whether this offer's customer brand card will fall back past the admin
 * square upload.
 *
 * Steps 1 and 2 of `resolveAdminOfferLogoPath` (and its API twin) look for a
 * real, non-Drive value on `logo_desktop` / `logo_mobile` — the admin "Logo"
 * field. With neither present the card drops through to whatever legacy art
 * the affiliate feed supplied, which is rarely square and letterboxes badly in
 * a 1:1 tile. That state is invisible in admin today: the offer looks complete
 * because a Banner was uploaded.
 *
 * Deliberately keyed on the square upload rather than on "did the resolver
 * return something", because the actionable answer is always the same — upload
 * a square logo.
 */
export function offerNeedsSquareLogo(
  offer: AdminOfferLogoFields | null | undefined,
): boolean {
  if (!offer) return false;
  const desktop = trimRef(offer.logo_desktop);
  const mobile = trimRef(offer.logo_mobile);
  const hasSquareUpload =
    (Boolean(desktop) &&
      !isBareDriveFileId(desktop) &&
      !isBannerDuplicate(
        desktop,
        trimRef(offer.banner),
        trimRef(offer.banner_mobile),
      )) ||
    (Boolean(mobile) &&
      !isBareDriveFileId(mobile) &&
      !isBannerDuplicate(
        mobile,
        trimRef(offer.banner),
        trimRef(offer.banner_mobile),
      ));
  return !hasSquareUpload;
}

/**
 * Whether this offer has no reviewed merchant domain, so the mint has no
 * curated host to authorize a member's product link against (#1835).
 *
 * The parameter is `unknown` rather than `string[]`: admin rows arrive from
 * `.lean()` reads that do no schema casting, so the declared array type is a
 * promise the database does not keep. A scalar left by a raw-driver write is a
 * real shape this has to survive, and it counts as unconfigured — the mint's
 * container check rejects it too.
 *
 * This is the MINT's rule (any non-blank string counts), matching
 * `UNREVIEWED_MERCHANT_DOMAINS_EXPR` in the API's dashboard aggregation so the
 * per-row pill and the dashboard total can never disagree about which offers
 * they mean. It deliberately does NOT re-implement the backend's hostname
 * character-class check: a present-but-malformed entry is a different problem,
 * already reported by the `discarded` warn on the mint path, and duplicating
 * that validator here would drift from it the first time either side changed.
 */
export function offerNeedsReviewedMerchantDomains(
  offer: { merchant_domains?: unknown } | null | undefined,
): boolean {
  if (!offer) return false;
  const raw = offer.merchant_domains;
  if (!Array.isArray(raw)) return true;
  return !raw.some((entry) => typeof entry === "string" && entry.trim() !== "");
}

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

  if (
    desktop &&
    !isBareDriveFileId(desktop) &&
    !isBannerDuplicate(desktop, banner, bannerMobile)
  ) {
    return desktop;
  }
  if (
    mobile &&
    !isBareDriveFileId(mobile) &&
    !isBannerDuplicate(mobile, banner, bannerMobile)
  ) {
    return mobile;
  }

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
  const banner = trimRef(offer.banner);
  const bannerMobile = trimRef(offer.banner_mobile);
  for (const value of [
    trimRef(offer.logo_desktop),
    trimRef(offer.logo_mobile),
  ]) {
    if (value && !isBannerDuplicate(value, banner, bannerMobile)) {
      return value;
    }
  }
  return resolveAdminOfferLogoPath(offer);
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
