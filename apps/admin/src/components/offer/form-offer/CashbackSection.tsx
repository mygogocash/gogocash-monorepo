import SecondaryButton from "../../ui/button/SecondaryButton";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import { CashbackRateFields } from "./CashbackRateFields";
import { ProductTypesPanel } from "./ProductTypesPanel";
import type { OfferFormModel } from "./useOfferForm";

/** Cashback Management card: commission, max cap, competitor rates and product types. */
export function CashbackSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    form,
    isLoading,
    pageLayout,
    feePercent,
    feeIsFallback,
    offer,
    editingCashback,
    savingCashback,
    cashbackSaveError,
    cashbackEditKey,
    beginEditCashback,
    cancelEditCashback,
    saveCashbackEdit,
    cashbackDirty,
  } = model;
  return (
    <div
      id="offer-section-merch"
      className={sectionSurface(
        `border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 rounded-xl border border-dashed p-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
        "tinted",
      )}
    >
      <section
        id="offer-section-cashback"
        className={`relative space-y-8 ${OFFER_FORM_SECTION_SCROLL_CLASS}`}
      >
        {/* Section actions — pinned top-right; Edit unlocks the fields,
        Save PATCHes cashback to the API, Cancel reverts. */}
        <div className="absolute top-0 right-0 z-10">
          {!editingCashback ? (
            canEdit ? (
              <SecondaryButton onClick={beginEditCashback} disabled={!offer}>
                Edit
              </SecondaryButton>
            ) : null
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={cancelEditCashback}
                disabled={savingCashback}
                className={CANCEL_ACTION_CLASS}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void saveCashbackEdit()}
                disabled={savingCashback || !cashbackDirty}
                className={SAVE_ACTION_CLASS}
              >
                {savingCashback
                  ? "Saving…"
                  : cashbackDirty
                    ? "Save changes"
                    : "No changes"}
              </button>
            </div>
          )}
        </div>
        {cashbackSaveError ? (
          <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            {cashbackSaveError}
          </p>
        ) : null}
        {feeIsFallback ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            Fee Structure rate unavailable — using the {feePercent}% default
            until it loads.
          </p>
        ) : null}
        <fieldset
          key={cashbackEditKey}
          disabled={!editingCashback || isLoading}
          className="min-w-0 space-y-8"
        >
          {/* Cashback management fields — grouped for easier selection */}
          <div className="space-y-2">
            <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Cashback Management
            </h4>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              The default cashback for this offer (commission %, product-type
              lines, and max cap). Run a special-period promotion under{" "}
              <span className="font-medium text-gray-700 dark:text-gray-300">
                Upsize event
              </span>
              .
            </p>

            <CashbackRateFields model={model} />
          </div>

          {/* Product Type — hidden while "All product types" is on (one rate/link for all lines) */}
          {!form.all_product_types && <ProductTypesPanel model={model} />}
        </fieldset>
      </section>
    </div>
  );
}
