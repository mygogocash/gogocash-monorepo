"use client";

/**
 * Side panel for one modal pop-up (#4243). DetailPanel at 440px (`roomy`).
 */

import { useState, type FormEvent } from "react";

import { APP_OPEN_POPUP_PLATFORMS } from "@gogocash/contracts";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { uploadAppOpenPopupMedia } from "@/lib/appOpenPopupApi";
import { APP_OPEN_POPUP_PLATFORM_LABELS } from "@/lib/appOpenPopupUiStatus";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import {
  POPUP_DURATION_OPTIONS,
  togglePopupPlatform,
  type PopupDraft,
} from "./popupModel";

export type PopupEditorProps = {
  open: boolean;
  draft: PopupDraft | null;
  title: string;
  canEdit: boolean;
  onClose: () => void;
  onChange: (next: PopupDraft) => void;
  onRemove: () => void;
};

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

const CORNER_HINT =
  "Keep the top-right corner clear — the close control sits there on the phone.";

/**
 * Edit one pop-up: phone and computer pictures, opens, stays, dates, On,
 * Remove. Local draft changes flow to the page; Save pop-ups on the unsaved
 * bar writes the whole set.
 */
export default function PopupEditor({
  open,
  draft,
  title,
  canEdit,
  onClose,
  onChange,
  onRemove,
}: PopupEditorProps) {
  const [removeOpen, setRemoveOpen] = useState(false);
  const [uploadError, setUploadError] = useState<{
    desktop?: string | null;
    mobile?: string | null;
  }>({});
  const [uploading, setUploading] = useState<"desktop" | "mobile" | null>(null);

  if (!open || !draft) return null;

  async function upload(field: "imageDesktop" | "imageMobile", file: File) {
    if (!canEdit || !draft) return;
    const slot = field === "imageDesktop" ? "desktop" : "mobile";
    setUploading(slot);
    setUploadError((prev) => ({ ...prev, [slot]: null }));
    try {
      const url = await uploadAppOpenPopupMedia(file);
      onChange({ ...draft, [field]: url });
    } catch (error: unknown) {
      setUploadError((prev) => ({
        ...prev,
        [slot]: getApiErrorMessage(
          error,
          "Couldn't upload that picture. Try again.",
        ),
      }));
    } finally {
      setUploading(null);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onClose();
  }

  return (
    <>
      <DetailPanel
        open={open}
        density="roomy"
        title={title}
        recordId={draft.key}
        onClose={onClose}
        closeLabel="Close pop-up"
        footer={
          canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                form="popup-editor-form"
                variant="primary"
                size="md"
              >
                Done
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="textDanger"
                size="md"
                onClick={() => setRemoveOpen(true)}
              >
                Remove
              </Button>
            </div>
          ) : undefined
        }
      >
        <form
          id="popup-editor-form"
          className="flex flex-col gap-5"
          onSubmit={handleSubmit}
        >
          <DetailPanelSection title="Pictures">
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {CORNER_HINT}
            </p>
            <ImageUpload
              label="Phone picture"
              types={IMAGE_TYPES}
              maxBytes={MAX_ADMIN_UPLOAD_BYTES}
              hint={CORNER_HINT}
              current={
                draft.imageMobile
                  ? { src: draft.imageMobile, name: "Phone picture" }
                  : null
              }
              file={null}
              disabled={!canEdit || uploading === "mobile"}
              serverError={uploadError.mobile}
              onFile={(file) => void upload("imageMobile", file)}
            />
            <ImageUpload
              label="Computer picture"
              types={IMAGE_TYPES}
              maxBytes={MAX_ADMIN_UPLOAD_BYTES}
              hint={CORNER_HINT}
              current={
                draft.imageDesktop
                  ? { src: draft.imageDesktop, name: "Computer picture" }
                  : null
              }
              file={null}
              disabled={!canEdit || uploading === "desktop"}
              serverError={uploadError.desktop}
              onFile={(file) => void upload("imageDesktop", file)}
            />
          </DetailPanelSection>

          <DetailPanelSection title="Opens">
            <FormField
              label="Outside link"
              value={draft.link}
              disabled={!canEdit}
              placeholder="https://"
              onChange={(event) =>
                onChange({ ...draft, link: event.target.value })
              }
            />
          </DetailPanelSection>

          <DetailPanelSection title="Stays on screen">
            <FormField
              as="select"
              label="How long it stays"
              options={POPUP_DURATION_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
              }))}
              value={draft.duration}
              disabled={!canEdit}
              onChange={(event) =>
                onChange({
                  ...draft,
                  duration: event.target.value as PopupDraft["duration"],
                })
              }
            />
          </DetailPanelSection>

          <DetailPanelSection title="Dates">
            <FormField
              label="Start"
              type="date"
              value={draft.startDate}
              disabled={!canEdit}
              onChange={(event) =>
                onChange({ ...draft, startDate: event.target.value })
              }
            />
            <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={draft.endForever}
                disabled={!canEdit}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    endForever: event.target.checked,
                    endDate: event.target.checked ? "" : draft.endDate,
                  })
                }
              />
              <span>No end date</span>
            </label>
            {!draft.endForever ? (
              <FormField
                label="End"
                type="date"
                value={draft.endDate}
                disabled={!canEdit}
                onChange={(event) =>
                  onChange({ ...draft, endDate: event.target.value })
                }
              />
            ) : null}
          </DetailPanelSection>

          <DetailPanelSection title="Shows on">
            {/* The section title is the visible heading; the legend names the
                checkbox group for screen readers, as the classic form does. */}
            <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
              <legend className="sr-only">Shows on</legend>
              {APP_OPEN_POPUP_PLATFORMS.map((platform) => (
                <label
                  key={platform}
                  className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2"
                >
                  <input
                    type="checkbox"
                    className={CHECKBOX}
                    checked={draft.platforms.includes(platform)}
                    disabled={!canEdit}
                    onChange={(event) =>
                      onChange({
                        ...draft,
                        platforms: togglePopupPlatform(
                          draft.platforms,
                          platform,
                          event.target.checked,
                        ),
                      })
                    }
                  />
                  <span>{APP_OPEN_POPUP_PLATFORM_LABELS[platform]}</span>
                </label>
              ))}
            </fieldset>
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              Web covers every browser, including the LINE mini-app. App
              versions released before this setting ignore it and show every
              pop-up, so keep App Store, Google Play and download-the-app
              pop-ups switched off until those versions are retired.
            </p>
          </DetailPanelSection>

          <DetailPanelSection title="On">
            <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={draft.enabled}
                disabled={!canEdit}
                aria-label="On"
                onChange={(event) =>
                  onChange({ ...draft, enabled: event.target.checked })
                }
              />
              <span>Show this pop-up when its dates allow</span>
            </label>
          </DetailPanelSection>
        </form>
      </DetailPanel>

      <ConfirmDialog
        open={removeOpen}
        title={`Remove ${title}?`}
        consequence="This takes the pop-up out of the set. Save pop-ups to keep the change."
        confirmLabel="Remove pop-up"
        tone="danger"
        onCancel={() => setRemoveOpen(false)}
        onConfirm={() => {
          setRemoveOpen(false);
          onRemove();
        }}
      />
    </>
  );
}
