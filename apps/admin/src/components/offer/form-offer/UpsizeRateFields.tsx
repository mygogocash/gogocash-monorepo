import Input from "../../form/input/InputField";
import { applyPlatformFee } from "@/lib/commissionFee";
import {
  FieldLabel,
  COMMISSION_MODE_TOGGLE_ACTIVE,
  COMMISSION_MODE_TOGGLE_INACTIVE,
  CASHBACK_READONLY_VALUE,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Upsize commission (Auto / Manual) and max cap when it applies to all product types. */
export function UpsizeRateFields({ model }: { model: OfferFormModel }) {
  const {
    form,
    setForm,
    isLoading,
    feePercent,
    upsizeCommissionMode,
    setUpsizeCommissionMode,
    upsizeCommissionRaw,
    setUpsizeCommissionRaw,
    setUpsizeCommissionRawEdited,
    editingUpsize,
  } = model;
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      {form.upsize_all_product_types ? (
        <>
          <div className="sm:col-span-2">
            <FieldLabel
              label="Upsize commission (%)"
              description="Commission during the promo."
            />
            <div className="mb-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setUpsizeCommissionMode("auto")}
                disabled={isLoading}
                aria-pressed={upsizeCommissionMode === "auto"}
                className={`${
                  upsizeCommissionMode === "auto"
                    ? COMMISSION_MODE_TOGGLE_ACTIVE
                    : COMMISSION_MODE_TOGGLE_INACTIVE
                } touch-manipulation`}
              >
                {`Auto applying with ${feePercent}% fee`}
              </button>
              <button
                type="button"
                onClick={() => setUpsizeCommissionMode("manual")}
                disabled={isLoading}
                aria-pressed={upsizeCommissionMode === "manual"}
                className={`${
                  upsizeCommissionMode === "manual"
                    ? COMMISSION_MODE_TOGGLE_ACTIVE
                    : COMMISSION_MODE_TOGGLE_INACTIVE
                } touch-manipulation`}
              >
                Manual
              </button>
            </div>
            <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
              {upsizeCommissionMode === "auto" ? (
                <>
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                      Raw %
                    </p>
                    {editingUpsize ? (
                      <Input
                        type="text"
                        name="upsize_commission_raw"
                        value={upsizeCommissionRaw}
                        onChange={(e) => {
                          const v = e.target.value;
                          setUpsizeCommissionRawEdited(true);
                          setUpsizeCommissionRaw(v);
                          const n = Number(v);
                          setForm((prev) => ({
                            ...prev,
                            upsize_special_commission:
                              v.trim() === "" || Number.isNaN(n)
                                ? null
                                : applyPlatformFee(n, feePercent),
                          }));
                        }}
                        disabled={isLoading}
                      />
                    ) : (
                      <p className={CASHBACK_READONLY_VALUE}>
                        {upsizeCommissionRaw.trim() ? upsizeCommissionRaw : "—"}
                      </p>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                      % after {feePercent}% fee
                    </p>
                    {editingUpsize ? (
                      <Input
                        type="text"
                        name="upsize_special_commission"
                        value={form.upsize_special_commission ?? ""}
                        disabled
                      />
                    ) : (
                      <p className={CASHBACK_READONLY_VALUE}>
                        {form.upsize_special_commission != null
                          ? form.upsize_special_commission
                          : "—"}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div className="min-w-0">
                  {editingUpsize ? (
                    <Input
                      type="text"
                      name="upsize_special_commission"
                      value={form.upsize_special_commission ?? ""}
                      onChange={(e) => {
                        const v = e.target.value;
                        const n = Number(v);
                        setForm((prev) => ({
                          ...prev,
                          upsize_special_commission:
                            v.trim() === "" || !Number.isFinite(n) ? null : n,
                        }));
                      }}
                      disabled={isLoading}
                    />
                  ) : (
                    <p className={CASHBACK_READONLY_VALUE}>
                      {form.upsize_special_commission != null
                        ? form.upsize_special_commission
                        : "—"}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="sm:col-span-2">
            <FieldLabel
              label="Max cap for upsize"
              description={`Maximum cap offered to users during the promo. Enter the value already reduced by ${feePercent}% from the affiliate partner cap.`}
            />
            {editingUpsize ? (
              <Input
                type="number"
                name="upsize_max_cap"
                onChange={(e) =>
                  setForm({
                    ...form,
                    upsize_max_cap:
                      e.target.value === "" ? null : Number(e.target.value),
                  })
                }
                defaultValue={form.upsize_max_cap ?? ""}
                disabled={isLoading}
              />
            ) : (
              <p className={CASHBACK_READONLY_VALUE}>
                {form.upsize_max_cap != null ? form.upsize_max_cap : "—"}
              </p>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
