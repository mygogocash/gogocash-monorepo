/**
 * #503 — map the public GET /explore/deals envelope (Involve Commission Xtra
 * voucher campaigns) into the BrandDirectoryStore shape the shop directory
 * already renders, for the brand-detail "Explore more Deals" rail. Mirrors
 * exploreShopsResource. Only campaigns that carry a redeemable voucher code are
 * shown (the value slot renders the code, caption overridden to "Voucher");
 * on an empty/error feed this yields [] and the rail simply hides.
 */
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

// A single row from GET /explore/deals (display-safe projection, see ExploreService).
export type ExploreDealRow = {
  campaignBannerId?: number;
  offerName?: string;
  campaignName?: string;
  description?: string;
  voucherCode?: string;
  bannerImageUrl?: string;
  categoryKey?: string | null;
  offerId?: string | null;
};

export type ExploreDealsPayload = {
  data?: ExploreDealRow[];
} | null;

// Cosmetic tints so cards stay visually distinct (mirrors exploreShopsResource).
const TINTS = ["#EAF4FF", "#FFF3E8", "#EAFBF3", "#F3ECFF", "#FFECF0"] as const;

export function mapExploreDealsToDirectoryStores(
  payload: ExploreDealsPayload,
): BrandDirectoryStore[] {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const stores: BrandDirectoryStore[] = [];
  rows.forEach((row, index) => {
    const title = row.campaignName?.trim() || row.offerName?.trim();
    const voucher = row.voucherCode?.trim();
    // Campaigns are coupons (Involve `POST /campaigns/all`, coupons only), so a
    // row is only useful with a redeemable code and a name — skip otherwise.
    if (!title || !voucher) return;
    // Only the internal shop-detail route, whose Shop Now mints a member-tagged
    // link. #3130: a deal with no parent Offer used to open the raw partner
    // `trackingLink`, which carries no member tag — skip it instead.
    if (!row.offerId) return;
    const href = `/shop/${row.offerId}`;
    stores.push({
      addedAt: "",
      brand: title,
      // The voucher code rides the card's value slot; the caller overrides the
      // caption to "Voucher" (deals carry no cashback rate).
      cashback: voucher,
      category: "",
      href,
      id: `deal-${row.campaignBannerId ?? index}`,
      label: "",
      logoUri: row.bannerImageUrl?.trim() ?? "",
      popularity: index + 1,
      position: index + 1,
      showGrabCoupon: false,
      shopType: "normal",
      tint: TINTS[index % TINTS.length],
      isXtra: true,
    });
  });
  return stores;
}
