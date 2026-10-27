import { isIP } from 'node:net';

import { isImpactAccountClickUrl } from 'src/impact/impact-tracking-link';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import type { NetworkSource } from './affiliate-provider.interface';
import {
  belongsToAuthoritativeHost,
  reviewedMerchantAuthorities,
} from './merchant-authorities';
import { isUnverifiedProductDeeplinkRequest } from './product-deeplink-policy';
import {
  isAccesstradeTrackingLink,
  isTrustedImpactTrackingLink,
  isTrustedInvolveTrackingLink,
  isTrustedOptimiseTrackingLink,
} from './tracking-link-authority';

/**
 * #3054: the rules an offer's Shop now page must pass before it is saved.
 *
 * The page may be any page on the offer's reviewed merchant domains, on any
 * path. It must be an https link with no credentials, on a domain name rather
 * than an IP address, with no aff_sub parameters, and not a partner tracking
 * link on any network. It is also refused on the #2254 device-blocked campaign.
 *
 * Nothing here mints. The Shop now page is only saved and checked; no mint path
 * reads it yet.
 */

/** The mint request DTO caps a destination at the same length. */
export const SHOP_NOW_URL_MAX_LENGTH = 2048;

/** Stable API code when a saved Shop now page is refused. */
export const SHOP_NOW_PAGE_REFUSED_CODE = 'SHOP_NOW_PAGE_REFUSED';

const MINTING_SOURCES: readonly NetworkSource[] = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
];

export type ShopNowUrlOffer = {
  source?: string | null;
  offer_id?: number | null;
  merchant_id?: number | null;
  tracking_link?: string | null;
  merchant_domains?: unknown;
};

// Optional `undefined` members keep every field readable on the union: this
// workspace compiles without strictNullChecks, where `ok` does not narrow.
export type CheckedShopNowUrl =
  | { ok: true; url: string; reason?: undefined }
  | { ok: false; reason: string; url?: undefined };

function refuse(reason: string): CheckedShopNowUrl {
  return { ok: false, reason };
}

const NOT_A_LINK =
  'The Shop now page must be a full https:// link to a page on the merchant website.';

/** A literal IPv4 or IPv6 host. A reviewed domain can name an address, so the host rule alone is not enough. */
function isIpHost(url: URL): boolean {
  return isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0;
}

/**
 * A link a partner network mints or documents as its own redirect. Saved as a
 * Shop now page it would be sent back to the partner as the destination, so
 * every row refuses it. Each family keeps its host list beside its own
 * predicate, and this asks those predicates rather than copying them.
 */
function isPartnerTrackingLink(link: string, offer: ShopNowUrlOffer): boolean {
  return (
    isTrustedInvolveTrackingLink(link, offer.tracking_link) ||
    isAccesstradeTrackingLink(link) ||
    isTrustedImpactTrackingLink(link, offer.tracking_link) ||
    isImpactAccountClickUrl(link) ||
    isTrustedOptimiseTrackingLink(link, offer.tracking_link)
  );
}

/** Checks a pasted Shop now page and returns the stored (canonical) form. */
export function checkShopNowUrl(
  raw: string,
  offer: ShopNowUrlOffer,
): CheckedShopNowUrl {
  // Rows that predate `source` are Involve rows (see the Offer schema).
  const source = String(offer.source ?? 'involve') as NetworkSource;
  if (!MINTING_SOURCES.includes(source)) {
    return refuse(
      'A Shop now page only applies to an offer that mints through a partner network. A manual offer opens its own tracking link.',
    );
  }

  const value = String(raw ?? '').trim();
  if (value.length > SHOP_NOW_URL_MAX_LENGTH) {
    return refuse(
      `The Shop now page link is longer than ${SHOP_NOW_URL_MAX_LENGTH} characters.`,
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse(NOT_A_LINK);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return refuse(NOT_A_LINK);
  }
  if (isIpHost(url)) {
    return refuse(
      'The Shop now page must use a domain name, not an IP address.',
    );
  }
  const canonical = url.toString();
  if (!safeTrackingUrlOrNull(canonical)) return refuse(NOT_A_LINK);

  // The mint adds the member itself. A stored aff_sub would put one member's
  // id in catalogue data, or attribute every tap to them.
  if ([...url.searchParams.keys()].some((key) => /^aff_sub\d*$/i.test(key))) {
    return refuse(
      'Remove the aff_sub parameters from the link. GoGoCash adds the member when it mints.',
    );
  }
  if (isPartnerTrackingLink(canonical, offer)) {
    return refuse(
      "This is a partner tracking link. Paste a page on the merchant's own website instead.",
    );
  }

  const { authorities } = reviewedMerchantAuthorities(source, {
    merchant_domains: offer.merchant_domains as string[] | undefined,
    preview_url: undefined,
  });
  if (authorities.length === 0) {
    return refuse(
      'Add the merchant website domains first. The Shop now page must be on one of them.',
    );
  }
  if (!belongsToAuthoritativeHost(canonical, authorities)) {
    return refuse(
      `${url.hostname} is not in this offer's merchant website domains. Add it there first, or use a page on one of them.`,
    );
  }
  if (
    isUnverifiedProductDeeplinkRequest({
      source,
      offerId: Number(offer.offer_id),
      merchantId: Number(offer.merchant_id),
      targetUrl: canonical,
    })
  ) {
    return refuse(
      'Product links on this campaign failed device tests (#2254), so it cannot have a Shop now page yet.',
    );
  }
  return { ok: true, url: canonical };
}
