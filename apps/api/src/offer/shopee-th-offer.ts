/**
 * #4938 / #3130 D12 — Shopee TH CPS (and KOL) programmes prohibit sharing
 * tracking links in chat apps. My offers hides Copy on those rows; the API
 * marks them so the app keeps no partner-host list.
 *
 * A programme is Shopee TH when a reviewed merchant domain is on
 * `shopee.co.th` (or a subdomain), or when the offer name names "Shopee TH".
 */
export function isShopeeThOffer(offer: {
  offer_name?: unknown;
  merchant_domains?: unknown;
}): boolean {
  const domains = Array.isArray(offer.merchant_domains)
    ? offer.merchant_domains
    : [];
  for (const domain of domains) {
    if (typeof domain !== 'string') continue;
    const host = domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    if (host === 'shopee.co.th' || host.endsWith('.shopee.co.th')) {
      return true;
    }
  }
  return /\bshopee\s*th\b/i.test(String(offer.offer_name ?? ''));
}
