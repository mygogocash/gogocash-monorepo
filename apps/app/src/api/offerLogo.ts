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
 * Public/customer card logo (circular BrandCard / Top Brands tiles):
 * 1. Non-Drive `logo_desktop` / `logo_mobile` — the admin "Logo Square (1:1)" upload.
 * 2. Legacy Drive rows: a bare Drive id on desktop skips step 1, so `logo_circle`
 *    (the 1:1 tile on those rows) wins.
 * 3. Remaining fallbacks, still skipping banner duplicates.
 *
 * Do NOT promote `logo_circle` above step 1 — it doubles as the shop "Brand cover"
 * (see `resolveShopPageBannerUri` below), so a circle-first order renders the same
 * wide cover as both the shop hero and the circular logo.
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
  return undefined;
}

/** Shop hero: dedicated banner first, then admin "Brand cover" (logo_circle). */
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
