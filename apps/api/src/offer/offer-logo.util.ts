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
 * Public/customer card logo (circular BrandCard / Top Brands tiles):
 * 1. Non-Drive `logo_desktop` / `logo_mobile` — the admin "Logo Square (1:1)" upload.
 * 2. Legacy Drive rows: the wide wordmark sits on `logo_desktop` and the 1:1 tile on
 *    `logo_circle`, so a bare Drive id on desktop skips step 1 and the circle wins.
 * 3. Remaining fallbacks (Drive desktop/mobile, Involve `logo`), still skipping banners.
 *
 * Do NOT promote `logo_circle` above step 1. `logo_circle` doubles as the shop
 * "Brand cover" slot, and the admin logo upload path only writes desktop/mobile/logo
 * (admin.service.ts `nextLogoDesktop` vs `nextLogoCircle`) — so a circle-first order
 * makes a fresh square upload invisible to customers while admin still previews it,
 * and lets a wide cover render inside a circular tile.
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

  // `circle` is deliberately absent: a non-banner circle already returned above,
  // and a banner-duplicate circle can never satisfy the guard below.
  for (const value of [desktop, mobile, legacy]) {
    if (value && !isBannerDuplicate(value, banner, bannerMobile)) {
      return value;
    }
  }
  return '';
}
