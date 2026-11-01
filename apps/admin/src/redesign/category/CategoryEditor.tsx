"use client";

import { type FormEvent } from "react";

import type { CategoryIconKey } from "@gogocash/contracts";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import StateBlock from "../ui/StateBlock";
import {
  CATEGORY_BANNER_HINT,
  CATEGORY_BANNER_MAX_BYTES,
  CATEGORY_BANNER_TYPES,
  CATEGORY_BOARD_ICON_KEYS,
  categoryBrandCountLabel,
  categoryIconLabel,
} from "./categoryModel";

export type CategoryDraft = {
  id?: string;
  name: string;
  iconKey: CategoryIconKey;
  bannerFile: File | null;
  bannerSrc: string | null;
};

export type CategoryEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  draft: CategoryDraft;
  onChange: (next: CategoryDraft) => void;
  onClose: () => void;
  onSave: () => void;
  busy?: boolean;
  readOnly?: boolean;
  error?: string | null;
  /** Board 1C: name already used — red line, Add/Save stays off. */
  nameClash?: boolean;
  /**
   * Live brand count from the category summary (#4361). `null` keeps the
   * Brands block greyed with "Waiting on the server".
   */
  brandCount?: number | null;
};

/**
 * Add / Edit category side panel (boards 1B–1D). Roomy 440px.
 * Icon glyph write still waits on a category write path for `icon_key`.
 * Brand count reads from the live summary when provided.
 */
export default function CategoryEditor({
  open,
  mode,
  draft,
  onChange,
  onClose,
  onSave,
  busy = false,
  readOnly = false,
  error = null,
  nameClash = false,
  brandCount = null,
}: CategoryEditorProps) {
  const title =
    mode === "add" ? "Add a category" : draft.name.trim() || "One on edit mode";
  const canSave =
    Boolean(draft.name.trim()) && !nameClash && (mode === "edit" || true);

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      onClose={onClose}
      closeLabel="Close category"
      recordId={mode === "edit" ? (draft.id ?? "edit") : "new"}
      footer={
        readOnly ? undefined : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="category-editor-form"
              variant="primary"
              disabled={busy || !canSave}
            >
              {busy ? "Saving…" : mode === "add" ? "Add" : "Save"}
            </Button>
          </div>
        )
      }
    >
      <form
        id="category-editor-form"
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!readOnly && canSave) onSave();
        }}
      >
        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        <DetailPanelSection title="Category">
          <FormField
            label="Name"
            id="category-name"
            value={draft.name}
            disabled={readOnly || busy}
            state={nameClash ? "invalid" : "default"}
            help={
              nameClash
                ? "This name is already used."
                : "The same name in every country."
            }
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            The same in every country.
          </p>
        </DetailPanelSection>

        <DetailPanelSection title="Icon">
          <StateBlock variant="waiting">
            <div
              role="radiogroup"
              aria-label="Category icon"
              className="grid grid-cols-5 gap-2"
            >
              {CATEGORY_BOARD_ICON_KEYS.map((key) => {
                const selected = draft.iconKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled
                    className={`rounded-ggc-md text-ggc-caption border px-2 py-2 text-center ${
                      selected
                        ? "border-ggc-accent bg-ggc-accent-tint"
                        : "border-ggc-line bg-ggc-surface"
                    }`}
                    onClick={() => onChange({ ...draft, iconKey: key })}
                  >
                    {categoryIconLabel(key)}
                  </button>
                );
              })}
            </div>
          </StateBlock>
        </DetailPanelSection>

        <DetailPanelSection title="Banner">
          <ImageUpload
            label="Banner"
            types={CATEGORY_BANNER_TYPES}
            maxBytes={CATEGORY_BANNER_MAX_BYTES}
            hint={CATEGORY_BANNER_HINT}
            current={
              draft.bannerSrc
                ? { src: draft.bannerSrc, name: "Category banner" }
                : null
            }
            file={draft.bannerFile}
            onFile={(file) =>
              onChange({
                ...draft,
                bannerFile: file,
                bannerSrc: URL.createObjectURL(file),
              })
            }
            disabled={readOnly || busy}
          />
        </DetailPanelSection>

        <DetailPanelSection title="Brands in this category">
          {brandCount == null ? (
            <StateBlock variant="waiting">
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                How many brands are in it
              </p>
            </StateBlock>
          ) : (
            <p className="text-ggc-body text-ggc-ink m-0 tabular-nums">
              {categoryBrandCountLabel(brandCount)}
            </p>
          )}
        </DetailPanelSection>
      </form>
    </DetailPanel>
  );
}

export function emptyCategoryDraft(
  iconKey: CategoryIconKey = "shopping",
): CategoryDraft {
  return {
    name: "",
    iconKey,
    bannerFile: null,
    bannerSrc: null,
  };
}
