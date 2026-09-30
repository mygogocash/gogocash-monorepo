import SecondaryButton from "../../ui/button/SecondaryButton";
import Switch from "../../form/switch/Switch";
import {
  formatTrackingDays,
  resolveTrackingPeriodPreview,
} from "@/lib/offerTrackingPeriod";
import { TrackingPeriodManualEditor } from "../TrackingPeriodManualEditor";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Cashback tracking period (Purchase, Tracking, Confirm) with its own Edit / Save. */
export function TrackingPeriodSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    form,
    setForm,
    pageLayout,
    offer,
    editingTrackingPeriod,
    savingTrackingPeriod,
    trackingPeriodSaveError,
    windowsManual,
    setWindowsMode,
    beginEditTrackingPeriod,
    cancelEditTrackingPeriod,
    saveTrackingPeriodEdit,
  } = model;
  return (
    <div
      id="offer-section-tracking-period"
      className={sectionSurface(
        `relative rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
      )}
    >
      <div className="absolute top-4 right-4 z-10 sm:top-5 sm:right-5">
        {!editingTrackingPeriod ? (
          canEdit ? (
            <SecondaryButton
              onClick={beginEditTrackingPeriod}
              disabled={!offer}
            >
              Edit
            </SecondaryButton>
          ) : null
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={cancelEditTrackingPeriod}
              disabled={savingTrackingPeriod}
              className={CANCEL_ACTION_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void saveTrackingPeriodEdit()}
              disabled={savingTrackingPeriod}
              className={SAVE_ACTION_CLASS}
            >
              {savingTrackingPeriod ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </div>
      <div>
        <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
          Cashback tracking period
        </h4>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
          The Purchase → Tracking → Confirm steps customers see on this
          brand&apos;s shop page.{" "}
          <span className="font-medium text-gray-700 dark:text-gray-300">
            Auto
          </span>{" "}
          mirrors the affiliate partner&apos;s validation terms (Tracking) and
          payment terms (Confirm);{" "}
          <span className="font-medium text-gray-700 dark:text-gray-300">
            Manual
          </span>{" "}
          sets the windows for this brand.
        </p>
      </div>
      {trackingPeriodSaveError && (
        <p className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {trackingPeriodSaveError}
        </p>
      )}
      {(() => {
        const preview = resolveTrackingPeriodPreview(
          {
            tracking_period_mode: form.tracking_period_mode,
            tracking_mode: form.tracking_mode,
            confirm_mode: form.confirm_mode,
            tracking_days: form.tracking_days,
            confirm_days: form.confirm_days,
            validation_terms: offer?.validation_terms ?? null,
            // Drives the Confirm window. Omitting it was the bug: the
            // resolver and mirror both read payment_terms, but this call
            // site never passed it, so Confirm silently showed the 30-day
            // default while the partner block right above read 60.
            payment_terms: offer?.payment_terms ?? null,
            flow_type: form.flow_type,
            tracking_subtitle: form.tracking_subtitle,
            confirm_subtitle: form.confirm_subtitle,
          },
          offer?.tracking_period ?? null,
        );
        const sourceLabel =
          preview.source === "manual"
            ? "Manual — set for this brand"
            : preview.source === "partner"
              ? "Auto — from partner validation and payment terms"
              : "Auto — platform default (no partner terms on file)";
        return (
          <>
            <dl className="mt-4 grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Purchase
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  with GoGoCash
                </dd>
              </div>
              {preview.flow_type === "two_step" ? (
                <div>
                  <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Tracking and confirm
                  </dt>
                  <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                    {formatTrackingDays(preview.confirm_days)}
                  </dd>
                  <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                    {preview.confirm_subtitle}
                  </dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                      Tracking
                    </dt>
                    <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                      {formatTrackingDays(preview.tracking_days)}
                    </dd>
                    <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {preview.tracking_subtitle}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                      Confirm
                    </dt>
                    <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                      {formatTrackingDays(preview.confirm_days)}
                    </dd>
                    <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {preview.confirm_subtitle}
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              {sourceLabel} · Partner reference:{" "}
              {typeof offer?.validation_terms === "number" &&
              offer.validation_terms > 0
                ? `validation ${offer.validation_terms} days`
                : "validation —"}
              {typeof offer?.payment_terms === "number" &&
              offer.payment_terms > 0
                ? `, payment ${offer.payment_terms} days`
                : ""}
            </p>
          </>
        );
      })()}
      {editingTrackingPeriod && (
        <div className="mt-4 space-y-4 border-t border-gray-200 pt-4 dark:border-gray-800">
          {/* One setting for both windows (owner, 27 Sep 2026). Auto
              mirrors the partner (Tracking <- validation terms, Confirm <-
              payment terms); Manual sets both for this brand. */}
          <div>
            <p className="mb-1.5 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Tracking and confirm windows
            </p>
            <div className="flex flex-wrap gap-4">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <input
                  type="radio"
                  name="tracking_windows_mode"
                  className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                  checked={!windowsManual}
                  onChange={() => setWindowsMode("auto")}
                />
                Auto — partner validation and payment terms
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <input
                  type="radio"
                  name="tracking_windows_mode"
                  className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                  checked={windowsManual}
                  onChange={() => setWindowsMode("manual")}
                />
                Manual — set both for this brand
              </label>
            </div>
          </div>
          <Switch
            label="Combined 2-step flow (Tracking and confirm)"
            checked={form.flow_type === "two_step"}
            onChange={(checked) =>
              setForm((prev) => ({
                ...prev,
                flow_type: checked ? "two_step" : "three_step",
              }))
            }
          />
          <TrackingPeriodManualEditor
            trackingMode={windowsManual ? "manual" : "auto"}
            confirmMode={windowsManual ? "manual" : "auto"}
            flowType={form.flow_type}
            trackingDays={form.tracking_days}
            confirmDays={form.confirm_days}
            trackingSubtitle={form.tracking_subtitle}
            confirmSubtitle={form.confirm_subtitle}
            onTrackingDaysChange={(tracking_days) =>
              setForm((prev) => ({ ...prev, tracking_days }))
            }
            onConfirmDaysChange={(confirm_days) =>
              setForm((prev) => ({ ...prev, confirm_days }))
            }
            onTrackingSubtitleChange={(tracking_subtitle) =>
              setForm((prev) => ({ ...prev, tracking_subtitle }))
            }
            onConfirmSubtitleChange={(confirm_subtitle) =>
              setForm((prev) => ({ ...prev, confirm_subtitle }))
            }
          />
        </div>
      )}
    </div>
  );
}
