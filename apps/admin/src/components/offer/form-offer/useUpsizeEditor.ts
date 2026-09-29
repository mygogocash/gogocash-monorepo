import { useMemo, useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import { OfferRequestForm, type OfferProductTypeEntry } from "@/types/api";
import { reorder } from "@/lib/reorder";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { netCommissionFromRaw } from "@/lib/productTypeCommission";
import { appendUpsizePatchFields } from "@/lib/offerUpsizeSave";
import { isDirty } from "@/lib/isDirty";
import { offerFormHasUpsize, EMPTY_UPSIZE_DRAFT } from "./formOfferUi";
import type { OfferFormCore } from "./useOfferFormCore";
import type { OfferCommission } from "./useOfferCommission";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "setOpenModal"
  | "form"
  | "setForm"
  | "feePercent"
  | "setFormBaseline"
> &
  Pick<OfferCommission, "upsizeLaunched" | "setUpsizeLaunched">;

/** Upsize event edit state, per-line draft and save. */
export function useUpsizeEditor({
  fetchOffers,
  setOpenModal,
  form,
  setForm,
  feePercent,
  setFormBaseline,
  upsizeLaunched,
  setUpsizeLaunched,
}: Deps) {
  // Upsize event edit toggle — mirrors Cashback (section Save persists via PATCH).
  const [editingUpsize, setEditingUpsize] = useState(false);
  const [savingUpsize, setSavingUpsize] = useState(false);
  const [upsizeSaveError, setUpsizeSaveError] = useState<string | null>(null);
  const [upsizeEditKey, setUpsizeEditKey] = useState(0);
  const [upsizeSnapshot, setUpsizeSnapshot] = useState<
    | (Pick<
        OfferRequestForm,
        | "upsize_all_product_types"
        | "upsize_product_types"
        | "upsize_start_date"
        | "upsize_end_date"
        | "upsize_start_time"
        | "upsize_end_time"
        | "upsize_special_commission"
        | "upsize_max_cap"
      > & { launched: boolean })
    | null
  >(null);

  const beginEditUpsize = () => {
    setUpsizeSnapshot({
      upsize_all_product_types: form.upsize_all_product_types,
      upsize_product_types: form.upsize_product_types,
      upsize_start_date: form.upsize_start_date,
      upsize_end_date: form.upsize_end_date,
      upsize_start_time: form.upsize_start_time,
      upsize_end_time: form.upsize_end_time,
      upsize_special_commission: form.upsize_special_commission,
      upsize_max_cap: form.upsize_max_cap,
      launched: upsizeLaunched,
    });
    setUpsizeSaveError(null);
    setEditingUpsize(true);
  };

  const cancelEditUpsize = () => {
    if (upsizeSnapshot) {
      const { launched, ...fields } = upsizeSnapshot;
      setForm((prev) => ({ ...prev, ...fields }));
      setUpsizeLaunched(launched);
    }
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
    setUpsizeSaveError(null);
    setUpsizeEditKey((k) => k + 1);
    setEditingUpsize(false);
  };

  const saveUpsizeEdit = async () => {
    if (!form.id) return;
    setSavingUpsize(true);
    setUpsizeSaveError(null);
    try {
      const fd = new FormData();
      appendUpsizePatchFields(fd, {
        upsize_start_date: form.upsize_start_date,
        upsize_end_date: form.upsize_end_date,
        upsize_start_time: form.upsize_start_time,
        upsize_end_time: form.upsize_end_time,
        upsize_all_product_types: form.upsize_all_product_types,
        upsize_special_commission: form.upsize_special_commission,
        upsize_max_cap: form.upsize_max_cap,
        upsize_product_types: form.upsize_product_types,
      });
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          upsize_start_date: form.upsize_start_date,
          upsize_end_date: form.upsize_end_date,
          upsize_start_time: form.upsize_start_time,
          upsize_end_time: form.upsize_end_time,
          upsize_all_product_types: form.upsize_all_product_types,
          upsize_special_commission: form.upsize_special_commission,
          upsize_max_cap: form.upsize_max_cap,
          upsize_product_types: form.upsize_product_types,
        },
      }));
      setOpenModal((prev) =>
        prev && typeof prev === "object"
          ? {
              ...prev,
              upsize_start_date: form.upsize_start_date,
              upsize_end_date: form.upsize_end_date,
              upsize_start_time: form.upsize_start_time,
              upsize_end_time: form.upsize_end_time,
              upsize_all_product_types: form.upsize_all_product_types,
              upsize_special_commission: form.upsize_special_commission,
              upsize_max_cap: form.upsize_max_cap,
              upsize_product_types: form.upsize_product_types,
            }
          : prev,
      );
      setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
      setEditingUpsizeIndex(null);
      setEditingUpsize(false);
      fetchOffers();
      toast.success("Upsize event updated successfully");
    } catch (err) {
      devError("Failed to update upsize event:", err);
      setUpsizeSaveError(
        getApiErrorMessage(
          err,
          "Could not update upsize event. Please try again.",
        ),
      );
    } finally {
      setSavingUpsize(false);
    }
  };

  const upsizeDirty =
    !!upsizeSnapshot &&
    (upsizeLaunched !== upsizeSnapshot.launched ||
      isDirty(
        {
          upsize_all_product_types: form.upsize_all_product_types,
          upsize_product_types: form.upsize_product_types,
          upsize_start_date: form.upsize_start_date,
          upsize_end_date: form.upsize_end_date,
          upsize_start_time: form.upsize_start_time,
          upsize_end_time: form.upsize_end_time,
          upsize_special_commission: form.upsize_special_commission,
          upsize_max_cap: form.upsize_max_cap,
        },
        {
          upsize_all_product_types: upsizeSnapshot.upsize_all_product_types,
          upsize_product_types: upsizeSnapshot.upsize_product_types,
          upsize_start_date: upsizeSnapshot.upsize_start_date,
          upsize_end_date: upsizeSnapshot.upsize_end_date,
          upsize_start_time: upsizeSnapshot.upsize_start_time,
          upsize_end_time: upsizeSnapshot.upsize_end_time,
          upsize_special_commission: upsizeSnapshot.upsize_special_commission,
          upsize_max_cap: upsizeSnapshot.upsize_max_cap,
        },
      ));

  /** #468 — after save, hide setup controls until Edit. */
  const upsizeSavedReadOnly = !editingUpsize && offerFormHasUpsize(form);

  // Upsize per-product-line draft: the editor edits a transient draft; "Add"
  // commits it into upsize_product_types (the table) and clears it; "Cancel"
  // discards. "Edit" on a table row re-loads it here (editingUpsizeIndex).
  const [upsizeDraft, setUpsizeDraft] =
    useState<OfferProductTypeEntry>(EMPTY_UPSIZE_DRAFT);
  const [editingUpsizeIndex, setEditingUpsizeIndex] = useState<number | null>(
    null,
  );

  const updateUpsizeDraft = (patch: Partial<OfferProductTypeEntry>) =>
    setUpsizeDraft((d) => ({ ...d, ...patch }));

  const cancelUpsizeDraft = () => {
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
  };

  const addUpsizeDraft = () => {
    if (!upsizeDraft.name.trim()) return;
    // Commit-time recompute: the draft's commission_info was written at typing
    // time with whatever fee was current then (possibly the 30% fallback) —
    // rebuild it from the raw with the fee that is current NOW.
    const committedDraft =
      (upsizeDraft.pay_in ?? "cashback") === "cashback" &&
      (upsizeDraft.commission_raw ?? "").trim()
        ? {
            ...upsizeDraft,
            commission_info: netCommissionFromRaw(
              upsizeDraft.commission_raw ?? "",
              feePercent,
            ),
          }
        : upsizeDraft;
    const editing = editingUpsizeIndex;
    setForm((prev) => {
      const list = prev.upsize_product_types ?? [];
      const next =
        editing !== null && editing < list.length
          ? list.map((row, i) => (i === editing ? committedDraft : row))
          : [...list, committedDraft];
      return { ...prev, upsize_product_types: next };
    });
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
  };

  const editUpsizeRow = (index: number) => {
    const entry = (form.upsize_product_types ?? [])[index];
    if (!entry) return;
    setUpsizeDraft({ ...entry });
    setEditingUpsizeIndex(index);
  };

  const deleteUpsizeRow = (index: number) =>
    setForm((prev) => ({
      ...prev,
      upsize_product_types: (prev.upsize_product_types ?? []).filter(
        (_, i) => i !== index,
      ),
    }));

  const reorderUpsizeRow = (from: number, to: number) =>
    setForm((prev) => ({
      ...prev,
      upsize_product_types: reorder(prev.upsize_product_types ?? [], from, to),
    }));

  // Default description per product type (for the upsize line's "Default" view).
  const productTypeDescByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of form.product_types ?? []) {
      if (!p.is_tagline && p.name.trim())
        map.set(p.name.trim(), (p.description ?? "").trim());
    }
    return map;
  }, [form.product_types]);

  return {
    editingUpsize,
    setEditingUpsize,
    savingUpsize,
    setSavingUpsize,
    upsizeSaveError,
    setUpsizeSaveError,
    upsizeEditKey,
    setUpsizeEditKey,
    upsizeSnapshot,
    setUpsizeSnapshot,
    beginEditUpsize,
    cancelEditUpsize,
    saveUpsizeEdit,
    upsizeDirty,
    upsizeSavedReadOnly,
    upsizeDraft,
    setUpsizeDraft,
    editingUpsizeIndex,
    setEditingUpsizeIndex,
    updateUpsizeDraft,
    cancelUpsizeDraft,
    addUpsizeDraft,
    editUpsizeRow,
    deleteUpsizeRow,
    reorderUpsizeRow,
    productTypeDescByName,
  };
}
