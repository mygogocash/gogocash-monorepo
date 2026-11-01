"use client";

import { useId, useState, type FormEvent } from "react";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { uploadStoreBannerPicture } from "./bannerApi";
import {
  DEVICE_OPTIONS,
  LANGUAGE_OPTIONS,
  OPENS_OPTIONS,
  PLACEMENT_OPTIONS,
  STORE_BANNER_IMAGE_TYPES,
  STORE_BANNER_MAX_BYTES,
  bannerStatusWord,
  needsOpensValue,
  type BannerDraft,
} from "./bannerModel";

export type StoreBannersPanelProps = {
  open: boolean;
  mode: "add" | "edit";
  draft: BannerDraft;
  onChange: (next: BannerDraft) => void;
  onClose: () => void;
  onSave: () => void;
  busy?: boolean;
  readOnly?: boolean;
  /** Server or client refusal shown above Save. */
  error?: string | null;
  /**
   * When true, the picture slot stays greyed. #4255 turns this off once the
   * catalog media upload route is live.
   */
  pictureWaiting?: boolean;
};

/**
 * Add / Edit side panel for Store banners (boards 1B, 1D, 1F). Roomy 440px.
 */
export default function StoreBannersPanel({
  open,
  mode,
  draft,
  onChange,
  onClose,
  onSave,
  busy = false,
  readOnly = false,
  error = null,
  pictureWaiting = true,
}: StoreBannersPanelProps) {
  const liveId = useId();
  const [picked, setPicked] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const title =
    mode === "add"
      ? "Add a banner"
      : draft.title.trim() || "A banner on edit mode";
  const statusWord = bannerStatusWord(draft.live ? "published" : "draft");

  const picture = (
    <ImageUpload
      label="Picture"
      types={STORE_BANNER_IMAGE_TYPES}
      maxBytes={STORE_BANNER_MAX_BYTES}
      current={
        draft.image_url
          ? { src: draft.image_url, name: "Banner picture" }
          : null
      }
      file={picked}
      onFile={(file) => {
        setPicked(file);
        setUploadError(null);
        setUploading(true);
        void uploadStoreBannerPicture(file)
          .then((url) => {
            onChange({ ...draft, image_url: url });
          })
          .catch((err: unknown) => {
            setUploadError(
              getApiErrorMessage(err, "Could not upload this picture"),
            );
          })
          .finally(() => {
            setUploading(false);
          });
      }}
      disabled={readOnly || busy || uploading}
    />
  );

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={<StatusPill status={statusWord} />}
      onClose={onClose}
      closeLabel="Close banner"
      recordId={mode === "edit" ? draft.title : "new"}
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
              form="store-banner-form"
              variant="primary"
              disabled={busy || !draft.title.trim()}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        )
      }
    >
      <form
        id="store-banner-form"
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!readOnly) onSave();
        }}
      >
        <DetailPanelSection title="Picture">
          {pictureWaiting ? (
            <StateBlock variant="waiting">{picture}</StateBlock>
          ) : (
            <>
              {picture}
              {uploading ? (
                <p className="text-ggc-caption text-ggc-ink-muted m-0 mt-2">
                  Uploading…
                </p>
              ) : null}
              {uploadError ? (
                <p className="text-ggc-caption text-ggc-danger m-0 mt-2">
                  {uploadError}
                </p>
              ) : null}
            </>
          )}
        </DetailPanelSection>

        <DetailPanelSection title="Words">
          <div className="flex flex-col gap-3">
            <FormField
              label="Title"
              value={draft.title}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, title: event.target.value })
              }
            />
            <FormField
              label="Small line"
              optional
              value={draft.subtitle}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, subtitle: event.target.value })
              }
            />
            <FormField
              as="select"
              label="Language"
              options={LANGUAGE_OPTIONS}
              value={draft.locale}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, locale: event.target.value })
              }
            />
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Place and opens">
          <div className="flex flex-col gap-3">
            <FormField
              as="select"
              label="Place"
              options={PLACEMENT_OPTIONS}
              value={draft.placement}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({
                  ...draft,
                  placement: event.target.value as BannerDraft["placement"],
                })
              }
            />
            <FormField
              as="select"
              label="Opens"
              options={OPENS_OPTIONS}
              value={draft.cta_type}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({
                  ...draft,
                  cta_type: event.target.value as BannerDraft["cta_type"],
                })
              }
            />
            {needsOpensValue(draft.cta_type) ? (
              <FormField
                label={
                  draft.cta_type === "url"
                    ? "Outside link"
                    : draft.cta_type === "shop"
                      ? "Shop"
                      : draft.cta_type === "product"
                        ? "Product"
                        : "Offer"
                }
                value={draft.cta_value}
                disabled={readOnly || busy}
                onChange={(event) =>
                  onChange({ ...draft, cta_value: event.target.value })
                }
              />
            ) : null}
            <FormField
              as="select"
              label="Device"
              options={DEVICE_OPTIONS}
              value={draft.device}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({
                  ...draft,
                  device: event.target.value as BannerDraft["device"],
                })
              }
            />
            <FormField
              label="Priority"
              inputMode="numeric"
              value={draft.priority}
              disabled={readOnly || busy}
              help="Lower numbers show first."
              onChange={(event) =>
                onChange({ ...draft, priority: event.target.value })
              }
            />
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Schedule">
          <div className="flex flex-col gap-3">
            <FormField
              label="Starts"
              optional
              type="datetime-local"
              value={draft.starts_at}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, starts_at: event.target.value })
              }
            />
            <FormField
              label="Ends"
              optional
              type="datetime-local"
              value={draft.ends_at}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, ends_at: event.target.value })
              }
            />
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                id={liveId}
                role="switch"
                aria-checked={draft.live}
                aria-label="Live"
                disabled={readOnly || busy}
                onClick={() => onChange({ ...draft, live: !draft.live })}
                className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
                  draft.live ? "bg-ggc-accent" : "bg-ggc-line-strong"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
                    draft.live ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
              <label
                htmlFor={liveId}
                className="font-ggc text-ggc-body text-ggc-ink"
              >
                Live
              </label>
            </div>
          </div>
        </DetailPanelSection>

        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}
      </form>
    </DetailPanel>
  );
}
