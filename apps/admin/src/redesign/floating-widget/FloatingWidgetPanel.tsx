"use client";

import {
  BANNER_APP_DESTINATION_OPTIONS,
  FLOATING_WIDGET_ANIMATED_MAX_BYTES,
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  type FloatingWidgetAppearance,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";
import { useState, type FormEvent } from "react";

import {
  labelCharactersLeft,
  type FloatingWidgetFormItem,
} from "@/components/floating-widget/floatingWidgetForm";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import ImageUpload from "../ui/ImageUpload";
import StatusPill from "../ui/StatusPill";
import {
  CORNER_OPTIONS,
  MOTION_OPTIONS,
  SHAPE_OPTIONS,
  SIZE_OPTIONS,
  WIDGET_ANIMATED_TYPES,
  WIDGET_STATIC_MAX_BYTES,
  WIDGET_STATIC_TYPES,
  widgetStatusForItem,
} from "./widgetModel";

export type FloatingWidgetPanelProps = {
  open: boolean;
  draft: FloatingWidgetFormItem;
  timezone: string;
  /** Clock for schedule status (ms since epoch); omit to sample once on mount. */
  nowMs?: number;
  onChange: (next: FloatingWidgetFormItem) => void;
  onClose: () => void;
  onRemove: () => void;
  readOnly?: boolean;
  busy?: boolean;
  error?: string | null;
  /** Still/moving uploads greyed until proven; default false (API exists). */
  pictureWaiting?: boolean;
};

const APP_OPTIONS = BANNER_APP_DESTINATION_OPTIONS.map((row) => ({
  value: row.key,
  label: row.label,
}));

/**
 * Edit side panel for one bubble (board 1B). Roomy 440px.
 */
export default function FloatingWidgetPanel({
  open,
  draft,
  timezone,
  nowMs: nowMsProp,
  onChange,
  onClose,
  onRemove,
  readOnly = false,
  busy = false,
  error = null,
}: FloatingWidgetPanelProps) {
  const [staticFile, setStaticFile] = useState<File | null>(null);
  const [animatedFile, setAnimatedFile] = useState<File | null>(null);
  const [nowMsFallback] = useState(() => Date.now());
  const nowMs = nowMsProp ?? nowMsFallback;
  const appearance: FloatingWidgetAppearance = draft.appearance ?? {
    size: 64,
    shape: "circle",
    corner: "bottom-right",
  };
  const needsId =
    BANNER_APP_DESTINATION_OPTIONS.find((row) => row.key === draft.appKey)
      ?.needsId ?? false;
  const status = widgetStatusForItem(draft, timezone, nowMs);
  const title = draft.label.trim() || "A bubble on edit mode";

  function patchAppearance(partial: Partial<FloatingWidgetAppearance>) {
    onChange({
      ...draft,
      appearance: { ...appearance, ...partial },
    });
  }

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={<StatusPill status={status} />}
      onClose={onClose}
      closeLabel="Close bubble"
      recordId={draft.key}
      footer={
        readOnly ? undefined : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="textDanger"
              disabled={busy}
              onClick={onRemove}
            >
              Remove
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        )
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onClose();
        }}
      >
        <DetailPanelSection title="Name">
          <FormField
            label="Name"
            value={draft.label}
            maxLength={FLOATING_WIDGET_LABEL_MAX_LENGTH}
            disabled={readOnly || busy}
            help={`${labelCharactersLeft(draft.label)} characters left. Read aloud to screen-reader users.`}
            onChange={(event) =>
              onChange({ ...draft, label: event.target.value })
            }
          />
        </DetailPanelSection>

        <DetailPanelSection title="Opens">
          <div className="flex flex-col gap-3">
            <FormField
              as="select"
              label="Opens"
              options={[
                { value: "app", label: "A page in the app" },
                { value: "external", label: "Outside link" },
              ]}
              value={draft.linkKind}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({
                  ...draft,
                  linkKind: event.target.value as "app" | "external",
                })
              }
            />
            {draft.linkKind === "app" ? (
              <>
                <FormField
                  as="select"
                  label="Page"
                  options={APP_OPTIONS}
                  value={draft.appKey}
                  disabled={readOnly || busy}
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      appKey: event.target.value,
                      appId: "",
                    })
                  }
                />
                {needsId ? (
                  <FormField
                    label="Page id"
                    value={draft.appId}
                    disabled={readOnly || busy}
                    onChange={(event) =>
                      onChange({ ...draft, appId: event.target.value })
                    }
                  />
                ) : null}
              </>
            ) : (
              <FormField
                label="Outside link"
                value={draft.externalUrl}
                disabled={readOnly || busy}
                help="Must start with https://"
                onChange={(event) =>
                  onChange({ ...draft, externalUrl: event.target.value })
                }
              />
            )}
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Picture">
          <div className="flex flex-col gap-3">
            <ImageUpload
              label="Still picture"
              types={WIDGET_STATIC_TYPES}
              maxBytes={WIDGET_STATIC_MAX_BYTES}
              current={
                draft.imageStaticUrl
                  ? { src: draft.imageStaticUrl, name: "Still picture" }
                  : null
              }
              file={staticFile}
              disabled={readOnly || busy}
              onFile={(file) => {
                setStaticFile(file);
                onChange({
                  ...draft,
                  imageStaticUrl: URL.createObjectURL(file),
                });
              }}
            />
            <ImageUpload
              label="Moving picture"
              types={WIDGET_ANIMATED_TYPES}
              maxBytes={FLOATING_WIDGET_ANIMATED_MAX_BYTES}
              hint="Optional. Short loop."
              current={
                draft.imageAnimatedUrl
                  ? { src: draft.imageAnimatedUrl, name: "Moving picture" }
                  : null
              }
              file={animatedFile}
              disabled={readOnly || busy}
              onFile={(file) => {
                setAnimatedFile(file);
                onChange({
                  ...draft,
                  imageAnimatedUrl: URL.createObjectURL(file),
                });
              }}
            />
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Look">
          <div className="flex flex-col gap-3">
            <FormField
              as="select"
              label="Size"
              options={[...SIZE_OPTIONS]}
              value={String(appearance.size)}
              disabled={readOnly || busy}
              onChange={(event) =>
                patchAppearance({
                  size: Number(event.target.value) as 48 | 64 | 80,
                })
              }
            />
            <FormField
              as="select"
              label="Shape"
              options={[...SHAPE_OPTIONS]}
              value={appearance.shape}
              disabled={readOnly || busy}
              onChange={(event) =>
                patchAppearance({
                  shape: event.target
                    .value as FloatingWidgetAppearance["shape"],
                })
              }
            />
            <FormField
              as="select"
              label="Starting corner"
              options={[...CORNER_OPTIONS]}
              value={appearance.corner}
              disabled={readOnly || busy}
              onChange={(event) =>
                patchAppearance({
                  corner: event.target
                    .value as FloatingWidgetAppearance["corner"],
                })
              }
            />
            <FormField
              as="select"
              label="Motion"
              options={[...MOTION_OPTIONS]}
              value={draft.motion}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({
                  ...draft,
                  motion: event.target.value as FloatingWidgetMotion,
                })
              }
            />
          </div>
        </DetailPanelSection>

        <DetailPanelSection title="Schedule">
          <div className="flex flex-col gap-3">
            <FormField
              label="Starts"
              type="datetime-local"
              value={draft.startsAt}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, startsAt: event.target.value })
              }
            />
            <FormField
              label="Ends"
              type="datetime-local"
              value={draft.endsAt}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, endsAt: event.target.value })
              }
            />
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={draft.enabled}
                aria-label="On"
                disabled={readOnly || busy}
                onClick={() => onChange({ ...draft, enabled: !draft.enabled })}
                className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
                  draft.enabled ? "bg-ggc-accent" : "bg-ggc-line-strong"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
                    draft.enabled ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
              <span className="font-ggc text-ggc-body text-ggc-ink">On</span>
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
