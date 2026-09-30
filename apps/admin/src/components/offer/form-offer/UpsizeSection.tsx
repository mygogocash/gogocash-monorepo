import SecondaryButton from "../../ui/button/SecondaryButton";
import PrimaryButton from "../../ui/button/PrimaryButton";
import ProductTypeTable from "../ProductTypeTable";
import Switch from "../../form/switch/Switch";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
  COMMISSION_MODE_TOGGLE_ACTIVE,
  COMMISSION_MODE_TOGGLE_INACTIVE,
  CASHBACK_READONLY_VALUE,
  formatUpsizePeriod,
} from "./formOfferUi";
import { UpsizePeriodFields } from "./UpsizePeriodFields";
import { UpsizeLineEditor } from "./UpsizeLineEditor";
import { UpsizeRateFields } from "./UpsizeRateFields";
import type { OfferFormModel } from "./useOfferForm";

/** Upsize event card: launch toggle, promo window and upsize rates, with its own Edit / Save. */
export function UpsizeSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    form,
    setForm,
    isLoading,
    pageLayout,
    offer,
    upsizeLaunched,
    setUpsizeLaunched,
    editingUpsize,
    savingUpsize,
    upsizeSaveError,
    upsizeEditKey,
    beginEditUpsize,
    cancelEditUpsize,
    saveUpsizeEdit,
    upsizeDirty,
    upsizeSavedReadOnly,
    upsizeDraft,
    editingUpsizeIndex,
    cancelUpsizeDraft,
    addUpsizeDraft,
    editUpsizeRow,
    deleteUpsizeRow,
    reorderUpsizeRow,
  } = model;
  return (
    <section
      id="offer-section-upsize"
      className={sectionSurface(
        `border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 relative rounded-xl border border-dashed p-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
        "tinted",
      )}
    >
      {/* Section actions — Edit unlocks; Save persists via PATCH (#471). */}
      <div className="absolute top-4 right-4 z-10">
        {!editingUpsize ? (
          canEdit ? (
            <SecondaryButton onClick={beginEditUpsize} disabled={!offer}>
              Edit
            </SecondaryButton>
          ) : null
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={cancelEditUpsize}
              disabled={savingUpsize}
              className={CANCEL_ACTION_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void saveUpsizeEdit()}
              disabled={savingUpsize || !upsizeDirty}
              className={SAVE_ACTION_CLASS}
            >
              {savingUpsize
                ? "Saving…"
                : upsizeDirty
                  ? "Save changes"
                  : "No changes"}
            </button>
          </div>
        )}
      </div>
      <fieldset
        key={upsizeEditKey}
        disabled={!editingUpsize || isLoading || savingUpsize}
        className="min-w-0"
      >
        <div>
          <div className="space-y-5">
            <div className="space-y-2">
              <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                Upsize event
              </h4>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Special-period promotion — temporarily overrides the default
                cashback above with a higher commission and max cap for a set
                window.
              </p>
              {upsizeSaveError ? (
                <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                  {upsizeSaveError}
                </p>
              ) : null}
              {/* #468 — saved read-only: only the added lines / rate summary */}
              {upsizeSavedReadOnly ? (
                !form.upsize_all_product_types ? (
                  <div className="mt-3">
                    <ProductTypeTable
                      title="Added upsize lines"
                      rows={form.upsize_product_types ?? []}
                      editingIndex={null}
                      disabled
                      onReorder={() => undefined}
                      onEdit={() => undefined}
                      onDelete={() => undefined}
                    />
                  </div>
                ) : (
                  <div className="mt-3 space-y-2 rounded-xl border border-gray-300 bg-white/70 p-4 dark:border-gray-600 dark:bg-white/[0.03]">
                    <p className={CASHBACK_READONLY_VALUE}>
                      Upsize commission:{" "}
                      {form.upsize_special_commission != null
                        ? `${form.upsize_special_commission}%`
                        : "—"}
                    </p>
                    <p className={CASHBACK_READONLY_VALUE}>
                      Max cap:{" "}
                      {form.upsize_max_cap != null ? form.upsize_max_cap : "—"}
                    </p>
                    <p className={CASHBACK_READONLY_VALUE}>
                      Period:{" "}
                      {formatUpsizePeriod(
                        form.upsize_start_date,
                        form.upsize_start_time,
                        form.upsize_end_date,
                        form.upsize_end_time,
                      )}
                    </p>
                  </div>
                )
              ) : (
                <>
                  <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-14">
                    <PrimaryButton
                      variant={upsizeLaunched ? "blue" : "default"}
                      onClick={() => {
                        const next = !upsizeLaunched;
                        setUpsizeLaunched(next);
                        if (next)
                          setForm((prev) => ({
                            ...prev,
                            upsize_all_product_types: true,
                          }));
                      }}
                    >
                      Launch Upsize Event
                    </PrimaryButton>
                    {upsizeLaunched ? (
                      <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                        <Switch
                          key={`${form.id}-upsize-all-product-types`}
                          label=""
                          onChange={(e) =>
                            setForm({
                              ...form,
                              upsize_all_product_types: e,
                            })
                          }
                          defaultChecked={form.upsize_all_product_types}
                          disabled={isLoading || !editingUpsize}
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                            All product types
                          </p>
                          <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                            Apply this upsize to all products with one rate.
                            Turn off to set per-product-type upsize lines.
                          </p>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  {upsizeLaunched ? (
                    <>
                      <UpsizePeriodFields model={model} />
                      <div className="mt-3 flex flex-col gap-4 rounded-xl border border-gray-300 bg-gray-50/50 p-4 dark:border-gray-600 dark:bg-white/[0.02]">
                        {!form.upsize_all_product_types ? (
                          <UpsizeLineEditor model={model} />
                        ) : null}
                        {form.upsize_all_product_types ? (
                          <UpsizeRateFields model={model} />
                        ) : null}
                        {!form.upsize_all_product_types ? (
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={cancelUpsizeDraft}
                              disabled={isLoading}
                              className={`${COMMISSION_MODE_TOGGLE_INACTIVE} touch-manipulation`}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={addUpsizeDraft}
                              disabled={isLoading || !upsizeDraft.name.trim()}
                              className={`${COMMISSION_MODE_TOGGLE_ACTIVE} touch-manipulation`}
                            >
                              {editingUpsizeIndex !== null ? "Update" : "Add"}
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {!form.upsize_all_product_types ? (
                        <ProductTypeTable
                          title="Added upsize lines"
                          rows={form.upsize_product_types ?? []}
                          editingIndex={editingUpsizeIndex}
                          disabled={isLoading}
                          onReorder={reorderUpsizeRow}
                          onEdit={editUpsizeRow}
                          onDelete={deleteUpsizeRow}
                        />
                      ) : null}
                    </>
                  ) : null}
                </>
              )}
            </div>
          </div>
        </div>
      </fieldset>
    </section>
  );
}
