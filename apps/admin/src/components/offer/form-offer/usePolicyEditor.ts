import { useState } from "react";
import client, { fetcher } from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import {
  OFFER_MOCK_TERMS,
  policyTermsMapFromCategoryList,
  resolveConfiguredOfferPolicyTerms,
  resolveOfferGoGoCashCategoryName,
  resolveOfferPolicyBaseTerms,
} from "@/lib/offerPolicyTerms";
import {
  CUSTOM_POLICY_CATEGORY_ID,
  inferOfferPolicyMode,
  type OfferPolicyMode,
} from "@/lib/offerPolicyMode";
import { useQuery } from "@tanstack/react-query";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "form"
  | "setForm"
  | "offer"
  | "setFormBaseline"
  | "policyCategories"
>;

/** Terms & Conditions edit state, derived template terms and the policy save. */
export function usePolicyEditor({
  fetchOffers,
  form,
  setForm,
  offer,
  setFormBaseline,
  policyCategories,
}: Deps) {
  // Policy section: read-only by default with its own Edit → Cancel/Save
  // (mirrors the User page's "Edit user"). Saves ONLY policy_category_id +
  // custom_terms via a partial PATCH, independent of the form-wide save.
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policySnapshot, setPolicySnapshot] = useState<{
    policy_category_id: string;
    custom_terms: string;
    note_to_user: string;
  } | null>(null);
  const [policySaveError, setPolicySaveError] = useState<string | null>(null);
  const [templatePolicyCategoryId, setTemplatePolicyCategoryId] = useState("");
  const [templateTermsDraft, setTemplateTermsDraft] = useState("");
  const [templateTermsTouched, setTemplateTermsTouched] = useState(false);
  const [customWritingDraft, setCustomWritingDraft] = useState("");
  // "Add note to users" toggle inside the policy section (note_to_user field).
  const [showNoteToUser, setShowNoteToUser] = useState(() =>
    Boolean(form.note_to_user?.trim()),
  );

  // #724/#734: automatic policy follows the GoGoCash brand category (manual
  // override) first, then the partner feed — so a brand whose GoGoCash category
  // differs from its partner category (TikTok: Marketplace → Shopping Platform)
  // gets the Shopping Platform policy, not the partner Marketplace string.
  const gogocashPolicyCategoryName = resolveOfferGoGoCashCategoryName(
    form.offer_display_tags.brand_category_label,
    offer?.categories,
  );

  const beginEditPolicy = () => {
    const mode = inferOfferPolicyMode(form.policy_category_id);
    const savedTerms = form.custom_terms ?? "";
    const nextTemplateCategoryId =
      mode === "template" ? (form.policy_category_id ?? "") : "";
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      nextTemplateCategoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setPolicySnapshot({
      policy_category_id: form.policy_category_id ?? "",
      custom_terms: savedTerms,
      note_to_user: form.note_to_user ?? "",
    });
    setTemplatePolicyCategoryId(nextTemplateCategoryId);
    setTemplateTermsTouched(false);
    setTemplateTermsDraft(
      mode === "template" ? savedTerms || configuredTerms : configuredTerms,
    );
    setCustomWritingDraft(mode === "custom" ? savedTerms : "");
    setPolicySaveError(null);
    setShowNoteToUser(Boolean(form.note_to_user?.trim()));
    if (mode === "template" && !savedTerms.trim() && configuredTerms) {
      setForm((prev) => ({
        ...prev,
        custom_terms: configuredTerms,
      }));
    }
    setEditingPolicy(true);
  };

  const changePolicyMode = (nextMode: OfferPolicyMode) => {
    const currentMode = inferOfferPolicyMode(form.policy_category_id);
    if (nextMode === currentMode) return;

    if (nextMode === "custom") {
      setTemplatePolicyCategoryId(form.policy_category_id ?? "");
      setTemplateTermsDraft(form.custom_terms ?? "");
      setForm((prev) => ({
        ...prev,
        policy_category_id: CUSTOM_POLICY_CATEGORY_ID,
        custom_terms: customWritingDraft,
      }));
      return;
    }

    setCustomWritingDraft(form.custom_terms ?? "");
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      templatePolicyCategoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setForm((prev) => ({
      ...prev,
      policy_category_id: templatePolicyCategoryId,
      custom_terms: templateTermsDraft || configuredTerms,
    }));
  };

  const changeTemplatePolicyCategory = (categoryId: string) => {
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      categoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setTemplatePolicyCategoryId(categoryId);
    setTemplateTermsTouched(false);
    setTemplateTermsDraft(configuredTerms);
    setForm((prev) => ({
      ...prev,
      policy_category_id: categoryId,
      custom_terms: configuredTerms,
    }));
  };

  const changeActivePolicyTerms = (terms: string) => {
    if (inferOfferPolicyMode(form.policy_category_id) === "custom") {
      setCustomWritingDraft(terms);
    } else {
      setTemplateTermsTouched(true);
      setTemplateTermsDraft(terms);
    }
    setForm((prev) => ({ ...prev, custom_terms: terms }));
  };

  const cancelEditPolicy = () => {
    if (policySnapshot) {
      setForm((prev) => ({
        ...prev,
        policy_category_id: policySnapshot.policy_category_id,
        custom_terms: policySnapshot.custom_terms,
        note_to_user: policySnapshot.note_to_user,
      }));
      setShowNoteToUser(Boolean(policySnapshot.note_to_user.trim()));
    }
    setPolicySaveError(null);
    setEditingPolicy(false);
  };

  const savePolicyEdit = async () => {
    if (!form.id) return;
    const policyTermsToSave =
      inferOfferPolicyMode(form.policy_category_id) === "template"
        ? effectiveTemplateTerms
        : (form.custom_terms ?? "");
    setSavingPolicy(true);
    setPolicySaveError(null);
    try {
      const fd = new FormData();
      fd.append("policy_category_id", form.policy_category_id ?? "");
      fd.append("custom_terms", policyTermsToSave);
      fd.append("note_to_user", form.note_to_user ?? "");
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline the saved fields so the form-wide "Save changes" doesn't
      // re-flag this now-persisted policy as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          policy_category_id: form.policy_category_id ?? "",
          custom_terms: policyTermsToSave,
          note_to_user: form.note_to_user ?? "",
        },
      }));
      setForm((prev) => ({ ...prev, custom_terms: policyTermsToSave }));
      setEditingPolicy(false);
      fetchOffers();
      toast.success("Policy updated successfully");
    } catch (err) {
      devError("Failed to update policy:", err);
      setPolicySaveError(
        getApiErrorMessage(
          err,
          "Could not update policy. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSavingPolicy(false);
    }
  };

  const { data: policiesList = {} } = useQuery<
    unknown,
    Error,
    Record<string, string>
  >({
    queryKey: ["policyList"],
    queryFn: () => fetcher("/policy/category-list"),
    select: policyTermsMapFromCategoryList,
    staleTime: 30_000,
  });

  const policyMode = inferOfferPolicyMode(form.policy_category_id);
  const configuredTemplateTerms = resolveConfiguredOfferPolicyTerms(
    policyMode === "template"
      ? (form.policy_category_id ?? "")
      : templatePolicyCategoryId,
    gogocashPolicyCategoryName,
    policyCategories,
    policiesList,
  );
  const effectiveTemplateTerms =
    policyMode === "template" &&
    !templateTermsTouched &&
    !form.custom_terms?.trim()
      ? configuredTemplateTerms
      : (form.custom_terms ?? "");
  // The brand's effective Terms & Conditions in read-only mode. Template mode
  // can fall back to sample text; Custom Writing never does.
  const policyBaseTerms = resolveOfferPolicyBaseTerms(
    form.policy_category_id ?? "",
    gogocashPolicyCategoryName,
    policyCategories,
    policiesList,
  );
  const policyPreviewText =
    policyMode === "custom"
      ? form.custom_terms?.trim() || "No custom terms have been written yet."
      : form.custom_terms?.trim() || policyBaseTerms || OFFER_MOCK_TERMS;

  return {
    editingPolicy,
    setEditingPolicy,
    savingPolicy,
    setSavingPolicy,
    policySnapshot,
    setPolicySnapshot,
    policySaveError,
    setPolicySaveError,
    templatePolicyCategoryId,
    setTemplatePolicyCategoryId,
    templateTermsDraft,
    setTemplateTermsDraft,
    templateTermsTouched,
    setTemplateTermsTouched,
    customWritingDraft,
    setCustomWritingDraft,
    showNoteToUser,
    setShowNoteToUser,
    gogocashPolicyCategoryName,
    beginEditPolicy,
    changePolicyMode,
    changeTemplatePolicyCategory,
    changeActivePolicyTerms,
    cancelEditPolicy,
    savePolicyEdit,
    policiesList,
    policyMode,
    configuredTemplateTerms,
    effectiveTemplateTerms,
    policyBaseTerms,
    policyPreviewText,
  };
}
