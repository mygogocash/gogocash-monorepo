"use client";

import { useState } from "react";

import Label from "@/components/form/Label";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import type { QuestBannerAssetProvenance } from "@/types/quest";

import {
  QUEST_BANNER_SURFACE_LABEL,
  type QuestBannerField,
} from "./questBannerFields";

type SlotProvenance = QuestBannerAssetProvenance[string];

/**
 * What the editor actually knows about a slot.
 *
 * The flag this replaces (`hasExistingBanner`) was a boolean, which forced two
 * different situations into one branch: a slot nobody has ever filled, and a
 * slot holding an image from before uploads were tracked. An operator seeing
 * "no image" for the second would upload a replacement believing the slot was
 * empty. Naming the third state is the whole point.
 */
type MediaSlotState = "set" | "legacy" | "unset";

function mediaSlotState(
  currentUrl: string | null,
  provenance: SlotProvenance,
): MediaSlotState {
  if (provenance) return "set";
  return currentUrl ? "legacy" : "unset";
}

const STATE_LABEL: Record<MediaSlotState, string> = {
  set: "Set",
  legacy: "Legacy",
  unset: "Unset",
};

const STATE_STYLE: Record<MediaSlotState, string> = {
  set: "bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400",
  legacy: "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400",
  unset: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400",
};

function formatUploadedAt(value: Date | string | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** The provenance line, or an honest sentence about why there isn't one. */
function provenanceCaption(
  state: MediaSlotState,
  provenance: SlotProvenance,
): string {
  if (state === "unset") return "No image set.";
  if (state === "legacy") {
    return "Uploaded before assets were tracked — no provenance recorded.";
  }
  const uploadedAt = formatUploadedAt(provenance?.uploaded_at);
  return [provenance?.original_name, uploadedAt && `uploaded ${uploadedAt}`]
    .filter(Boolean)
    .join(" · ");
}

export type MediaSlotInputProps = {
  field: QuestBannerField;
  /** Resolved URL of the saved image, or null when the slot is empty. */
  currentUrl: string | null;
  /** Present only when a managed asset backs this slot. */
  provenance: SlotProvenance;
  /** The pending selection, owned by the parent draft. */
  file: File | null;
  creatingNew: boolean;
  disabled: boolean;
  onSelect: (file: File | null) => void;
};

export function MediaSlotInput({
  field,
  currentUrl,
  provenance,
  file,
  creatingNew,
  disabled,
  onSelect,
}: MediaSlotInputProps) {
  const previewUrl = useObjectUrl(file);
  // The measurement carries the URL it was taken from, so a new pick simply
  // stops matching. Resetting it from an effect instead would cascade a second
  // render on every selection.
  const [measured, setMeasured] = useState<{
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const pendingSize = measured && measured.url === previewUrl ? measured : null;

  const state = mediaSlotState(currentUrl, provenance);
  const fieldId = `quest-campaign-${field.draftKey}`;
  const spec = `${field.width}×${field.height}px`;
  const sizeMismatch =
    pendingSize &&
    (pendingSize.width !== field.width || pendingSize.height !== field.height);

  return (
    <div>
      <Label htmlFor={fieldId}>
        <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
          {QUEST_BANNER_SURFACE_LABEL[field.surface]}
          {" · "}
          {spec}
          {" · "}
        </span>
        {field.label}
        {creatingNew && field.required ? (
          <span className="ml-1 text-red-600" aria-hidden="true">
            *
          </span>
        ) : (
          <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
            {field.required ? null : "(optional)"}
          </span>
        )}
        <span
          className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase ${STATE_STYLE[state]}`}
        >
          {STATE_LABEL[state]}
        </span>
      </Label>

      <div className="mb-2 flex gap-2">
        {currentUrl ? (
          <figure className="min-w-0 flex-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={currentUrl}
              alt={`Current ${field.label}`}
              style={{ aspectRatio: `${field.width} / ${field.height}` }}
              className="w-full rounded-lg border border-gray-200 object-cover dark:border-gray-700"
            />
            <figcaption className="mt-1 truncate text-xs text-gray-500 dark:text-gray-400">
              {provenanceCaption(state, provenance)}
            </figcaption>
          </figure>
        ) : null}
        {previewUrl ? (
          <figure className="min-w-0 flex-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewUrl}
              alt={`New ${field.label}`}
              onLoad={(event) =>
                setMeasured({
                  url: previewUrl,
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
              style={{ aspectRatio: `${field.width} / ${field.height}` }}
              className="border-brand-500 w-full rounded-lg border-2 object-cover"
            />
            <figcaption className="text-brand-600 dark:text-brand-400 mt-1 truncate text-xs">
              Replacing on save
            </figcaption>
          </figure>
        ) : null}
      </div>

      {/*
        An empty slot used to be a line of grey text. A slot that looks like the
        thing it will hold makes the four required images countable at a glance
        — GGQ August launched with artwork nobody had checked, and "No image
        set." six times over is easy to read past.
      */}
      {state === "unset" && !previewUrl ? (
        <div
          style={{ aspectRatio: `${field.width} / ${field.height}` }}
          className="mb-2 grid w-full place-items-center rounded-lg border border-dashed border-gray-300 bg-gray-50 px-3 text-center dark:border-gray-700 dark:bg-gray-900/40"
        >
          <span className="text-xs text-gray-500 dark:text-gray-400">
            {provenanceCaption(state, provenance)}
          </span>
        </div>
      ) : null}

      <input
        id={fieldId}
        name={field.draftKey}
        aria-label={field.label}
        type="file"
        accept="image/*"
        required={creatingNew && field.required}
        disabled={disabled}
        onChange={(event) => onSelect(event.target.files?.[0] ?? null)}
        className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
      />

      {/*
        A warning, never a gate. The API performs no dimension check, so
        refusing the upload here would block a legitimate image on the one
        surface an operator has no way around.
      */}
      {sizeMismatch ? (
        <p
          role="status"
          className="mt-1 text-xs text-amber-600 dark:text-amber-400"
        >
          {`This image is ${pendingSize.width}×${pendingSize.height}px, expected ${spec}. It will still upload, but may crop.`}
        </p>
      ) : null}
    </div>
  );
}
