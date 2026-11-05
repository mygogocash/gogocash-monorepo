import { isIP } from 'node:net';

import { goLinkBrandTokenFromHost } from 'src/golink/golink-preview.util';

/**
 * #2587 slice 1 — the host rules the server-side GoGoLink resolver judges a
 * paste by. Each helper mirrors a customer-app rule in
 * `apps/app/src/features/golinkResolve.ts` / `goLinkMintTarget.ts` so the
 * server decision and the client fallback agree while both exist. None of
 * them fetches anything: the only outbound request stays the SSRF-bounded
 * preview walk.
 */

/** Every status the resolver can settle a paste on. */
export const GOLINK_DECISION_STATUSES = [
  'matched',
  'unmatched',
  'product_not_covered',
  'coverage_check_failed',
  'link_unresolved',
  'invalid_url',
] as const;
export type GoLinkDecisionStatus = (typeof GOLINK_DECISION_STATUSES)[number];

/** Why the resolver settled where it did. One reason per status branch. */
export const GOLINK_DECISION_REASONS = [
  'merchant_domain_match',
  'catalog_match',
  'xtra_shop_match',
  'no_brand_token',
  'no_catalog_match',
  'no_xtra_coverage',
  'xtra_lookup_failed',
  'short_link_unresolved',
  'shopee_food_not_supported',
  'invalid_url',
] as const;
export type GoLinkDecisionReason = (typeof GOLINK_DECISION_REASONS)[number];

function normalizeHost(hostname: string): string {
  return hostname
    .replace(/\.$/, '')
    .replace(/^www\./i, '')
    .toLowerCase();
}

function isIpHost(host: string): boolean {
  return isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}

/** Same bound as the route's DTO; a longer value is not a shop link. */
const MAX_RESOLVABLE_URL_LENGTH = 2048;

/**
 * Parse a pasted value the resolver may judge: http(s), a dotted hostname, no
 * IP literal, no credentials, no explicit port, at most 2048 characters.
 * Returns null for anything else (`invalid_url`). Judging is a catalog read
 * only: nothing here, or downstream of it, fetches the URL.
 */
export function parseGoLinkResolvableUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_RESOLVABLE_URL_LENGTH) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return null;
  }
  const host = normalizeHost(parsed.hostname);
  if (!host || !host.includes('.') || isIpHost(host)) {
    return null;
  }
  return parsed;
}

/**
 * Brand token for matching. Allow-listed marketplace hosts use the preview
 * allowlist's suffix (the same token Compare uses); any other host falls back
 * to its registrable label, exactly like the client's `goLinkBrandToken`, so a
 * brand site the allowlist does not know (`oppo.com`, `central.co.th`) can
 * still match its catalog offer. Labels shorter than three characters are
 * refused: `jd.co.th` would otherwise match JD Sports.
 */
export function goLinkMatchBrandTokenFromHost(hostname: string): string | null {
  const host = normalizeHost(hostname);
  if (!host || isIpHost(host)) {
    return null;
  }
  const allowlisted = goLinkBrandTokenFromHost(host);
  if (allowlisted) {
    return allowlisted;
  }
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 2) {
    return null;
  }
  const twoLetterTail =
    labels.length >= 3 &&
    labels[labels.length - 1].length === 2 &&
    labels[labels.length - 2].length <= 3;
  const registrable = twoLetterTail
    ? labels[labels.length - 3]
    : labels[labels.length - 2];
  return registrable && registrable.length >= 3 ? registrable : null;
}

/**
 * Redirect-only Shopee share hosts: the path is an opaque token, so the
 * destination must be walked before it can be judged (#1410). Mirrors the
 * client's `goLinkTargetRequiresResolution`.
 */
export function goLinkHostRequiresResolution(hostname: string): boolean {
  const host = hostname.replace(/\.$/, '').toLowerCase();
  return (
    host === 'shp.ee' ||
    host.endsWith('.shp.ee') ||
    host.startsWith('s.shopee.')
  );
}

/**
 * #4951: a ShopeeFood link: the `spf.shopee.co.th` share host, or, on a
 * Shopee host, a `/now-food` page or a link tagged `utm_medium=affiliate_food`
 * (the `mmp.shopee.co.th/mmp/v1/uls_click` hop an spf link redirects to,
 * #2615). ShopeeFood is a separate affiliate programme from the Shopee
 * marketplace, so a Shopee marketplace link cannot track its orders, and
 * GoGoLink refuses these instead of minting one (#2615 step 2). Mirrors the
 * client's `isShopeeFoodGoLinkUrl`.
 */
export function isShopeeFoodUrl(url: URL): boolean {
  const host = normalizeHost(url.hostname);
  if (host === 'spf.shopee.co.th') {
    return true;
  }
  if (goLinkMatchBrandTokenFromHost(host) !== 'shopee') {
    return false;
  }
  return (
    /^\/now-food(?:\/|$)/i.test(url.pathname) ||
    url.searchParams
      .getAll('utm_medium')
      .some((medium) => medium.trim().toLowerCase() === 'affiliate_food')
  );
}

/**
 * Shopee shop id embedded in a product URL (`i.{shop}.{item}`,
 * `/product/{shop}/{item}`, `/{username}/{shop}/{item}`). Mirrors the client's
 * `parseShopeeShopIdFromUrl`; anything else is not a product page.
 */
export function parseShopeeShopIdFromUrl(url: URL): number | null {
  if (goLinkMatchBrandTokenFromHost(url.hostname) !== 'shopee') {
    return null;
  }
  const pathname = url.pathname;
  const match =
    pathname.match(/(?:^|\/|-)i\.(\d+)\.(\d+)/i) ??
    pathname.match(/\/product\/(\d+)\/(\d+)/i) ??
    pathname.match(/^\/[^/]+\/(\d+)\/(\d+)\/?$/);
  if (!match?.[1]) {
    return null;
  }
  const shopId = Number(match[1]);
  return Number.isSafeInteger(shopId) && shopId > 0 ? shopId : null;
}

/**
 * Xtra inventory is Shopee Thailand only. A product URL there can only be
 * tracked through an Xtra shop row: the parent campaign drops the member on
 * the Shopee home feed (#1410, build 0.7.0 (73)). Mirrors the client's
 * `goLinkProductRequiresXtraCoverage`; an absent country means Thailand.
 */
export function goLinkXtraShopIdRequiringCoverage(options: {
  brandToken: string | null;
  url: URL;
  country?: string | null;
}): number | null {
  if (options.brandToken !== 'shopee') {
    return null;
  }
  const code = (options.country ?? 'TH').trim().toUpperCase();
  if (code !== 'TH') {
    return null;
  }
  return parseShopeeShopIdFromUrl(options.url);
}
