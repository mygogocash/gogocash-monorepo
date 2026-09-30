import SecondaryButton from "../../ui/button/SecondaryButton";
import { formatPartnerRatesMinMax } from "@/lib/offerDeeplink";
import MintabilityBadge from "../MintabilityBadge";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  formatPartnerMaxCap,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import { TrackingEditFields } from "./TrackingEditFields";
import { TrackingSummary } from "./TrackingSummary";
import type { OfferFormModel } from "./useOfferForm";

/** Partner & tracking link card: partner rates, affiliate network and tracking URL. */
export function TrackingSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    pageLayout,
    offer,
    editingTracking,
    savingTracking,
    trackingSaveError,
    beginEditTracking,
    cancelEditTracking,
    saveTrackingEdit,
  } = model;
  return (
    <div
      id="offer-section-tracking"
      className={sectionSurface(
        `relative rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
      )}
    >
      {/* Section actions — pinned top-right, out of normal flow (ignores auto layout) */}
      <div className="absolute top-4 right-4 z-10 sm:top-5 sm:right-5">
        {!editingTracking ? (
          canEdit ? (
            <SecondaryButton onClick={beginEditTracking} disabled={!offer}>
              Edit
            </SecondaryButton>
          ) : null
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={cancelEditTracking}
              disabled={savingTracking}
              className={CANCEL_ACTION_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void saveTrackingEdit()}
              disabled={savingTracking}
              className={SAVE_ACTION_CLASS}
            >
              {savingTracking ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </div>
      <div>
        <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
          Info from partner
        </h4>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
          Choose network and advertiser, then set the brand-level affiliate
          tracking URL. The GoGoCash app link regenerates from partner data on
          save. Product types only change cashback rates — not tracking URLs.
        </p>
      </div>
      {/*
        Sits directly under this card's heading, above the partner fields,
        because this card is exactly what makes an unmintable brand look
        correctly configured: the partner display fields are populated even
        when the row belongs to no partner network at all.
      */}
      <div className="mt-3">
        <MintabilityBadge mintability={offer?.mintability} />
      </div>
      {trackingSaveError && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {trackingSaveError}
        </p>
      )}
      {/* Commission info from partner — read-only partner/network feed (moved from the tags card) */}
      <div className="mt-5 border-y border-gray-200 py-5 dark:border-gray-800">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
          Commission info from partner
        </h4>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          Structured terms as supplied by the partner or affiliate network. This
          does not change when you edit “Commission (%)” or “Max cap” above —
          partner max cap is separate and read-only here.
        </p>
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Tracking model
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {offer?.commission_tracking?.trim()
                ? offer.commission_tracking
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Min / Max
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {formatPartnerRatesMinMax(offer)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Max cap (partner)
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {formatPartnerMaxCap(offer)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Currency (partner)
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {offer?.currency?.trim() ? offer.currency : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Validation terms
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {typeof offer?.validation_terms === "number"
                ? `${offer.validation_terms} days`
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Payment terms
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {typeof offer?.payment_terms === "number"
                ? `${offer.payment_terms} days`
                : "—"}
            </dd>
          </div>
        </dl>
        {Array.isArray(offer?.special_commissions) &&
        offer.special_commissions.length > 0 ? (
          <p className="mt-3 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-700 dark:text-gray-300">
              Special commissions:{" "}
            </span>
            {offer.special_commissions.length} tier(s) — see partner portal for
            full rules.
          </p>
        ) : null}
      </div>

      {editingTracking ? (
        <TrackingEditFields model={model} />
      ) : (
        <TrackingSummary model={model} />
      )}
    </div>
  );
}
