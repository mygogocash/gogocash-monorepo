import { isIP } from 'node:net';

import { isAllowedGoLinkPreviewHost } from 'src/golink/golink-preview.util';

import type { CompetitorPlatform } from 'src/offer/competitor-rates';

/**
 * Compare-only Shopback hosts. Do **not** add these to the GoLink allowlist —
 * we never mint or preview-fetch shopback.co.th.
 */
const COMPETITOR_HOSTS = new Set(['shopback.co.th']);

/**
 * First path segment → catalog brand token. Only tokens we can mint via
 * GoLink's host allowlist get a canonical merchant origin.
 */
const BRAND_CANONICAL_ORIGIN: Readonly<Record<string, string>> = {
  shopee: 'https://shopee.co.th',
  lazada: 'https://www.lazada.co.th',
  agoda: 'https://www.agoda.com',
  klook: 'https://www.klook.com',
  trip: 'https://www.trip.com',
  traveloka: 'https://www.traveloka.com',
  tiktok: 'https://www.tiktok.com',
  amazon: 'https://www.amazon.com',
  aliexpress: 'https://www.aliexpress.com',
  sephora: 'https://www.sephora.co.th',
  watsons: 'https://www.watsons.co.th',
  konvy: 'https://www.konvy.com',
};

export type CompareCompetitorHost = {
  platform: CompetitorPlatform;
  brandToken: string;
  canonicalMerchantUrl: string;
};

function registrableHost(hostname: string): string {
  return hostname
    .replace(/^www\./i, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

export function isCompareCompetitorHost(hostname: string): boolean {
  const host = registrableHost(hostname);
  if (!host || isIP(host.replace(/^\[|\]$/g, '')) !== 0) {
    return false;
  }
  return COMPETITOR_HOSTS.has(host);
}

export function canonicalMerchantUrlForBrandToken(
  brandToken: string,
): string | null {
  const token = brandToken.trim().toLowerCase();
  return BRAND_CANONICAL_ORIGIN[token] ?? null;
}

/**
 * Parse a pasted competitor URL for Compare rank only.
 * Returns null when the URL is not a compare competitor host, or when the
 * path slug is not an allowlisted brand token.
 */
export function parseCompareCompetitorHost(
  value: string,
): CompareCompetitorHost | null {
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    !isCompareCompetitorHost(parsed.hostname)
  ) {
    return null;
  }
  const segment = parsed.pathname
    .split('/')
    .map((part) => part.trim().toLowerCase())
    .find((part) => part.length > 0);
  if (!segment) {
    return null;
  }
  const canonicalMerchantUrl = canonicalMerchantUrlForBrandToken(segment);
  if (!canonicalMerchantUrl) {
    return null;
  }
  return {
    platform: 'shopback',
    brandToken: segment,
    canonicalMerchantUrl,
  };
}

/** Pin: Shopback is compare-only and must never become a GoLink preview host. */
export function shopbackIsGoLinkForbidden(): boolean {
  return (
    !isAllowedGoLinkPreviewHost('shopback.co.th') &&
    !isAllowedGoLinkPreviewHost('www.shopback.co.th')
  );
}
