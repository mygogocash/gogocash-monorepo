"use client";

/**
 * Full-page product editor (#4259 boards 1B / 1C / 1E).
 */

import { useMemo, useState } from "react";

import type { CatalogShop } from "@/types/catalog";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import UnsavedBar from "../ui/UnsavedBar";
import {
  DUPLICATE_SKU_MESSAGE,
  draftsEqual,
  draftToSavePayload,
  emptySizeDraft,
  findDuplicateSku,
  type ProductDraft,
  type ProductSavePayload,
} from "./productModel";
import PageContainer from "../ui/PageContainer";

export type StoreProductEditorProps = {
  draft: ProductDraft;
  baseline: ProductDraft;
  shops: readonly CatalogShop[];
  canEdit: boolean;
  saving: boolean;
  saveError: string | null;
  onChange: (next: ProductDraft) => void;
  onSave: (payload: ProductSavePayload) => void;
  onDiscard: () => void;
  onBack: () => void;
  /** Edit of a non-archived product: show Archive. */
  canArchive: boolean;
  onAskArchive: () => void;
  archiveOpen: boolean;
  archiveBusy: boolean;
  archiveError: string | null;
  onCancelArchive: () => void;
  onConfirmArchive: () => void;
};

export default function StoreProductEditor({
  draft,
  baseline,
  shops,
  canEdit,
  saving,
  saveError,
  onChange,
  onSave,
  onDiscard,
  onBack,
  canArchive,
  onAskArchive,
  archiveOpen,
  archiveBusy,
  archiveError,
  onCancelArchive,
  onConfirmArchive,
}: StoreProductEditorProps) {
  const [localError, setLocalError] = useState<string | null>(null);
  const dirty = !draftsEqual(draft, baseline);
  const changeCount = dirty ? 1 : 0;
  const isEdit = Boolean(draft.id);
  const title = draft.title.trim() || (isEdit ? "Product" : "New product");

  const shopOptions = useMemo(
    () =>
      shops.map((shop) => ({
        value: shop._id,
        label: shop.brand_name + (shop.shop_slug ? ` · ${shop.shop_slug}` : ""),
      })),
    [shops],
  );

  function patch(partial: Partial<ProductDraft>) {
    setLocalError(null);
    onChange({ ...draft, ...partial });
  }

  function trySave() {
    const dup = findDuplicateSku(draft.sizes);
    if (dup) {
      setLocalError(DUPLICATE_SKU_MESSAGE);
      return;
    }
    const built = draftToSavePayload(draft);
    if (!built.ok) {
      setLocalError(built.error);
      return;
    }
    setLocalError(null);
    onSave(built.payload);
  }

  const alert = localError || saveError;

  return (
    <PageContainer width="reading" className="relative pb-28">
      <PageHeader
        title={title}
        icon="box"
        tile="accent"
        subtitle="Shop, name, price, sizes and whether members can buy it."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="header"
              onClick={onBack}
            >
              Back to products
            </Button>
            {canEdit && canArchive ? (
              <Button
                type="button"
                variant="textDanger"
                size="header"
                onClick={onAskArchive}
              >
                Archive
              </Button>
            ) : null}
          </div>
        }
      />

      {alert ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {alert}
        </p>
      ) : null}

      <section className="flex flex-col gap-4">
        <FormField
          as="select"
          label="Shop"
          value={draft.brandId}
          options={[{ value: "", label: "Pick a shop" }, ...shopOptions]}
          disabled={!canEdit}
          onChange={(event) => {
            const brandId = event.target.value;
            const shop = shops.find((row) => row._id === brandId);
            patch({
              brandId,
              shopSlug: shop?.shop_slug ?? "",
            });
          }}
        />
        <FormField
          label="Name"
          value={draft.title}
          placeholder="Wireless earbuds"
          disabled={!canEdit}
          onChange={(event) => patch({ title: event.target.value })}
        />

        <StateBlock variant="waiting">
          <FormField
            label="Pictures"
            value=""
            placeholder="Waiting on the server"
            disabled
            readOnly
            onChange={() => undefined}
          />
        </StateBlock>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Price"
            value={draft.priceThb}
            placeholder="100.00"
            disabled={!canEdit}
            onChange={(event) => patch({ priceThb: event.target.value })}
            help="THB, two decimals"
          />
          <StateBlock variant="waiting">
            <FormField
              label="Price before"
              value={draft.priceBeforeThb}
              placeholder="Waiting on the server"
              disabled
              readOnly
              onChange={() => undefined}
            />
          </StateBlock>
        </div>

        <FormField
          as="textarea"
          label="Description"
          optional
          value={draft.description}
          rows={4}
          disabled={!canEdit}
          onChange={(event) => patch({ description: event.target.value })}
        />
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-ggc-section-title text-ggc-ink m-0 font-semibold">
            Sizes
          </h2>
          {canEdit ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                patch({ sizes: [...draft.sizes, emptySizeDraft()] })
              }
            >
              Add a size
            </Button>
          ) : null}
        </div>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {draft.sizes.map((size, index) => (
            <li
              key={size.key}
              className="border-ggc-line rounded-ggc-lg flex flex-col gap-3 border p-3 sm:flex-row sm:flex-wrap sm:items-end"
            >
              <FormField
                className="min-w-[140px] flex-1"
                label="Size name"
                value={size.title}
                placeholder="Black"
                disabled={!canEdit}
                onChange={(event) => {
                  const sizes = draft.sizes.map((row, i) =>
                    i === index ? { ...row, title: event.target.value } : row,
                  );
                  patch({ sizes });
                }}
              />
              <FormField
                className="min-w-[140px] flex-1"
                label="SKU"
                mono
                value={size.sku}
                placeholder="GH-EAR-001"
                disabled={!canEdit}
                onChange={(event) => {
                  const sizes = draft.sizes.map((row, i) =>
                    i === index ? { ...row, sku: event.target.value } : row,
                  );
                  patch({ sizes });
                }}
              />
              <FormField
                className="w-[110px]"
                label="Stock"
                value={size.stock}
                disabled={!canEdit}
                onChange={(event) => {
                  const sizes = draft.sizes.map((row, i) =>
                    i === index ? { ...row, stock: event.target.value } : row,
                  );
                  patch({ sizes });
                }}
              />
              <FormField
                className="w-[120px]"
                label="Price"
                value={size.priceThb}
                disabled={!canEdit}
                onChange={(event) => {
                  const sizes = draft.sizes.map((row, i) =>
                    i === index
                      ? { ...row, priceThb: event.target.value }
                      : row,
                  );
                  patch({ sizes });
                }}
              />
              {canEdit && draft.sizes.length > 1 ? (
                <Button
                  type="button"
                  variant="textDanger"
                  size="sm"
                  aria-label={`Remove size ${size.title || size.sku || index + 1}`}
                  onClick={() =>
                    patch({
                      sizes: draft.sizes.filter((_, i) => i !== index),
                    })
                  }
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Start"
          optional
          type="date"
          value={draft.startDate}
          disabled={!canEdit}
          onChange={(event) => patch({ startDate: event.target.value })}
        />
        <FormField
          label="End"
          optional
          type="date"
          value={draft.endDate}
          disabled={!canEdit}
          onChange={(event) => patch({ endDate: event.target.value })}
        />
      </section>

      <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={draft.live}
          disabled={!canEdit}
          onChange={(event) => patch({ live: event.target.checked })}
        />
        Live
      </label>

      {canEdit ? (
        <UnsavedBar
          changes={changeCount}
          saveWhat="product"
          saving={saving}
          onSave={trySave}
          onDiscard={onDiscard}
        />
      ) : null}

      <ConfirmDialog
        open={archiveOpen}
        title={`Archive ${baseline.title || "this product"}?`}
        consequence="Members stop seeing this product in the store. You can still find it in the list as Archived."
        confirmLabel={`Archive ${baseline.title || "product"}`}
        tone="danger"
        busy={archiveBusy}
        error={archiveError}
        onCancel={onCancelArchive}
        onConfirm={onConfirmArchive}
      />
    </PageContainer>
  );
}
