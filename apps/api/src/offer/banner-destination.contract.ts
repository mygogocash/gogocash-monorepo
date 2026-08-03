/**
 * Runtime copy of the banner destination contract (#1412).
 *
 * The canonical definition is `packages/contracts/src/banner-destination.ts`.
 * It lives twice because the API's SWC-built runtime cannot load the
 * source-consumed contracts package — the same arrangement
 * `SPECIFIC_PAGE_BANNER_TARGETS` and `CATEGORY_ICON_KEYS` already use. Drift is
 * a red build via `banner-destination.contract-parity.spec.ts`.
 */

export const BANNER_LINK_KINDS = ['external', 'app'] as const;
export type BannerLinkKind = (typeof BANNER_LINK_KINDS)[number];

/**
 * Absent MUST mean external: every banner in production stores a URL in
 * `link_N`, and reading one of those as a destination key would send members
 * nowhere.
 */
export const DEFAULT_BANNER_LINK_KIND: BannerLinkKind = 'external';

export const BANNER_APP_DESTINATION_KEYS = [
  'home',
  'golink',
  'quest',
  'wallet',
  'profile',
  'brands',
  'search',
  'favorites',
  'referral',
  'membership',
  'missingOrders',
  'creditScore',
] as const;

export const BANNER_APP_PARAM_DESTINATION_KEYS = [
  'shop',
  'category',
  'questRound',
] as const;

export function isBannerLinkKind(value: unknown): value is BannerLinkKind {
  return (
    typeof value === 'string' &&
    (BANNER_LINK_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Accepts a fixed key (`quest`) or a parameterised one (`shop:abc123`).
 *
 * Validated on write so a banner can never be saved pointing somewhere the app
 * cannot route: the failure belongs in front of the admin at save time, not in
 * front of a member at tap time.
 */
export function isBannerAppDestination(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return false;
  }

  if ((BANNER_APP_DESTINATION_KEYS as readonly string[]).includes(trimmed)) {
    return true;
  }

  const separator = trimmed.indexOf(':');
  if (separator <= 0) {
    return false;
  }

  return (
    (BANNER_APP_PARAM_DESTINATION_KEYS as readonly string[]).includes(
      trimmed.slice(0, separator),
    ) && trimmed.slice(separator + 1).trim() !== ''
  );
}
