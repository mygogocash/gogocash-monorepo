"use client";

import { BANNER_APP_DESTINATION_OPTIONS } from "@gogocash/contracts";
import { useMemo, useState } from "react";

import {
  buildBannerClearSlotFormData,
  buildBannerSlotFormData,
} from "@/components/banner/bannerFormPayload";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";
import { pathImage } from "@/utils/helper";
import type { BannerRequestForm, BannerSlotId } from "@/types/banner";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";

type Props = {
  open: boolean;
  title: string;
  savePath: string;
  form: BannerRequestForm;
  setForm: React.Dispatch<React.SetStateAction<BannerRequestForm>>;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void | Promise<unknown>;
  onCleared: () => void | Promise<unknown>;
};

const IMAGE_TYPES = ["image/webp", "image/png", "image/jpeg"] as const;

/**
 * Page 53 · 1B: edit one page-banner slide in the 440px side panel. Clear
 * asks first (1C on page 52). A refused save keeps the panel open and shows
 * the API's words by the field.
 */
export default function PageBannerEditor({
  open,
  title,
  savePath,
  form,
  setForm,
  canManage,
  onClose,
  onSaved,
  onCleared,
}: Props) {
  const slot = Number(form.id) as BannerSlotId;
  const [saving, setSaving] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);

  const imageKey = `image_${slot}` as const;
  const linkKey = `link_${slot}` as const;
  const linkKindKey = `link_kind_${slot}` as const;
  const enabledKey = `enabled_${slot}` as const;
  const startKey = `start_date_${slot}` as const;
  const endKey = `end_date_${slot}` as const;
  const endForeverKey = `end_forever_${slot}` as const;

  const image = form[imageKey];
  const link = String(form[linkKey] ?? "");
  const linkKind =
    String(form[linkKindKey] ?? "external") === "app" ? "app" : "external";
  const enabled = Boolean(form[enabledKey]);
  const startDate = String(form[startKey] ?? "");
  const endDate = String(form[endKey] ?? "");
  const endForever = Boolean(form[endForeverKey]);

  const destinationOptions = useMemo(
    () => [
      { value: "", label: "Choose a page" },
      ...BANNER_APP_DESTINATION_OPTIONS.map((option) => ({
        value: option.key,
        label: option.label,
      })),
    ],
    [],
  );

  const separator = link.indexOf(":");
  const destinationKey =
    linkKind === "app" ? (separator > 0 ? link.slice(0, separator) : link) : "";
  const destinationId =
    linkKind === "app" && separator > 0 ? link.slice(separator + 1) : "";
  const needsId = Boolean(
    BANNER_APP_DESTINATION_OPTIONS.find(
      (option) => option.key === destinationKey,
    )?.needsId,
  );

  const currentImage =
    typeof image === "string" && image
      ? { src: pathImage(image, "banner"), name: "Banner image" }
      : null;
  const file = image instanceof File ? image : null;

  const setSlot = <K extends keyof BannerRequestForm>(
    key: K,
    value: BannerRequestForm[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    if (!canManage || saving) return;
    const formData = buildBannerSlotFormData(form);
    if (!formData) return;
    setSaving(true);
    setSaveError(null);
    setImageError(null);
    try {
      await client.post(savePath, formData, multipartPostConfig());
      await Promise.resolve(onSaved());
    } catch (err: unknown) {
      const message = getApiErrorMessage(
        err,
        "Couldn't save this banner. Please try again.",
      );
      setSaveError(message);
      if (/image|upload|file|png|jpg|webp/i.test(message)) {
        setImageError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (!canManage || clearing) return;
    setClearing(true);
    setSaveError(null);
    try {
      await client.post(
        savePath,
        buildBannerClearSlotFormData(slot),
        multipartPostConfig(),
      );
      setClearOpen(false);
      await Promise.resolve(onCleared());
    } catch (err: unknown) {
      setSaveError(
        getApiErrorMessage(
          err,
          "Couldn't clear this banner. Please try again.",
        ),
      );
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <DetailPanel
        open={open}
        title={title}
        density="roomy"
        onClose={onClose}
        closeLabel="Close banner"
        recordId={form.id}
        footer={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="primary"
                className="flex-auto"
                disabled={saving || clearing}
                onClick={() => void handleSave()}
              >
                {saving ? "Saving" : "Save"}
              </Button>
              <Button
                type="button"
                variant="dangerOutline"
                disabled={saving || clearing}
                onClick={() => setClearOpen(true)}
              >
                Clear slot
              </Button>
            </div>
          ) : null
        }
      >
        <div className="flex flex-col gap-5">
          {!canManage ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              You have read-only access. Ask someone with Banner Management
              permission to change page banners.
            </p>
          ) : null}
          {saveError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {saveError}
            </p>
          ) : null}
          <ImageUpload
            label="Picture"
            types={IMAGE_TYPES}
            maxBytes={MAX_ADMIN_UPLOAD_BYTES}
            hint="Wide artwork works best in the customer-page carousel."
            current={currentImage}
            file={file}
            serverError={imageError}
            disabled={!canManage || saving}
            onFile={(picked) => {
              setImageError(null);
              setSlot(imageKey, picked);
            }}
          />
          <FormField
            as="select"
            label="Opens"
            value={linkKind}
            disabled={!canManage || saving}
            options={[
              { value: "app", label: "A page in the app" },
              { value: "external", label: "An outside link" },
            ]}
            onChange={(event) => {
              setSlot(linkKindKey, event.target.value);
              setSlot(linkKey, "");
            }}
          />
          {linkKind === "app" ? (
            <>
              <FormField
                as="select"
                label="App page"
                value={destinationKey}
                disabled={!canManage || saving}
                options={destinationOptions}
                onChange={(event) => {
                  const key = event.target.value;
                  setSlot(linkKey, key);
                }}
              />
              {needsId ? (
                <FormField
                  label="Destination id"
                  value={destinationId}
                  disabled={!canManage || saving}
                  onChange={(event) => {
                    const id = event.target.value.trim();
                    setSlot(
                      linkKey,
                      id ? `${destinationKey}:${id}` : destinationKey,
                    );
                  }}
                />
              ) : null}
            </>
          ) : (
            <FormField
              label="Outside link"
              type="url"
              value={link}
              disabled={!canManage || saving}
              placeholder="https://"
              onChange={(event) => setSlot(linkKey, event.target.value)}
            />
          )}
          <FormField
            label="Start"
            type="datetime-local"
            value={toLocalInput(startDate)}
            disabled={!canManage || saving}
            onChange={(event) =>
              setSlot(startKey, fromLocalInput(event.target.value))
            }
          />
          <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
            <input
              type="checkbox"
              className="accent-ggc-accent mt-px size-4.5 shrink-0"
              checked={endForever}
              disabled={!canManage || saving}
              onChange={(event) => {
                setSlot(endForeverKey, event.target.checked);
                if (event.target.checked) setSlot(endKey, "");
              }}
            />
            <span>No end date</span>
          </label>
          {!endForever ? (
            <FormField
              label="End"
              type="datetime-local"
              value={toLocalInput(endDate)}
              disabled={!canManage || saving}
              onChange={(event) =>
                setSlot(endKey, fromLocalInput(event.target.value))
              }
            />
          ) : null}
          <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
            <input
              type="checkbox"
              className="accent-ggc-accent mt-px size-4.5 shrink-0"
              checked={enabled}
              disabled={!canManage || saving}
              onChange={(event) => setSlot(enabledKey, event.target.checked)}
            />
            <span>On</span>
          </label>
        </div>
      </DetailPanel>
      <ConfirmDialog
        open={clearOpen}
        title="Clear this banner slot?"
        consequence="This removes the picture, where it opens, and the dates for this slide."
        confirmLabel="Clear slot"
        tone="danger"
        busy={clearing}
        error={saveError}
        onConfirm={() => {
          void handleClear();
        }}
        onCancel={() => setClearOpen(false)}
      />
    </>
  );
}

function toLocalInput(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
