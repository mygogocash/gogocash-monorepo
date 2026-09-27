"use client";

import { useQuery } from "@tanstack/react-query";

import {
  fetchFlashSaleOfferLabel,
  searchFlashSaleCoupons,
} from "@/lib/flashSaleApi";
import type { FlashSaleDraftItem } from "./flashSaleEditorModel";

/** Shared with the picker's empty-search coupon query, so the list is fetched once. */
export const flashSaleCouponOptionsQueryKey = (search: string) =>
  ["flash-sale", "coupon-options", search.trim()] as const;

export const flashSaleBrandOptionsQueryKey = (search: string, market: string) =>
  ["flash-sale", "brand-options", market, search.trim()] as const;

/**
 * The display name of one campaign item.
 *
 * A saved campaign stores refs only (`{ kind, refId }`). Items picked in this
 * session carry their label already; saved ones are resolved from the same
 * admin reads the picker uses — the brand by id, the coupon from the coupon
 * list. When a name cannot be resolved the raw id is shown, never a guess.
 */
function useFlashSaleItemLabel(item: FlashSaleDraftItem): string {
  const needsLookup = !item.label;
  const offerLabel = useQuery({
    queryKey: ["flash-sale", "offer-label", item.refId],
    queryFn: () => fetchFlashSaleOfferLabel(item.refId),
    enabled: needsLookup && item.kind === "offer",
    staleTime: 5 * 60_000,
    retry: false,
  });
  const coupons = useQuery({
    queryKey: flashSaleCouponOptionsQueryKey(""),
    queryFn: () => searchFlashSaleCoupons(""),
    enabled: needsLookup && item.kind === "coupon",
    staleTime: 60_000,
    retry: false,
  });

  if (item.label) return item.label;
  if (item.kind === "offer" && offerLabel.data && offerLabel.data !== "—") {
    return offerLabel.data;
  }
  if (item.kind === "coupon") {
    const match = coupons.data?.find((option) => option.refId === item.refId);
    if (match) return match.label;
  }
  return `${item.kind === "offer" ? "Brand" : "Coupon"} ${item.refId}`;
}

export default function FlashSaleItemLabel({
  item,
}: {
  item: FlashSaleDraftItem;
}) {
  return <>{useFlashSaleItemLabel(item)}</>;
}
