"use client";

import { useState } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { offerToEditForm } from "@/lib/offerEditForm";
import {
  resolveTrackingPeriodPreview,
  type TrackingPeriodFlowType,
} from "@/lib/offerTrackingPeriod";
import type { Offer } from "@/types/api";

import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import { ErrorLine, SectionHead } from "../parts";
import { trackingPeriodBody, type TrackingDraft } from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, { type SectionEdit } from "./SectionActions";

function draftFrom(offer: Offer): TrackingDraft {
  const form = offerToEditForm(offer);
  const preview = resolveTrackingPeriodPreview(form, offer.tracking_period);
  return {
    flow: form.flow_type,
    trackingMode: form.tracking_mode,
    confirmMode: form.confirm_mode,
    trackingDays: String(preview.tracking_days),
    confirmDays: String(preview.confirm_days),
    trackingNote: form.tracking_subtitle ?? "",
    confirmNote: form.confirm_subtitle ?? "",
  };
}

function sourceLine(offer: Offer): string {
  const preview = resolveTrackingPeriodPreview(
    offerToEditForm(offer),
    offer.tracking_period,
  );
  const trackingManual = preview.tracking_source === "manual";
  const confirmManual = preview.confirm_source === "manual";
  if (!trackingManual && !confirmManual) {
    return preview.tracking_source === "partner" ||
      preview.confirm_source === "partner"
      ? "Auto · from the partner's terms"
      : "Auto";
  }
  if (trackingManual && confirmManual) return "Set by an admin";
  if (trackingManual) return "Tracking set by an admin · Confirm auto";
  return "Confirm set by an admin · Tracking auto";
}

/** Tracking period. Called from ProgramPage. Save matches today's per-window patch. */
export default function TrackingPeriodSection({
  offer,
  edit,
}: {
  offer: Offer;
  edit: SectionEdit;
}) {
  const [draft, setDraft] = useState(() => draftFrom(offer));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const two = draft.flow === "two_step";
  const preview = resolveTrackingPeriodPreview(
    offerToEditForm(offer),
    offer.tracking_period,
  );

  const save = async () => {
    const built = trackingPeriodBody(draft);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(offer._id, built.body);
      edit.onSaved("Tracking period saved.");
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The tracking period could not be saved."),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="program-tracking-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="program-tracking-title"
        title="Tracking period"
        description="The steps members see between buying and getting paid."
        actions={
          <SectionActions
            title="Tracking period"
            editing={edit.open}
            canEdit={edit.canEdit}
            blocked={edit.blocked}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void save()}
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Steps"
            as="select"
            value={draft.flow}
            options={[
              { value: "three_step", label: "3 steps" },
              { value: "two_step", label: "2 steps" },
            ]}
            onChange={(event) =>
              setDraft((prev) => ({
                ...prev,
                flow: event.target.value as TrackingPeriodFlowType,
              }))
            }
            help={
              two
                ? "Purchase, then tracking and confirm."
                : "Purchase, then tracking, then confirm."
            }
          />
          {two ? null : (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
              <FormField
                label="Tracking days"
                as="select"
                value={draft.trackingMode}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "manual", label: "Manual" },
                ]}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    trackingMode:
                      event.target.value === "manual" ? "manual" : "auto",
                  }))
                }
              />
              <FormField
                label="Days"
                inputMode="numeric"
                value={draft.trackingDays}
                readOnly={draft.trackingMode === "auto"}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    trackingDays: event.target.value,
                  }))
                }
                help="Auto uses the partner's validation terms."
              />
              <FormField
                label="Tracking note"
                value={draft.trackingNote}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    trackingNote: event.target.value,
                  }))
                }
              />
            </div>
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
            <FormField
              label={two ? "Tracking and confirm days" : "Confirm days"}
              as="select"
              value={draft.confirmMode}
              options={[
                { value: "auto", label: "Auto" },
                { value: "manual", label: "Manual" },
              ]}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  confirmMode:
                    event.target.value === "manual" ? "manual" : "auto",
                }))
              }
            />
            <FormField
              label="Days"
              inputMode="numeric"
              value={draft.confirmDays}
              readOnly={draft.confirmMode === "auto"}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  confirmDays: event.target.value,
                }))
              }
              help="Auto uses the partner's payment terms."
            />
            <FormField
              label={two ? "Note" : "Confirm note"}
              value={draft.confirmNote}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  confirmNote: event.target.value,
                }))
              }
            />
          </div>
        </div>
      ) : (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: [
                {
                  label: "Steps",
                  value:
                    preview.flow_type === "two_step" ? "2 steps" : "3 steps",
                },
                ...(preview.flow_type === "two_step"
                  ? [
                      {
                        label: "Tracking and confirm",
                        value: `${preview.confirm_days} days`,
                      },
                    ]
                  : [
                      {
                        label: "Tracking",
                        value: `${preview.tracking_days} days`,
                      },
                      {
                        label: "Confirm",
                        value: `${preview.confirm_days} days`,
                      },
                    ]),
                { label: "Where the days come from", value: sourceLine(offer) },
                {
                  label: "Tracking note",
                  value: preview.tracking_subtitle || "—",
                },
                {
                  label: "Confirm note",
                  value: preview.confirm_subtitle || "—",
                },
              ],
            },
          ]}
        />
      )}
    </section>
  );
}
