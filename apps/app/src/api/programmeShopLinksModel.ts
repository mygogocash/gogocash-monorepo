/**
 * #2835 (D15): the shops inside Shopee or Lazada that the admin Shops page
 * links to a programme, as `GET /shop-links` returns them to members.
 *
 * The server sends shops only while SHOP_LINKS_MEMBER_ENABLED is on, and only
 * after checking each shop page against the programme's reviewed domains and
 * the Shopee product-page block, so `shopUrl` is the deeplink the member mint
 * (`POST /affiliate/tracking-link`) accepts. The answer carries no rate and
 * the app shows none: nothing pays a per-shop rate yet.
 */
export type ProgrammeShopLink = {
  readonly id: string;
  readonly shopName: string;
  /** The shop's own page inside Shopee or Lazada: the member mint's deeplink. */
  readonly shopUrl: string;
  readonly logoUrl: string | null;
};

/** The server's own cap (MEMBER_SHOP_LINKS_LIMIT in the API). */
const PROGRAMME_SHOP_LINKS_LIMIT = 50;

/** An absolute https URL with a host and no spaces. */
const HTTPS_URL = /^https:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function httpsUrl(value: unknown): string | null {
  const url = text(value);
  return url && HTTPS_URL.test(url) ? url : null;
}

/** `GET /shop-links` for one programme, by the member mint's own identity. */
export function programmeShopLinksPath(identity: {
  readonly merchantId: number;
  readonly offerId: number;
  readonly source: string;
}): string {
  return `/shop-links?source=${encodeURIComponent(identity.source)}&offer_id=${encodeURIComponent(String(identity.offerId))}&merchant_id=${encodeURIComponent(String(identity.merchantId))}`;
}

/**
 * The server's answer, checked again. A row without an id, a name or an https
 * shop page is dropped (it could not be opened safely); a repeated id keeps
 * its first row; at most 50 rows. Anything that is not the expected shape,
 * and the switch-off answer `{ shops: [] }`, is no shops.
 */
export function parseProgrammeShopLinks(payload: unknown): ProgrammeShopLink[] {
  if (typeof payload !== "object" || payload === null) return [];
  const rows = (payload as { shops?: unknown }).shops;
  if (!Array.isArray(rows)) return [];
  const shops: ProgrammeShopLink[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (shops.length >= PROGRAMME_SHOP_LINKS_LIMIT) break;
    if (typeof row !== "object" || row === null) continue;
    const record = row as Record<string, unknown>;
    const id = text(record.id);
    const shopName = text(record.shop_name);
    const shopUrl = httpsUrl(record.shop_url);
    if (!id || !shopName || !shopUrl || seen.has(id)) continue;
    seen.add(id);
    shops.push({ id, logoUrl: httpsUrl(record.logo_url), shopName, shopUrl });
  }
  return shops;
}
