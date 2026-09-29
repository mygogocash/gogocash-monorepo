import { useState } from "react";
import toast from "react-hot-toast";
import { reorder } from "@/lib/reorder";
import {
  EMPTY_PRODUCT_TYPE_DRAFT,
  productTypeDraftToEntry,
  productTypeEntryToDraft,
} from "@/lib/productTypeDraft";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<OfferFormCore, "form" | "setForm" | "feePercent">;

/** Draft and commit logic for per-product-type cashback lines. */
export function useProductTypeDraft({ form, setForm, feePercent }: Deps) {
  // Product-type "add" frame: a local draft, committed into form.product_types
  // on Add (the committed lines show in a summary table — a later step). Cancel
  // clears the draft.
  const [productTypeDraft, setProductTypeDraft] = useState(
    EMPTY_PRODUCT_TYPE_DRAFT,
  );
  // Draft frame mode: add a product type, or a tagline (group heading) row.
  const [insertMode, setInsertMode] = useState<"product" | "tagline">(
    "product",
  );
  // The added-product-type table (drag reorder + Action menu) lives in
  // <ProductTypeTable>, which owns its own drag/menu state.
  // Which committed row is loaded into the draft frame for editing (null = adding new).
  const [editingProductIndex, setEditingProductIndex] = useState<number | null>(
    null,
  );

  const cancelProductTypeDraft = () => {
    setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
    setEditingProductIndex(null);
  };

  // Commit the draft into form.product_types: replace the row being edited (in
  // place, preserving its position) or append a new one. Persists on Save changes.
  const addProductTypeDraft = () => {
    if (!productTypeDraft.name.trim()) return;
    if (insertMode === "tagline") {
      const editing = editingProductIndex;
      const taglineEntry = {
        name: productTypeDraft.name.trim(),
        commission_info: "",
        is_tagline: true,
      };
      setForm((prev) => {
        const list = prev.product_types ?? [];
        const next =
          editing !== null && editing < list.length
            ? list.map((row, i) => (i === editing ? taglineEntry : row))
            : [...list, taglineEntry];
        return { ...prev, product_types: next };
      });
      setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
      setEditingProductIndex(null);
      toast.success(editing !== null ? "Tagline updated" : "Tagline added");
      return;
    }
    const entry = productTypeDraftToEntry(productTypeDraft, feePercent);
    const editing = editingProductIndex;
    setForm((prev) => {
      const list = prev.product_types ?? [];
      const next =
        editing !== null && editing < list.length
          ? list.map((row, i) => (i === editing ? entry : row))
          : [...list, entry];
      return { ...prev, product_types: next };
    });
    setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
    setEditingProductIndex(null);
    toast.success(
      editing !== null ? "Product type updated" : "Product type added",
    );
  };

  // Load a committed row into the draft frame for editing — non-destructive: the
  // row stays in the list and is replaced in place on Update (Cancel discards).
  const editProductTypeRow = (index: number) => {
    const entry = (form.product_types ?? [])[index];
    if (!entry) return;
    if (entry.is_tagline) {
      setInsertMode("tagline");
      setProductTypeDraft({ ...EMPTY_PRODUCT_TYPE_DRAFT, name: entry.name });
    } else {
      setInsertMode("product");
      setProductTypeDraft(productTypeEntryToDraft(entry, feePercent));
    }
    setEditingProductIndex(index);
  };

  const deleteProductTypeRow = (index: number) => {
    setForm((prev) => ({
      ...prev,
      product_types: (prev.product_types ?? []).filter((_, i) => i !== index),
    }));
  };

  // Drag-and-drop: move the row at `from` to `to` (order persists on Save).
  const reorderProductTypeRow = (from: number, to: number) =>
    setForm((prev) => ({
      ...prev,
      product_types: reorder(prev.product_types ?? [], from, to),
    }));

  return {
    productTypeDraft,
    setProductTypeDraft,
    insertMode,
    setInsertMode,
    editingProductIndex,
    setEditingProductIndex,
    cancelProductTypeDraft,
    addProductTypeDraft,
    editProductTypeRow,
    deleteProductTypeRow,
    reorderProductTypeRow,
  };
}
