import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import {
  MAX_TRACKING_PERIOD_DAYS,
  MIN_TRACKING_PERIOD_DAYS,
  isValidTrackingDayCount,
  resolveManualTrackingPeriodDays,
  resolveTrackingPeriodPreview,
} from "@/lib/offerTrackingPeriod";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  "fetchOffers" | "form" | "setForm" | "offer" | "setFormBaseline"
>;

/** Cashback tracking period edit state, validation and save. */
export function useTrackingPeriodEditor({
  fetchOffers,
  form,
  setForm,
  offer,
  setFormBaseline,
}: Deps) {
  // Cashback tracking period: the "Purchase → Tracking → Confirm" steps
  // customers see. Auto mirrors partner validation terms (Tracking) and payment
  // terms (Confirm); Manual is per-brand.
  const [editingTrackingPeriod, setEditingTrackingPeriod] = useState(false);
  const [savingTrackingPeriod, setSavingTrackingPeriod] = useState(false);
  const [trackingPeriodSnapshot, setTrackingPeriodSnapshot] = useState<{
    tracking_period_mode: "auto" | "manual";
    tracking_mode: "auto" | "manual";
    confirm_mode: "auto" | "manual";
    tracking_days: number | null;
    confirm_days: number | null;
    flow_type: "three_step" | "two_step";
    tracking_subtitle: string | null;
    confirm_subtitle: string | null;
  } | null>(null);
  const [trackingPeriodSaveError, setTrackingPeriodSaveError] = useState<
    string | null
  >(null);

  // One Auto/Manual setting for both windows (owner, 27 Sep 2026). Manual
  // starts from the windows customers see today, so no day box starts empty
  // and a window that followed the partner keeps its number.
  const windowsManual =
    form.tracking_mode === "manual" || form.confirm_mode === "manual";
  const setWindowsMode = (mode: "auto" | "manual") =>
    setForm((prev) => {
      if (mode === "auto") {
        return {
          ...prev,
          tracking_period_mode: "auto",
          tracking_mode: "auto",
          confirm_mode: "auto",
        };
      }
      const shown = resolveTrackingPeriodPreview(
        {
          tracking_period_mode: prev.tracking_period_mode,
          tracking_mode: prev.tracking_mode,
          confirm_mode: prev.confirm_mode,
          tracking_days: prev.tracking_days,
          confirm_days: prev.confirm_days,
          validation_terms: offer?.validation_terms ?? null,
          payment_terms: offer?.payment_terms ?? null,
          flow_type: prev.flow_type,
          tracking_subtitle: prev.tracking_subtitle,
          confirm_subtitle: prev.confirm_subtitle,
        },
        offer?.tracking_period ?? null,
      );
      return {
        ...prev,
        tracking_period_mode: "manual",
        tracking_mode: "manual",
        confirm_mode: "manual",
        tracking_days: shown.tracking_days,
        confirm_days: shown.confirm_days,
      };
    });

  const beginEditTrackingPeriod = () => {
    setTrackingPeriodSnapshot({
      tracking_period_mode: form.tracking_period_mode,
      tracking_mode: form.tracking_mode,
      confirm_mode: form.confirm_mode,
      tracking_days: form.tracking_days,
      confirm_days: form.confirm_days,
      flow_type: form.flow_type,
      tracking_subtitle: form.tracking_subtitle,
      confirm_subtitle: form.confirm_subtitle,
    });
    setTrackingPeriodSaveError(null);
    // An offer saved with only one window pinned reads as Manual: pin both.
    if (form.tracking_mode !== form.confirm_mode) setWindowsMode("manual");
    setEditingTrackingPeriod(true);
  };

  const cancelEditTrackingPeriod = () => {
    if (trackingPeriodSnapshot) {
      setForm((prev) => ({ ...prev, ...trackingPeriodSnapshot }));
    }
    setTrackingPeriodSaveError(null);
    setEditingTrackingPeriod(false);
  };

  const saveTrackingPeriodEdit = async () => {
    if (!form.id) return;
    // One setting for both windows. In two-step flow the single visible
    // window IS confirm, and tracking is mirrored from it below.
    const combined = form.flow_type === "two_step";
    const trackingManual = windowsManual;
    const confirmManual = windowsManual;

    const needs: string[] = [];
    if (
      trackingManual &&
      !combined &&
      !isValidTrackingDayCount(form.tracking_days)
    ) {
      needs.push("the tracking window");
    }
    if (confirmManual && !isValidTrackingDayCount(form.confirm_days)) {
      needs.push(combined ? "the combined window" : "the confirm window");
    }
    if (needs.length > 0) {
      setTrackingPeriodSaveError(
        `Enter a whole number of days between ${MIN_TRACKING_PERIOD_DAYS} and ${MAX_TRACKING_PERIOD_DAYS} for ${[...new Set(needs)].join(" and ")}.`,
      );
      return;
    }
    // Two-step mirrors the combined value into the hidden tracking field so both
    // API day-count invariants stay satisfied.
    const manualDays =
      trackingManual || confirmManual
        ? resolveManualTrackingPeriodDays({
            flow_type: form.flow_type,
            tracking_days: trackingManual
              ? form.tracking_days
              : (form.tracking_days ?? form.confirm_days),
            confirm_days: confirmManual
              ? form.confirm_days
              : (form.confirm_days ?? form.tracking_days),
          })
        : null;
    setSavingTrackingPeriod(true);
    setTrackingPeriodSaveError(null);
    try {
      const fd = new FormData();
      // Legacy switch stays in step: 'manual' when EITHER window is pinned, so an
      // older client or reader that only knows this field is not misled.
      fd.append(
        "tracking_period_mode",
        trackingManual || confirmManual ? "manual" : "auto",
      );
      fd.append("tracking_mode", trackingManual ? "manual" : "auto");
      fd.append("confirm_mode", confirmManual ? "manual" : "auto");
      if (manualDays) {
        // Day counts only travel when a window is pinned; an auto save leaves the
        // stored values untouched server-side (absent key = no change).
        if (trackingManual) {
          fd.append("tracking_days", String(manualDays.tracking_days));
        }
        if (confirmManual) {
          fd.append("confirm_days", String(manualDays.confirm_days));
        }
      }
      // Flow + subtitles always travel: an empty subtitle is an explicit
      // clear back to the default caption (coerceOptionalText semantics).
      fd.append("flow_type", form.flow_type);
      fd.append("tracking_subtitle", form.tracking_subtitle ?? "");
      fd.append("confirm_subtitle", form.confirm_subtitle ?? "");
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          tracking_period_mode: windowsManual ? "manual" : "auto",
          tracking_mode: windowsManual ? "manual" : "auto",
          confirm_mode: windowsManual ? "manual" : "auto",
          tracking_days: manualDays?.tracking_days ?? form.tracking_days,
          confirm_days: manualDays?.confirm_days ?? form.confirm_days,
          flow_type: form.flow_type,
          tracking_subtitle: form.tracking_subtitle,
          confirm_subtitle: form.confirm_subtitle,
        },
      }));
      if (manualDays) {
        setForm((prev) => ({
          ...prev,
          tracking_days: manualDays.tracking_days,
          confirm_days: manualDays.confirm_days,
        }));
      }
      setEditingTrackingPeriod(false);
      fetchOffers();
      toast.success("Tracking period updated successfully");
    } catch (err) {
      devError("Failed to update tracking period:", err);
      setTrackingPeriodSaveError(
        "Could not update tracking period. Please try again.",
      );
    } finally {
      setSavingTrackingPeriod(false);
    }
  };

  return {
    editingTrackingPeriod,
    setEditingTrackingPeriod,
    savingTrackingPeriod,
    setSavingTrackingPeriod,
    trackingPeriodSnapshot,
    setTrackingPeriodSnapshot,
    trackingPeriodSaveError,
    setTrackingPeriodSaveError,
    windowsManual,
    setWindowsMode,
    beginEditTrackingPeriod,
    cancelEditTrackingPeriod,
    saveTrackingPeriodEdit,
  };
}
