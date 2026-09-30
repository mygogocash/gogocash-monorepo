import { destinationKindFromUrl } from '@gogocash/analytics-schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import type { NetworkSource } from './affiliate-provider.interface';
import {
  belongsToAuthoritativeHost,
  reviewedMerchantAuthorities,
} from './merchant-authorities';
import { isUnverifiedProductDeeplinkRequest } from './product-deeplink-policy';
import { isTrustedInvolveTrackingLink } from './tracking-link-authority';

/**
 * #3054: the rules an offer's Shop now page must pass before it is saved.
 *
 * A Shop now with no product picked used to mint the network's default link.
 * For TikTok Shop TH (offer 5005) that default opened TikTok's web page and
 * then the For You feed on iPhone, while a link minted for a pasted product
 * page opened the product. The Shop now page makes the general mint take that
 * second path: `resolveMintTarget` sends it to the network as the destination.
 *
 * So a page that saves must also mint. It has to be the merchant's own product
 * page, on the offer's reviewed merchant domains under the mint's host rule,
 * and not refused by the device-acceptance block. Store, campaign and share
 * links are refused: the founder ruled them out for this destination, and the
 * host rule alone would let any page on the merchant's domain through.
 *
 * Nothing here mints, and nothing here changes attribution: the network still
 * mints the member's own link, now pointed at this page.
 */

/** The mint request DTO caps a destination at the same length. */
export const SHOP_NOW_URL_MAX_LENGTH = 2048;

/** Stable API code when the mint refuses an offer's saved Shop now page. */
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
  'The Shop now page must be a full https:// link to a product page.';

/**
 * The analytics classifier's product shapes, plus TikTok Shop's
 * `/shop/pdp/<slug>/<id>`, which that classifier reads as a shop page. Kept
 * here rather than in the classifier so PostHog's `destination_kind` does not
 * move. A path check, not proof: the device test is what shows it opens.
 */
function isProductPage(url: URL, canonical: string): boolean {
  return (
    destinationKindFromUrl(canonical) === 'product' ||
    /(^|\/)pdp\/[^/]+\/\d{5,}\/?$/i.test(url.pathname)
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
  const canonical = url.toString();
  if (!safeTrackingUrlOrNull(canonical)) return refuse(NOT_A_LINK);

  // The mint adds the member itself. A stored aff_sub would put one member's
  // id in catalogue data, or attribute every tap to them.
  if ([...url.searchParams.keys()].some((key) => /^aff_sub\d*$/i.test(key))) {
    return refuse(
      'Remove the aff_sub parameters from the link. GoGoCash adds the member when it mints.',
    );
  }
  // A partner link here would be sent back to the partner as its own
  // destination. An Involve smart link cannot be pinned through this field.
  if (isTrustedInvolveTrackingLink(canonical, offer.tracking_link)) {
    return refuse(
      "This is a partner tracking link. Paste the merchant's own product page instead.",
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
  if (!isProductPage(url, canonical)) {
    return refuse(
      'Use a product page. Store, campaign and share links are not allowed as the Shop now page.',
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
