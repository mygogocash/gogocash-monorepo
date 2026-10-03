import Input from "../../form/input/InputField";
import Switch from "../../form/switch/Switch";
import {
  cashMemberAmountHint,
  cashMemberAmountLabel,
  netCommissionFromRaw,
} from "@/lib/productTypeCommission";
import {
  COMMISSION_MODE_TOGGLE_ACTIVE,
  COMMISSION_MODE_TOGGLE_INACTIVE,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Per-product upsize line draft editor. */
export function UpsizeLineEditor({ model }: { model: OfferFormModel }) {
  const {
    form,
    isLoading,
    feePercent,
    upsizeProductTypeNameOptions,
    upsizeDraft,
    updateUpsizeDraft,
    productTypeDescByName,
  } = model;
  return (
    <>
      <ul className="space-y-4">
        {[upsizeDraft].map((row, i) => {
          const baseId = `offer-upsize-draft-${form.id || "new"}-${i}`;
          return (
            <li
              key={i}
              className="flex flex-col gap-4 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-gray-200 [&:not(:first-child)]:pt-4 dark:[&:not(:first-child)]:border-gray-700"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  Insert :
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateUpsizeDraft({
                      is_tagline: false,
                    })
                  }
                  disabled={isLoading}
                  aria-pressed={!row.is_tagline}
                  className={`${
                    !row.is_tagline
                      ? COMMISSION_MODE_TOGGLE_ACTIVE
                      : COMMISSION_MODE_TOGGLE_INACTIVE
                  } touch-manipulation`}
                >
                  Product type
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateUpsizeDraft({
                      is_tagline: true,
                    })
                  }
                  disabled={isLoading}
                  aria-pressed={!!row.is_tagline}
                  className={`${
                    row.is_tagline
                      ? COMMISSION_MODE_TOGGLE_ACTIVE
                      : COMMISSION_MODE_TOGGLE_INACTIVE
                  } touch-manipulation`}
                >
                  Tagline
                </button>
              </div>
              {row.is_tagline ? (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor={`${baseId}-tagline`}
                      className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      Tagline (group heading)
                    </label>
                    <Input
                      id={`${baseId}-tagline`}
                      type="text"
                      placeholder="e.g. Cashback list that excludes China & Japan"
                      ariaLabel="Upsize tagline group heading"
                      value={row.name}
                      onChange={(e) =>
                        updateUpsizeDraft({
                          name: e.target.value,
                        })
                      }
                      disabled={isLoading}
                      autoComplete="off"
                      className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={`${baseId}-name`}
                        className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        Product type name
                      </label>
                      <select
                        id={`${baseId}-name`}
                        className="shadow-theme-xs min-h-11 w-full min-w-0 touch-manipulation rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 sm:text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                        value={row.is_others ? "__others__" : row.name}
                        onChange={(e) =>
                          e.target.value === "__others__"
                            ? updateUpsizeDraft({
                                is_others: true,
                                name: "",
                                // No product type to supply a
                                // default description → force Re-write.
                                description_rewrite: true,
                              })
                            : updateUpsizeDraft({
                                is_others: false,
                                name: e.target.value,
                                description_rewrite: false,
                                description: "",
                              })
                        }
                        disabled={isLoading}
                      >
                        <option value="">Select product type…</option>
                        {upsizeProductTypeNameOptions.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                        {!row.is_others &&
                        row.name.trim() &&
                        !upsizeProductTypeNameOptions.includes(
                          row.name.trim(),
                        ) ? (
                          <option value={row.name.trim()}>
                            {row.name.trim()} (saved — add under Product Type to
                            pick)
                          </option>
                        ) : null}
                        <option value="__others__">Others (custom)</option>
                      </select>
                      {!row.is_others &&
                      upsizeProductTypeNameOptions.length === 0 ? (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                          Add named lines under{" "}
                          <span className="font-medium">
                            Brand Info → Product Type
                          </span>{" "}
                          first, or turn off{" "}
                          <span className="font-medium">all product types</span>{" "}
                          if those rows are hidden.
                        </p>
                      ) : null}
                      {row.is_others ? (
                        <Input
                          type="text"
                          placeholder="e.g. Electronics"
                          ariaLabel="Custom product type name"
                          value={row.name}
                          onChange={(e) =>
                            updateUpsizeDraft({
                              name: e.target.value,
                            })
                          }
                          disabled={isLoading}
                          autoComplete="off"
                          className="mt-2 min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                      ) : null}
                    </div>
                  </div>
                  <div>
                    {/* #467 — off-by-default switch; hide input until on */}
                    <div className="mb-1.5 flex flex-wrap items-center gap-3">
                      <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                        Product description
                      </span>
                      <Switch
                        label=""
                        ariaLabel="Rewrite product description"
                        checked={!!row.description_rewrite || !!row.is_others}
                        onChange={(on) =>
                          updateUpsizeDraft({
                            description_rewrite: on,
                            description: on
                              ? row.description?.trim()
                                ? row.description
                                : (productTypeDescByName.get(row.name.trim()) ??
                                  "")
                              : "",
                          })
                        }
                        disabled={isLoading || !!row.is_others}
                      />
                    </div>
                    {row.description_rewrite || row.is_others ? (
                      <Input
                        type="text"
                        placeholder="Re-write the description for this promo"
                        ariaLabel={`Re-written description for ${row.name.trim()}`}
                        value={row.description ?? ""}
                        onChange={(e) =>
                          updateUpsizeDraft({
                            description: e.target.value,
                          })
                        }
                        disabled={isLoading}
                        autoComplete="off"
                        className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                      />
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-6">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                        Pay in :
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateUpsizeDraft({
                            pay_in: "cashback",
                          })
                        }
                        disabled={isLoading}
                        aria-pressed={(row.pay_in ?? "cashback") === "cashback"}
                        className={`${
                          (row.pay_in ?? "cashback") === "cashback"
                            ? COMMISSION_MODE_TOGGLE_ACTIVE
                            : COMMISSION_MODE_TOGGLE_INACTIVE
                        } touch-manipulation`}
                      >
                        Cashback %
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateUpsizeDraft({
                            pay_in: "cash",
                          })
                        }
                        disabled={isLoading}
                        aria-pressed={row.pay_in === "cash"}
                        className={`${
                          row.pay_in === "cash"
                            ? COMMISSION_MODE_TOGGLE_ACTIVE
                            : COMMISSION_MODE_TOGGLE_INACTIVE
                        } touch-manipulation`}
                      >
                        Cash
                      </button>
                    </div>
                    <div className="flex flex-1 items-center gap-3">
                      {(row.pay_in ?? "cashback") === "cashback" ? (
                        <>
                          <div className="min-w-0 flex-1">
                            <Input
                              type="text"
                              placeholder="Raw %"
                              ariaLabel={`Raw % for ${row.name.trim()}`}
                              value={row.commission_raw ?? ""}
                              onChange={(e) =>
                                updateUpsizeDraft({
                                  commission_raw: e.target.value,
                                  commission_info: netCommissionFromRaw(
                                    e.target.value,
                                    feePercent,
                                  ),
                                })
                              }
                              disabled={isLoading}
                              autoComplete="off"
                              className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <Input
                              type="text"
                              placeholder={`% after ${feePercent}% fee`}
                              ariaLabel={`% after ${feePercent}% fee for ${row.name.trim()}`}
                              value={netCommissionFromRaw(
                                row.commission_raw ?? "",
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
                              type="text"
                              placeholder={cashMemberAmountLabel(feePercent)}
                              ariaLabel={`${cashMemberAmountLabel(feePercent)} for ${row.name.trim()}`}
                              title={cashMemberAmountHint(feePercent)}
                              value={row.amount ?? ""}
                              onChange={(e) =>
                                updateUpsizeDraft({
                                  amount:
                                    e.target.value === ""
                                      ? null
                                      : Number(e.target.value),
                                })
                              }
                              disabled={isLoading}
                              autoComplete="off"
                              className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <select
                              value={row.currency ?? "THB"}
                              onChange={(e) =>
                                updateUpsizeDraft({
                                  currency: e.target.value,
                                })
                              }
                              disabled={isLoading}
                              aria-label={`Currency for ${row.name.trim()}`}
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
                </>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
