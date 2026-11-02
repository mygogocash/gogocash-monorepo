"use client";

/**
 * Slot editor for Home page banner (#4241) and Page banners (#4242).
 * DetailPanel at 440px (`roomy`). Kit controls only.
 */

import {
  useMemo,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import { isBannerAppDestination } from "@gogocash/contracts";

import {
  buildBannerClearSlotFormData,
  buildBannerSlotFormData,
  buildBannerSlotFormState,
} from "@/components/banner/bannerFormPayload";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";
import type {
  BannerData,
  BannerRequestForm,
  BannerSlotId,
} from "@/types/banner";
import { pathImage } from "@/utils/helper";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import {
  HOME_BANNER_APP_PAGE_OPTIONS,
  HOME_BANNER_OPENS_MODE_OPTIONS,
  homeBannerOpensMode,
  type HomeBannerOpensMode,
} from "./homeBannerModel";

export type HomeBannerSlotEditorProps = {
  open: boolean;
  slot: BannerSlotId | null;
  /** Slot label for the panel title, e.g. "Top carousel slide No. 1". */
  slotLabel: string;
  bannerData: BannerData | undefined;
  savePath: string;
  canEdit: boolean;
  onClose: () => void;
  /** After a successful save or clear; parent refetches. */
  onSaved: (message: string) => void;
};

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

function readSlotLink(form: BannerRequestForm, slot: BannerSlotId): string {
  return String(form[`link_${slot}`] ?? "");
}

function readSlotLinkKind(
  form: BannerRequestForm,
  slot: BannerSlotId,
): "app" | "external" {
  return form[`link_kind_${slot}`] === "app" ? "app" : "external";
}

function setSlotValue<K extends keyof BannerRequestForm>(
  setForm: Dispatch<SetStateAction<BannerRequestForm>>,
  key: K,
  value: BannerRequestForm[K],
) {
  setForm((prev) => ({ ...prev, [key]: value }));
}

/**
 * The home / page-banner slot editor. Exported so Page banners (#4242) can
 * reuse the same panel for its carousel slots.
 */
export default function HomeBannerSlotEditor({
  open,
  slot,
  slotLabel,
  bannerData,
  savePath,
  canEdit,
  onClose,
  onSaved,
}: HomeBannerSlotEditorProps) {
  const [form, setFormState] = useState<BannerRequestForm | null>(null);
  const setForm: Dispatch<SetStateAction<BannerRequestForm>> = (update) => {
    setFormState((prev) => {
      if (!prev) return prev;
      return typeof update === "function" ? update(prev) : update;
    });
  };
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  // Sync draft when the opener picks a slot (or re-opens the same one).
  const draftKey = open && slot != null ? `${slot}:${savePath}` : "";
  const [loadedKey, setLoadedKey] = useState("");
  if (draftKey && draftKey !== loadedKey && slot != null) {
    setLoadedKey(draftKey);
    setFormState(buildBannerSlotFormState(bannerData, slot));
    setFieldError(null);
    setLinkError(null);
    setClearOpen(false);
    setClearError(null);
  }
  if (!open && loadedKey) {
    setLoadedKey("");
    setFormState(null);
  }

  const activeSlot = slot;
  const draft = form;

  const opensMode: HomeBannerOpensMode = useMemo(() => {
    if (!draft || activeSlot == null) return "external";
    return homeBannerOpensMode(
      readSlotLink(draft, activeSlot),
      readSlotLinkKind(draft, activeSlot),
    );
  }, [draft, activeSlot]);

  if (!open || activeSlot == null || !draft) return null;

  const imageKey = `image_${activeSlot}` as const;
  const enabledKey = `enabled_${activeSlot}` as const;
  const startKey = `start_date_${activeSlot}` as const;
  const endKey = `end_date_${activeSlot}` as const;
  const endForeverKey = `end_forever_${activeSlot}` as const;
  const linkKey = `link_${activeSlot}` as const;
  const linkKindKey = `link_kind_${activeSlot}` as const;

  const imageValue = draft[imageKey];
  const imageFile = imageValue instanceof File ? imageValue : null;
  const currentImage =
    typeof imageValue === "string" && imageValue.trim()
      ? {
          src: pathImage(imageValue),
          name: imageValue,
        }
      : null;

  const linkValue = readSlotLink(draft, activeSlot);
  const destinationSeparator = linkValue.indexOf(":");
  const selectedAppKey =
    opensMode === "app"
      ? linkValue
      : opensMode === "brand"
        ? destinationSeparator > 0
          ? linkValue.slice(0, destinationSeparator)
          : "shop"
        : "";
  const brandId =
    opensMode === "brand" && destinationSeparator > 0
      ? linkValue.slice(destinationSeparator + 1)
      : opensMode === "brand"
        ? ""
        : "";

  function applyOpensMode(mode: HomeBannerOpensMode) {
    setLinkError(null);
    if (mode === "external") {
      setSlotValue(setForm, linkKindKey, "external");
      setSlotValue(setForm, linkKey, "");
      return;
    }
    setSlotValue(setForm, linkKindKey, "app");
    if (mode === "brand") {
      setSlotValue(setForm, linkKey, "shop:");
      return;
    }
    setSlotValue(setForm, linkKey, "home");
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || busy || !form || activeSlot == null) return;
    setFieldError(null);
    setLinkError(null);

    const kind = readSlotLinkKind(form, activeSlot);
    // Keep a plain string copy: `isBannerAppDestination`'s `value is string`
    // predicate would otherwise narrow a failed check to `never`.
    const link: string = readSlotLink(form, activeSlot).trim();
    if (kind === "app") {
      if (!isBannerAppDestination(link as unknown)) {
        setLinkError(
          link.startsWith("shop:") && link.length <= 5
            ? "Pick a brand id for this slot."
            : "Pick a page in the app, a brand, or an outside link.",
        );
        return;
      }
    } else if (link && !/^https?:\/\//i.test(link)) {
      setLinkError("Outside links need http:// or https://.");
      return;
    }

    const formData = buildBannerSlotFormData(form);
    if (!formData) return;

    setBusy(true);
    try {
      await client.post(savePath, formData, multipartPostConfig());
      onSaved("Saved");
      onClose();
    } catch (error: unknown) {
      const message = getApiErrorMessage(
        error,
        "Couldn't save this slot. Try again.",
      );
      // Partner tracking-link refusals (#4938) land by the link field.
      if (/tracking|partner|link/i.test(message)) {
        setLinkError(message);
      } else {
        setFieldError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleClear() {
    if (!canEdit || clearBusy || activeSlot == null) return;
    setClearBusy(true);
    setClearError(null);
    try {
      await client.post(
        savePath,
        buildBannerClearSlotFormData(activeSlot),
        multipartPostConfig(),
      );
      setClearOpen(false);
      onSaved("Slot cleared");
      onClose();
    } catch (error: unknown) {
      setClearError(
        getApiErrorMessage(error, "Couldn't clear this slot. Try again."),
      );
    } finally {
      setClearBusy(false);
    }
  }

  return (
    <>
      <DetailPanel
        open={open}
        density="roomy"
        title={slotLabel}
        recordId={String(activeSlot)}
        onClose={onClose}
        closeLabel="Close slot"
        footer={
          canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                form="home-banner-slot-form"
                variant="primary"
                size="md"
                disabled={busy}
              >
                Save
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                disabled={busy}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="textDanger"
                size="md"
                disabled={busy}
                onClick={() => {
                  setClearError(null);
                  setClearOpen(true);
                }}
              >
                Clear slot
              </Button>
            </div>
          ) : undefined
        }
      >
        <form
          id="home-banner-slot-form"
          className="flex flex-col gap-5"
          onSubmit={(event) => void handleSave(event)}
        >
          {fieldError ? (
            <p className="text-ggc-body text-ggc-danger m-0" role="alert">
              {fieldError}
            </p>
          ) : null}

          <DetailPanelSection title="Picture">
            <ImageUpload
              label="Banner picture"
              types={IMAGE_TYPES}
              maxBytes={MAX_ADMIN_UPLOAD_BYTES}
              hint="Wide assets fit the home carousel. PNG, JPG, or WebP."
              current={currentImage}
              file={imageFile}
              disabled={!canEdit || busy}
              serverError={null}
              onFile={(file) => setSlotValue(setForm, imageKey, file)}
            />
          </DetailPanelSection>

          <DetailPanelSection title="Opens">
            <FormField
              as="select"
              label="Opens"
              options={HOME_BANNER_OPENS_MODE_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
              }))}
              value={opensMode}
              disabled={!canEdit || busy}
              state={linkError ? "invalid" : "default"}
              help={linkError ?? undefined}
              onChange={(event) =>
                applyOpensMode(event.target.value as HomeBannerOpensMode)
              }
            />
            {opensMode === "app" ? (
              <FormField
                as="select"
                label="Page in the app"
                options={HOME_BANNER_APP_PAGE_OPTIONS.map((option) => ({
                  value: option.key,
                  label: option.label,
                }))}
                value={
                  HOME_BANNER_APP_PAGE_OPTIONS.some(
                    (option) => option.key === selectedAppKey,
                  )
                    ? selectedAppKey
                    : "home"
                }
                disabled={!canEdit || busy}
                onChange={(event) =>
                  setSlotValue(setForm, linkKey, event.target.value)
                }
              />
            ) : null}
            {opensMode === "brand" ? (
              <FormField
                label="Brand id"
                value={brandId}
                disabled={!canEdit || busy}
                mono
                help="The offer id the app opens for this brand."
                state={linkError ? "invalid" : "default"}
                onChange={(event) =>
                  setSlotValue(
                    setForm,
                    linkKey,
                    `shop:${event.target.value.trim()}`,
                  )
                }
              />
            ) : null}
            {opensMode === "external" ? (
              <FormField
                label="Outside link"
                value={linkValue}
                disabled={!canEdit || busy}
                placeholder="https://"
                state={linkError ? "invalid" : "default"}
                onChange={(event) =>
                  setSlotValue(setForm, linkKey, event.target.value)
                }
              />
            ) : null}
          </DetailPanelSection>

          <DetailPanelSection title="Dates">
            <FormField
              label="Start"
              type="datetime-local"
              value={toDatetimeLocal(String(draft[startKey] ?? ""))}
              disabled={!canEdit || busy}
              onChange={(event) =>
                setSlotValue(
                  setForm,
                  startKey,
                  fromDatetimeLocal(event.target.value),
                )
              }
            />
            <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={Boolean(draft[endForeverKey])}
                disabled={!canEdit || busy}
                onChange={(event) => {
                  setSlotValue(setForm, endForeverKey, event.target.checked);
                  if (event.target.checked) {
                    setSlotValue(setForm, endKey, "");
                  }
                }}
              />
              <span>No end date</span>
            </label>
            {!draft[endForeverKey] ? (
              <FormField
                label="End"
                type="datetime-local"
                value={toDatetimeLocal(String(draft[endKey] ?? ""))}
                disabled={!canEdit || busy}
                onChange={(event) =>
                  setSlotValue(
                    setForm,
                    endKey,
                    fromDatetimeLocal(event.target.value),
                  )
                }
              />
            ) : null}
          </DetailPanelSection>

          <DetailPanelSection title="On">
            <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={Boolean(draft[enabledKey])}
                disabled={!canEdit || busy}
                aria-label="On"
                onChange={(event) =>
                  setSlotValue(setForm, enabledKey, event.target.checked)
                }
              />
              <span>Show this slot when its dates allow</span>
            </label>
          </DetailPanelSection>
        </form>
      </DetailPanel>

      <ConfirmDialog
        open={clearOpen}
        title={`Clear ${slotLabel}?`}
        consequence="This removes the picture, where it opens, and the dates for this slot."
        confirmLabel="Clear slot"
        tone="danger"
        busy={clearBusy}
        error={clearError}
        onCancel={() => {
          if (clearBusy) return;
          setClearOpen(false);
          setClearError(null);
        }}
        onConfirm={() => {
          void handleClear();
        }}
      />
    </>
  );
}

/** `datetime-local` value from an ISO or empty string. */
function toDatetimeLocal(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    // Already `yyyy-mm-ddThh:mm` or date-only.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 16);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T00:00`;
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromDatetimeLocal(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return trimmed;
  return date.toISOString();
}
