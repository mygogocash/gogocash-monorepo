import { useMemo, useState } from "react";
import client from "@/lib/axios/client";
import { normalizeBrandCategoryTags } from "@/lib/brandCategoryTags";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import type { OfferDisplayTags } from "@/types/api";
import type { ResCategoryList } from "@/types/category";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  brandSectionSaveBlockedMessage,
  isBrandSectionDirty,
} from "@/lib/brandSectionEdit";
import { buildOfferTagPreviewChips } from "./formOfferUi";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "form"
  | "setForm"
  | "inBrand"
  | "offer"
  | "syncLookupFromBrandCountry"
  | "setSyncLookupFromBrandCountry"
  | "setFormBaseline"
  | "policyCategories"
>;

/** Brand Info edit state, dirty tracking, tag options and save. */
export function useBrandEditor({
  fetchOffers,
  form,
  setForm,
  inBrand,
  offer,
  syncLookupFromBrandCountry,
  setSyncLookupFromBrandCountry,
  setFormBaseline,
  policyCategories,
}: Deps) {
  // Brand Info: read-only by default with its own Edit → Cancel/Save (mirrors the
  // Policy/Info-from-partner sections). Save persists the brand fields + display
  // tags via a partial PATCH; the form-wide "Save changes" in the header still
  // saves everything else.
  const [editingBrand, setEditingBrand] = useState(false);
  const [savingBrand, setSavingBrand] = useState(false);
  // Remount brand edit controls so uncontrolled fields re-read form after Cancel.
  const [brandEditKey, setBrandEditKey] = useState(0);
  const [brandSnapshot, setBrandSnapshot] = useState<{
    offer_name_display: string;
    lookup_value: string;
    disabled: boolean;
    extra_store: boolean;
    is_platform: boolean;
    cashback_allowed: boolean | null;
    offer_display_tags: OfferDisplayTags;
    syncLookup: boolean;
  } | null>(null);
  const [brandSaveError, setBrandSaveError] = useState<string | null>(null);

  const beginEditBrand = () => {
    setBrandSnapshot({
      offer_name_display: form.offer_name_display,
      lookup_value: form.lookup_value ?? "",
      disabled: form.disabled,
      extra_store: form.extra_store,
      is_platform: form.is_platform ?? false,
      cashback_allowed: form.cashback_allowed ?? null,
      offer_display_tags: { ...form.offer_display_tags },
      syncLookup: syncLookupFromBrandCountry,
    });
    setBrandSaveError(null);
    setEditingBrand(true);
    setBrandEditKey((k) => k + 1);
  };

  const cancelEditBrand = () => {
    if (brandSnapshot) {
      setForm((prev) => ({
        ...prev,
        offer_name_display: brandSnapshot.offer_name_display,
        lookup_value: brandSnapshot.lookup_value,
        disabled: brandSnapshot.disabled,
        extra_store: brandSnapshot.extra_store,
        is_platform: brandSnapshot.is_platform,
        cashback_allowed: brandSnapshot.cashback_allowed,
        offer_display_tags: brandSnapshot.offer_display_tags,
      }));
      setSyncLookupFromBrandCountry(brandSnapshot.syncLookup);
    }
    setBrandSaveError(null);
    setBrandEditKey((k) => k + 1);
    setEditingBrand(false);
  };

  const saveBrandEdit = async () => {
    if (!form.id) return;
    const validationMessage = inBrand
      ? null
      : brandSectionSaveBlockedMessage(form.offer_name_display);
    if (validationMessage) {
      setBrandSaveError(validationMessage);
      return;
    }
    setSavingBrand(true);
    setBrandSaveError(null);
    try {
      const fd = new FormData();
      fd.append("lookup_value", form.lookup_value ?? "");
      fd.append("disabled", String(form.disabled));
      // #3112: only a real Yes/No is sent; "not answered" is never saved.
      if (typeof form.cashback_allowed === "boolean") {
        fd.append("cashback_allowed", String(form.cashback_allowed));
      }
      // On a brand's programme page the name, tags, Top Brands and Platform
      // brand are the brand's, set on the brand page: never sent from here.
      if (!inBrand) {
        fd.append("offer_name_display", form.offer_name_display);
        fd.append("extra_store", String(form.extra_store));
        fd.append("is_platform", String(form.is_platform ?? false));
        // #728/#724: keep brand_category_enabled in lockstep with the picked label.
        fd.append(
          "offer_display_tags",
          JSON.stringify(normalizeBrandCategoryTags(form.offer_display_tags)),
        );
      }
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline so the form-wide "Save changes" doesn't re-flag these.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          offer_name_display: form.offer_name_display,
          lookup_value: form.lookup_value ?? "",
          disabled: form.disabled,
          extra_store: form.extra_store,
          is_platform: form.is_platform ?? false,
          cashback_allowed: form.cashback_allowed ?? null,
          offer_display_tags: { ...form.offer_display_tags },
        },
      }));
      setEditingBrand(false);
      setBrandEditKey((k) => k + 1);
      fetchOffers();
      toast.success("Brand info updated successfully");
    } catch (err) {
      devError("Failed to update brand info:", err);
      // Show the API's reason (validation, role, switched-off feature) rather
      // than a generic retry prompt the admin cannot act on.
      setBrandSaveError(
        getApiErrorMessage(
          err,
          "Could not update brand info. Please try again.",
        ),
      );
    } finally {
      setSavingBrand(false);
    }
  };

  // A synced draft's suggested partner name has not been saved yet, even if
  // the admin accepts it without retyping. Opening Edit must allow that save.
  const unsavedDraftName =
    editingBrand &&
    !inBrand &&
    !offer?.offer_name_display?.trim() &&
    !offer?.offer_name?.trim() &&
    Boolean(form.offer_name_display?.trim());
  const brandDirty =
    unsavedDraftName ||
    isBrandSectionDirty(
      {
        offer_name_display: form.offer_name_display,
        lookup_value: form.lookup_value ?? "",
        disabled: form.disabled,
        extra_store: form.extra_store,
        is_platform: form.is_platform ?? false,
        cashback_allowed: form.cashback_allowed ?? null,
        offer_display_tags: form.offer_display_tags,
        syncLookup: syncLookupFromBrandCountry,
      },
      brandSnapshot,
    );

  const categoriesSortedForTags = [...policyCategories].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  /** One option per unique category name (duplicate names would break native select value matching). */
  const categoriesForTagSelect = (() => {
    const seen = new Set<string>();
    const out: ResCategoryList[] = [];
    for (const c of categoriesSortedForTags) {
      const n = c.name.trim();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(c);
    }
    return out;
  })();

  const offerTagPreviewChips = useMemo(
    () => buildOfferTagPreviewChips(form.offer_display_tags, offer),
    [form.offer_display_tags, offer],
  );

  const legacyBrandCategoryLabel = (() => {
    const cur = form.offer_display_tags.brand_category_label.trim();
    if (!cur) return null;
    if (categoriesForTagSelect.some((c) => c.name === cur)) return null;
    return cur;
  })();

  return {
    editingBrand,
    setEditingBrand,
    savingBrand,
    setSavingBrand,
    brandEditKey,
    setBrandEditKey,
    brandSnapshot,
    setBrandSnapshot,
    brandSaveError,
    setBrandSaveError,
    beginEditBrand,
    cancelEditBrand,
    saveBrandEdit,
    unsavedDraftName,
    brandDirty,
    categoriesSortedForTags,
    categoriesForTagSelect,
    offerTagPreviewChips,
    legacyBrandCategoryLabel,
  };
}
