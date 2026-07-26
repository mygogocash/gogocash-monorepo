/** Admin "Logo" uploads land on desktop/mobile; legacy Involve rows still use `logo`. */
export type OfferLogoFields = {
  logo_desktop?: string;
  logo_mobile?: string;
  logo_circle?: string;
  logo?: string;
  /** Used only to avoid treating a banner duplicate stored in logo_circle as a card logo. */
  banner?: string;
  banner_mobile?: string;
};

function trimRef(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Bare Google Drive file ids (legacy admin media) — not https URLs or paths. */
function isBareDriveFileId(value: string): boolean {
  return /^[A-Za-z0-9_-]{10,}$/.test(value);
}

/**
 * Identity of a media ref, ignoring incidental query noise (cache busts, signed
 * URL params, resize hints). Two refs that point at the same host + path are the
 * same asset even when their query strings differ.
 */
function mediaRefIdentity(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/, '');
    const driveId =
      parsed.hostname.toLowerCase() === 'drive.google.com'
        ? parsed.searchParams.get('id')?.trim()
        : '';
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

/**
 * Public/customer card logo (BrandCard / Top Brands tiles). The admin "Logo"
 * upload is a square 1:1 that FormOffer labels "shown on product/brand cards
 * across the app"; it lands on `logo_desktop`/`logo_mobile`, and saving a banner
 * nulls `logo_circle`. So the square upload — not the deprecated `logo_circle` —
 * is the source of truth for the card:
 * 1. Non-Drive `logo_desktop` / `logo_mobile` (the admin square upload).
 * 2. Distinct `logo_circle` when it is not a banner copy (legacy 1:1 tiles that
 *    predate the square upload). A bare Drive id on desktop is legacy Involve
 *    media, not a new upload, so it stays in step 3 and a real circle wins for it.
 * 3. Remaining fallbacks (Drive desktop/mobile, Involve `logo`), still skipping banners.
 */
export function resolvePublicOfferLogo(offer: OfferLogoFields): string {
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
  return '';
}
