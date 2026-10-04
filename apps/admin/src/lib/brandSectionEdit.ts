import { isDirty } from "@/lib/isDirty";
import { normalizeOfferDisplayTags, type OfferDisplayTags } from "@/types/api";

export type BrandSectionEditValues = {
  offer_name_display: string;
  lookup_value: string;
  disabled: boolean;
  extra_store: boolean;
  is_platform?: boolean;
  /** #3112: "Partner allows cashback"; null = not answered. */
  cashback_allowed?: boolean | null;
  offer_display_tags: OfferDisplayTags;
  syncLookup: boolean;
};

function normalizeBrandSectionEditValues(
  values: BrandSectionEditValues,
): BrandSectionEditValues {
  return {
    ...values,
    // A synced draft can arrive with neither (#2885): treat missing as empty.
    offer_name_display: (values.offer_name_display ?? "").trim(),
    lookup_value: (values.lookup_value ?? "").trim(),
    offer_display_tags: normalizeOfferDisplayTags(values.offer_display_tags),
  };
}

export function isBrandSectionDirty(
  current: BrandSectionEditValues,
  snapshot: BrandSectionEditValues | null,
): boolean {
  if (!snapshot) return false;
  return isDirty(
    normalizeBrandSectionEditValues(current),
    normalizeBrandSectionEditValues(snapshot),
  );
}

export function brandSectionSaveBlockedMessage(
  offerNameDisplay: string | null | undefined,
): string | null {
  if (!(offerNameDisplay ?? "").trim()) {
    return "Enter a display name for this offer before saving.";
  }
  return null;
}
