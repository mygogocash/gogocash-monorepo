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
 * Historical admin writes mirrored the uploaded banner into multiple logo fields.
 * A logo that equals the banner is therefore shop cover art, not a brand logo.
 * Compare on identity rather than raw equality: a row whose value drifted from the
 * banner by a query string (cache bust, signed URL, resize param) must still be
 * rejected, or a wide cover renders in a square card.
 */
export function isOfferCoverMediaRef(
  value: string,
  offer: Pick<OfferLogoFields, 'banner' | 'banner_mobile'>,
): boolean {
  if (!value) return false;
  const banner = trimRef(offer.banner);
  const bannerMobile = trimRef(offer.banner_mobile);
  const identity = mediaRefIdentity(value);
  return (
    (Boolean(banner) && identity === mediaRefIdentity(banner)) ||
    (Boolean(bannerMobile) && identity === mediaRefIdentity(bannerMobile))
  );
}

/**
 * Public/customer card logo (BrandCard / Top Brands tiles). The admin "Logo"
 * upload is a square 1:1 that FormOffer labels "shown on product/brand cards
 * across the app"; it lands on `logo_desktop`/`logo_mobile` and is also projected
 * to `logo_circle` for compatibility. The square upload is the card source of truth:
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
  if (
    desktop &&
    !isBareDriveFileId(desktop) &&
    !isOfferCoverMediaRef(desktop, offer)
  ) {
    return desktop;
  }
  if (
    mobile &&
    !isBareDriveFileId(mobile) &&
    !isOfferCoverMediaRef(mobile, offer)
  ) {
    return mobile;
  }

  if (circle && !isOfferCoverMediaRef(circle, offer)) {
    return circle;
  }

  for (const value of [desktop, mobile, circle, legacy]) {
    if (value && !isOfferCoverMediaRef(value, offer)) {
      return value;
    }
  }
  return '';
}
