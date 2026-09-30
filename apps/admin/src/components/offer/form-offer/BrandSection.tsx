import SecondaryButton from "../../ui/button/SecondaryButton";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import { BrandInfoEditFields } from "./BrandInfoEditFields";
import { BrandInfoSummary } from "./BrandInfoSummary";
import { BrandTagsEditor } from "./BrandTagsEditor";
import type { OfferFormModel } from "./useOfferForm";

/** Brand Info (or Programme status on a brand page) with its own Edit / Save. */
export function BrandSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    pageLayout,
    inBrand,
    offer,
    editingBrand,
    savingBrand,
    brandSaveError,
    beginEditBrand,
    cancelEditBrand,
    saveBrandEdit,
    brandDirty,
  } = model;
  return (
    <section
      id="offer-section-brand"
      className={sectionSurface(
        `relative space-y-8 rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
      )}
    >
      {brandSaveError && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {brandSaveError}
        </p>
      )}
      {/* Brand info fields — grouped for easier selection */}
      <div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
            {inBrand ? "Programme status" : "Brand Info"}
          </h4>
          <div className="relative z-20 flex shrink-0 flex-wrap items-center gap-2">
            {!editingBrand ? (
              canEdit ? (
                <SecondaryButton onClick={beginEditBrand} disabled={!offer}>
                  Edit
                </SecondaryButton>
              ) : null
            ) : (
              <>
                <button
                  type="button"
                  onClick={cancelEditBrand}
                  disabled={savingBrand}
                  className={CANCEL_ACTION_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void saveBrandEdit()}
                  disabled={savingBrand || !brandDirty}
                  className={SAVE_ACTION_CLASS}
                >
                  {savingBrand
                    ? "Saving…"
                    : brandDirty
                      ? "Save changes"
                      : "No changes"}
                </button>
              </>
            )}
          </div>
        </div>
        {editingBrand ? (
          <BrandInfoEditFields model={model} />
        ) : (
          <BrandInfoSummary model={model} />
        )}
      </div>

      {editingBrand && !inBrand && <BrandTagsEditor model={model} />}
    </section>
  );
}
