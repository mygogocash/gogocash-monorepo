/**
 * #503 — map the public GET /explore/deals envelope (Involve Commission Xtra
 * campaigns/vouchers) into the BrandDirectoryStore shape the shop-detail rails
 * already render. Used for the platform-brand "Explore more Products" rail,
 * scoped by ?platformOfferId=. On an empty/error feed this yields [] and the
 * rail hides itself.
 */
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

// A single row from GET /explore/deals (display-safe projection, see ExploreService).
export type ExploreDealRow = {
  campaignBannerId?: number;
  offerName?: string;
  campaignName?: string;
  description?: string;
  bannerImageUrl?: string;
  trackingLink?: string;
  categoryKey?: string | null;
  offerId?: string | null;
};

export type ExploreDealsPayload = {
  data?: ExploreDealRow[];
} | null;

// Cosmetic tints so cards stay visually distinct (mirrors exploreShopsResource).
const TINTS = ["#EAF4FF", "#FFF3E8", "#EAFBF3", "#F3ECFF", "#FFECF0"] as const;

export function mapExploreDealsToCards(
  payload: ExploreDealsPayload,
): BrandDirectoryStore[] {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const stores: BrandDirectoryStore[] = [];
  rows.forEach((row, index) => {
    const name = row.campaignName?.trim() || row.offerName?.trim();
    if (!name) return; // skip unusable rows
    // No dedicated deal-detail route yet — route to the parent platform brand
    // page when it resolved (keeps the user in-app), else the deal's affiliate
    // link. A deal-detail route is a follow-up.
    const href = row.offerId
      ? `/shop/${row.offerId}`
      : (row.trackingLink?.trim() ?? "");
    if (!href) return;
    stores.push({
      addedAt: "",
      brand: name,
      // Campaigns carry no cashback rate; BrandCard hides the empty chip.
      cashback: "",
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
