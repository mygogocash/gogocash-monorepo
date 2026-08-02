/** Mirror apps/api/src/offer/offer-logo.util.ts for client-side offer media. */
export type OfferLogoFields = {
  logo_desktop?: string;
  logo_mobile?: string;
  logo_circle?: string;
  logo?: string;
  banner?: string;
  banner_mobile?: string;
};

function trimRef(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Bare Google Drive file ids (legacy admin media) — not https URLs or paths. */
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
 * Compare on identity rather than raw equality so a row whose `logo_circle`
 * drifted from the banner by a query string still falls through to the square
 * upload — otherwise a wide banner renders inside a circular brand tile.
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

/**
 * Public/customer card logo (BrandCard / Top Brands tiles). Mirror of the API
 * resolver in apps/api/src/offer/offer-logo.util.ts — keep in sync. The admin
 * "Logo" square 1:1 upload lands on `logo_desktop`/`logo_mobile` and is the card
 * source of truth; `logo_circle` is the deprecated legacy field:
 * 1. Non-Drive `logo_desktop` / `logo_mobile` (the admin square upload).
 * 2. Distinct `logo_circle` when it is not a banner copy (legacy 1:1 tiles). A
 *    bare Drive id on desktop is legacy Involve media, not a new upload, so it
 *    stays in step 3 and a real circle wins for it.
 * 3. Remaining fallbacks, still skipping banner duplicates.
 */
export function resolvePublicOfferLogo(
  offer: OfferLogoFields,
): string | undefined {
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
  return undefined;
}

/** Shop hero: dedicated banner first, then the historical cover alias. */
export function resolveShopPageBannerUri(offer: {
  banner?: string;
  banner_mobile?: string;
  logo_circle?: string;
}): string | undefined {
  const value =
    offer.banner?.trim() ||
    offer.banner_mobile?.trim() ||
    offer.logo_circle?.trim() ||
    "";
  return value || undefined;
}
