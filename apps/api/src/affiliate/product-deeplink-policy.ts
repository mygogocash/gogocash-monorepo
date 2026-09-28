/** Stable API code consumed by the mobile fail-closed mint path. */
export const AFFILIATE_DESTINATION_UNVERIFIED_CODE =
  'AFFILIATE_DESTINATION_UNVERIFIED';

type ProductDeeplinkRequest = {
  source: string;
  offerId: number;
  merchantId: number;
  targetUrl?: string;
};

/**
 * Campaigns whose product deeplinks failed physical-device acceptance.
 *
 * #1410: Involve offer 5031 / merchant 103877 produced a member-attributed
 * Shopee short link, but both a resolved product URL and a full product URL
 * settled on Shopee HomeActivity. Keep the block narrow and remove an entry
 * only after the exact campaign passes signed-in Android product + attribution
 * acceptance. A server-side redirect probe is not a substitute: it records a
 * synthetic provider click and cannot reproduce Android App Links.
 *
 * #2254 owns lifting this. Android dogfood on 5 Sep (Seeker, APK 1.0.8/106)
 * **FAIL**ed: Shop Now still settled on `HomeActivity_` for both the short link
 * and `/opaanlp/12700335/...`, so the entry stays. The entry has no expiry BY
 * DESIGN — only a device PASS can remove it. Refusals are countable: the client
 * reports this 422 as `destination_mismatch` (#2269).
 */
const UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS = new Set(['involve:5031:103877']);

const SHOPEE_HOST =
  /(^|\.)shopee\.(?:com(?:\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})$/i;

/** Shared with the admin shop-link rules (#2835) so both refuse the same product URLs. */
export function isShopeeProductDestination(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'shp.ee' || host.endsWith('.shp.ee')) {
    return true;
  }
  if (!SHOPEE_HOST.test(host)) {
    return false;
  }

  // Regional Shopee share hosts are redirect tokens with no durable product
  // identity in their path. They require expansion before a campaign mint.
  if (/^s\.shopee\./i.test(host)) {
    return true;
  }

  const path = url.pathname;
  return (
    /\/product\/\d+\/\d+(?:\/|$)/i.test(path) ||
    /(?:^|[-/])i\.\d+\.\d+(?:\/|$)/i.test(path) ||
    /^\/[^/]+\/\d+\/\d+\/?$/.test(path)
  );
}

/** True only for a known-broken campaign carrying a Shopee product target. */
export function isUnverifiedProductDeeplinkRequest(
  request: ProductDeeplinkRequest,
): boolean {
  if (!request.targetUrl) {
    return false;
  }
  const campaign = `${request.source}:${request.offerId}:${request.merchantId}`;
  return (
    UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS.has(campaign) &&
    isShopeeProductDestination(request.targetUrl)
  );
}
