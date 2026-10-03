import Input from "../../form/input/InputField";
import ProductTypeTable from "../ProductTypeTable";
import {
  cashMemberAmountHint,
  cashMemberAmountLabel,
  netCommissionFromRaw,
} from "@/lib/productTypeCommission";
import {
  OFFER_FORM_SECTION_SCROLL_CLASS,
  COMMISSION_MODE_TOGGLE_ACTIVE,
  COMMISSION_MODE_TOGGLE_INACTIVE,
  SUPPORT_BUTTON_DEFAULT_CLASS,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Blue (brand-filled) Support button — for the product-type "Add" action. */
const SUPPORT_BUTTON_BLUE_CLASS = COMMISSION_MODE_TOGGLE_ACTIVE;

/** Per-product-type cashback lines: draft editor plus the ordered table. */
export function ProductTypesPanel({ model }: { model: OfferFormModel }) {
  const {
    form,
    isLoading,
    feePercent,
    productTypeDraft,
    setProductTypeDraft,
    insertMode,
    setInsertMode,
    editingProductIndex,
    cancelProductTypeDraft,
    addProductTypeDraft,
    editProductTypeRow,
    deleteProductTypeRow,
    reorderProductTypeRow,
    editingCashback,
  } = model;
  return (
    <section
      id="offer-section-product"
      className={`space-y-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`}
    >
      {/* 1. Title · 2. Subtitle · 3. Add (blue outline secondary) */}
      <div className="space-y-0.5">
        <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
          Product Type
        </h4>
        <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
          Set up a product type below, then{" "}
          <span className="font-medium">Add</span> it. Added lines persist with{" "}
          <span className="font-medium">Save changes</span> at the top of this
          section.
        </p>
      </div>
      {editingCashback ? (
        <div className="flex flex-col gap-4 rounded-xl border border-gray-300 bg-white p-4 dark:border-gray-600 dark:bg-gray-900">
          {/* Insert mode: a product type, or a tagline (group heading) */}
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Insert :
            </span>
            <button
              type="button"
              onClick={() => setInsertMode("product")}
              disabled={isLoading || editingProductIndex !== null}
              aria-pressed={insertMode === "product"}
              className={`${
                insertMode === "product"
                  ? COMMISSION_MODE_TOGGLE_ACTIVE
                  : COMMISSION_MODE_TOGGLE_INACTIVE
              } touch-manipulation`}
            >
              Product type
            </button>
            <button
              type="button"
              onClick={() => setInsertMode("tagline")}
              disabled={isLoading || editingProductIndex !== null}
              aria-pressed={insertMode === "tagline"}
              className={`${
                insertMode === "tagline"
                  ? COMMISSION_MODE_TOGGLE_ACTIVE
                  : COMMISSION_MODE_TOGGLE_INACTIVE
              } touch-manipulation`}
            >
              Tagline
            </button>
          </div>
          {insertMode === "product" ? (
            <>
              {/* 1st line: product type name (full width) */}
              <div>
                <label
                  htmlFor="offer-pt-draft-name"
                  className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  Product type name
                </label>
                <Input
                  id="offer-pt-draft-name"
                  type="text"
                  placeholder="e.g. Electronics"
                  value={productTypeDraft.name}
                  onChange={(e) =>
                    setProductTypeDraft((d) => ({
                      ...d,
                      name: e.target.value,
                    }))
                  }
                  disabled={isLoading}
                  autoComplete="off"
                  className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="offer-pt-draft-description"
                  className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  Product description
                </label>
                <Input
                  id="offer-pt-draft-description"
                  type="text"
                  placeholder="e.g. Phones, laptops & accessories"
                  value={productTypeDraft.description}
                  onChange={(e) =>
                    setProductTypeDraft((d) => ({
                      ...d,
                      description: e.target.value,
                    }))
                  }
                  disabled={isLoading}
                  autoComplete="off"
                  className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                />
              </div>

              {/* 2nd line: "Pay in :" toggle group + inputs group (24px between the two groups) */}
              <div className="flex flex-wrap items-center gap-6">
                {/* Pay-in toggle group — wrapped for selection (no visual change) */}
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Pay in :
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setProductTypeDraft((d) => ({
                        ...d,
                        pay_in: "cashback",
                      }))
                    }
                    disabled={isLoading}
                    aria-pressed={productTypeDraft.pay_in === "cashback"}
                    className={`${
                      productTypeDraft.pay_in === "cashback"
                        ? COMMISSION_MODE_TOGGLE_ACTIVE
                        : COMMISSION_MODE_TOGGLE_INACTIVE
                    } touch-manipulation`}
                  >
                    Cashback %
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setProductTypeDraft((d) => ({
                        ...d,
                        pay_in: "cash",
                      }))
                    }
                    disabled={isLoading}
                    aria-pressed={productTypeDraft.pay_in === "cash"}
                    className={`${
                      productTypeDraft.pay_in === "cash"
                        ? COMMISSION_MODE_TOGGLE_ACTIVE
                        : COMMISSION_MODE_TOGGLE_INACTIVE
                    } touch-manipulation`}
                  >
                    Cash
                  </button>
                </div>
                {/* inputs group — fills the leftover row space; the two inputs split it */}
                <div className="flex flex-1 items-center gap-3">
                  {productTypeDraft.pay_in === "cashback" ? (
                    <>
                      <div className="min-w-0 flex-1">
                        <Input
                          id="offer-pt-draft-raw"
                          type="text"
                          placeholder="Raw %"
                          ariaLabel="Raw %"
                          title="Raw %"
                          value={productTypeDraft.commission_raw}
                          onChange={(e) =>
                            setProductTypeDraft((d) => ({
                              ...d,
                              commission_raw: e.target.value,
                            }))
                          }
                          disabled={isLoading}
                          autoComplete="off"
                          className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <Input
                          id="offer-pt-draft-net"
                          type="text"
                          placeholder={`% after ${feePercent}% fee`}
                          ariaLabel={`% after ${feePercent}% fee`}
                          title={`% after ${feePercent}% fee`}
                          value={netCommissionFromRaw(
                            productTypeDraft.commission_raw,
                            feePercent,
                          )}
                          disabled
                          className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <Input
                          id="offer-pt-draft-amount"
                          type="text"
                          placeholder={cashMemberAmountLabel(feePercent)}
                          ariaLabel={cashMemberAmountLabel(feePercent)}
                          title={cashMemberAmountLabel(feePercent)}
                          value={productTypeDraft.amount}
                          onChange={(e) =>
                            setProductTypeDraft((d) => ({
                              ...d,
                              amount: e.target.value,
                            }))
                          }
                          disabled={isLoading}
                          autoComplete="off"
                          className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <select
                          id="offer-pt-draft-currency"
                          value={productTypeDraft.currency}
                          onChange={(e) =>
                            setProductTypeDraft((d) => ({
                              ...d,
                              currency: e.target.value,
                            }))
                          }
                          disabled={isLoading}
                          aria-label="Currency"
                          title="Currency"
                          className="focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-800 focus:ring-3 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                        >
                          <option value="THB">THB</option>
                          <option value="USD">USD</option>
                        </select>
                      </div>
                    </>
                  )}
                </div>
              </div>
              {productTypeDraft.pay_in === "cash" ? (
                <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                  {cashMemberAmountHint(feePercent)}
                </p>
              ) : null}
            </>
          ) : (
            <div>
              <label
                htmlFor="offer-pt-draft-tagline"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Tagline (group heading)
              </label>
              <Input
                id="offer-pt-draft-tagline"
                type="text"
                placeholder="e.g. Cashback list that excludes China & Japan"
                value={productTypeDraft.name}
                onChange={(e) =>
                  setProductTypeDraft((d) => ({
                    ...d,
                    name: e.target.value,
                  }))
                }
                disabled={isLoading}
                autoComplete="off"
                className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
              />
            </div>
          )}

          {/* 3rd line: Cancel / Add|Update (bottom right) */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={cancelProductTypeDraft}
              disabled={isLoading}
              className={`${SUPPORT_BUTTON_DEFAULT_CLASS} touch-manipulation`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={addProductTypeDraft}
              disabled={isLoading || productTypeDraft.name.trim() === ""}
              className={`${SUPPORT_BUTTON_BLUE_CLASS} touch-manipulation`}
            >
              {editingProductIndex !== null
                ? "Update"
                : insertMode === "tagline"
                  ? "Add tagline"
                  : "Add"}
            </button>
          </div>
        </div>
      ) : null}

      <ProductTypeTable
        title="Added product type list"
        rows={form.product_types ?? []}
        editingIndex={editingProductIndex}
        disabled={isLoading}
        onReorder={reorderProductTypeRow}
        onEdit={editProductTypeRow}
        onDelete={deleteProductTypeRow}
      />
    </section>
  );
}
