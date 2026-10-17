/**
 * #586 REQ-APP-2 — map the public GET /explore/shops envelope (Involve
 * Commission Xtra shops) into the BrandDirectoryStore shape the shop directory
 * already renders. Flag-gated at the call site; on an empty/error feed this
 * yields [] and the directory falls back to the existing offer path (REQ-APP-7).
 */
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

// A single row from GET /explore/shops (display-safe projection, see ExploreService).
export type ExploreShopRow = {
  shopId?: number;
  shopName?: string;
  shopType?: string;
  shopLink?: string;
  shopImage?: string;
  cashbackRate?: number;
  trackingLink?: string;
  categoryKey?: string | null;
  country?: string;
  offerId?: string | null;
};

export type ExploreShopsPayload = {
  data?: ExploreShopRow[];
} | null;

// Cosmetic tints so cards stay visually distinct (mirrors topBrandResource).
const TINTS = ["#EAF4FF", "#FFF3E8", "#EAFBF3", "#F3ECFF", "#FFECF0"] as const;

/**
 * The marketplace a shop sells on, read from its own link ("shopee.co.th" ->
 * "Shopee"); the design-mix card shows it above the shop's name (owner, 2026-10-11).
 */
export function platformFromShopLink(link: string | undefined): string | undefined {
  if (!link) return undefined;
  try {
    const [name] = new URL(link).hostname.replace(/^www\./, "").split(".");
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Boosted cashback → display percent. `cashbackRate` is a fraction (0.015),
 * shown as "1.5%". OPEN-4 (raw boosted vs after-margin) is deferred to the
 * founder; v1 shows the boosted rate directly.
 */
export function formatXtraCashback(rate: number | undefined): string {
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return "";
  const percent = Number((rate * 100).toFixed(2));
  return `${percent}%`;
}

export function mapExploreShopsToDirectoryStores(
  payload: ExploreShopsPayload,
  /** Logged-in user's mongo `_id` — appends `aff_sub=user_id:<id>` to the orphan
   * direct-link exit for per-user attribution (#711 REQ-ATTR-2). Omitted for a
   * guest (REQ-OPEN-3 open) → the link stays publisher-attributed only. */
  _userId?: string | null,
): BrandDirectoryStore[] {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const stores: BrandDirectoryStore[] = [];
  rows.forEach((row, index) => {
    const shopName = row.shopName?.trim();
    const cashback = formatXtraCashback(row.cashbackRate);
    if (!shopName || !cashback) return; // skip unusable rows
    // Prefer the internal shop-detail route (keeps the cashback/terms UX,
    // REQ-APP-5 / REQ-DM-5) when the parent Offer resolved. The `?xtra=1` marker
    // tells the shop-detail screen this is an Involve Xtra shop, so "Shop Now"
    // reuses the pre-minted `trackingLink` + a per-user `aff_sub` instead of
    // minting a fresh per-user link — the `/deeplink/generate` cap stays untouched
    // (#711 / REQ-ATTR-1). For an ORPHAN shop (no parent Offer) exit via the
    // pre-minted affiliate `trackingLink` (attributed), NOT the raw `shopLink` — a
    // raw Shopee URL carries no affiliate params, so those exits were silently
    // unattributed (#711 / REQ-ATTR-2). The orphan click leaves the app directly
    // (no shop-detail screen), so the per-user `aff_sub` is appended to the
    // affiliate `trackingLink` HERE. Fall back to `shopLink` only when no
    // trackingLink exists — aff_sub would be meaningless noise on a raw URL.
    // Orphan rows have no internal offer id, so the API cannot durably register
    // their user-owned click. Hide them until the feed resolves a parent offer;
    // exposing either trackingLink or shopLink would create an unreceipted exit.
    if (!row.offerId) return;
    const href = `/shop/${row.offerId}?xtra=1&xtraShopId=${encodeURIComponent(String(row.shopId))}`;
    stores.push({
      addedAt: "",
      brand: shopName,
      cashback,
      category: "",
      href,
      id: `xtra-${row.shopId ?? index}`,
      label: "",
      logoUri: row.shopImage?.trim() ?? "",
      popularity: index + 1,
      position: index + 1,
      showGrabCoupon: false,
      // Keep the generic type so the directory's shopType filter never hides an
      // Xtra shop; the boosted-cashback distinction rides on `isXtra` (the badge).
      shopType: "normal",
      tint: TINTS[index % TINTS.length],
      isXtra: true,
      platform: platformFromShopLink(row.shopLink),
      xtraShopId: typeof row.shopId === "number" ? row.shopId : undefined,
    });
  });
  return stores;
}
