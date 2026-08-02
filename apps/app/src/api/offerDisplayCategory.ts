import type { OfferDisplayTags as OfferDisplayTagsContract } from "@gogocash/contracts";

// Defensive partial of the canonical contract (#19 P4-1): the customer app
// types only the fields it consumes and treats them all as optional, but the
// field names/types are derived from @gogocash/contracts so they cannot drift.
export type OfferDisplayTags = Partial<
  Pick<
    OfferDisplayTagsContract,
    | "brand_category_enabled"
    | "brand_category_label"
    | "extra_cashback_tag"
    | "grab_coupon_tag"
    | "expire_in_days_enabled"
    | "expire_in_days"
  >
>;

export type OfferDisplayCategorySource = {
  categories?: string;
  offer_display_tags?: OfferDisplayTags | null;
};

/**
 * Admin "Expire in {n} days" tag → the day count to render, or null when the
 * toggle is off or no valid positive count is set. Single source of truth for
 * the catalog card + shop-detail pills (mirrors the grab_coupon_tag rule so the
 * customer render can't drift from the admin toggle).
 */
export function resolveExpireInDays(
  offer: { offer_display_tags?: OfferDisplayTags | null },
): number | null {
  const tags = offer.offer_display_tags;
  if (tags?.expire_in_days_enabled !== true) return null;
  const n = tags.expire_in_days;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Customer category precedence:
 * 1. an explicitly enabled, non-empty admin override;
 * 2. the partner-feed category snapshot;
 * 3. the caller's surface-specific fallback.
 */
export function resolveOfferDisplayCategory(
  offer: OfferDisplayCategorySource,
  fallback: string,
): string {
  const override = offer.offer_display_tags?.brand_category_label?.trim();
  if (offer.offer_display_tags?.brand_category_enabled === true && override) {
    return override;
  }

  return offer.categories?.trim() || fallback;
}
