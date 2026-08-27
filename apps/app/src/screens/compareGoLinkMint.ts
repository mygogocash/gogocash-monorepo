import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import type { CompareRankedItem } from "@mobile/api/compareRank";

export function compareOfferFromRank(
  item: CompareRankedItem,
): GoLinkOfferLike | null {
  if (!item.mintable || !item.shop_id) return null;
  if (item.catalog_offer_id == null || item.merchant_id == null) return null;
  return {
    _id: item.shop_id,
    offer_id: item.catalog_offer_id,
    merchant_id: item.merchant_id,
    offer_name: item.brand_name ?? undefined,
    source:
      item.source === "involve" ||
      item.source === "optimise" ||
      item.source === "manual" ||
      item.source === "accesstrade"
        ? item.source
        : undefined,
  };
}
