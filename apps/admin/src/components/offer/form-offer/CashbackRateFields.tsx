import Input from "../../form/input/InputField";
import Switch from "../../form/switch/Switch";
import { formatPartnerRatesMinMax } from "@/lib/offerDeeplink";
import { applyPlatformFee, formatPercentAmount } from "@/lib/commissionFee";
import {
  formatMaxCap,
  isMaxCapDraft,
  MAX_CAP_OFF_COPY,
} from "@/lib/offerMaxCap";
import {
  FieldLabel,
  COMMISSION_MODE_TOGGLE_ACTIVE,
  COMMISSION_MODE_TOGGLE_INACTIVE,
  CASHBACK_READONLY_VALUE,
} from "./formOfferUi";
import { CompetitorRatesField } from "./CompetitorRatesField";
import type { OfferFormModel } from "./useOfferForm";

/** Commission entry (Auto / Manual), Max cap and competitor rates. */
export function CashbackRateFields({ model }: { model: OfferFormModel }) {
  const {
    form,
    setForm,
    isLoading,
    feePercent,
    offer,
    highestRowCashback,
    commissionLockedToRows,
    rowCommissionStore,
    commissionStore,
    setCommissionRaw,
    setCommissionManualText,
    setCommissionRawEdited,
    commissionRawShown,
    commissionManualShown,
    fetchBestCommission,
    syncAutoCommissionFromPartner,
    editingCashback,
    setCashbackSaveError,
    cashbackEditKey,
    setMaxCapSwitch,
    maxCapText,
    setMaxCapText,
    maxCapOn,
    capCurrency,
    savedCommissionNotice,
  } = model;
  return (
    <div className="min-w-0 space-y-[18px]">
      {/* Commission entry — grouped for easier selection */}
      <div>
        <FieldLabel
          label="Commission (%)"
          description={
            form.commission_entry_mode === "auto"
              ? `Loads the best partner rate for this merchant on the selected affiliate network (same as Commission Management), then applies −${feePercent}% for the user-facing %.`
              : `Maximum % offered to users. Enter the value already reduced by ${feePercent}% from the affiliate partner rate.`
          }
        />
        <div className="mb-3 flex min-w-0 items-start gap-3 sm:max-w-md">
          <Switch
            key={`${form.id}-all-product-types`}
            label=""
            ariaLabel="All product types"
            onChange={(e) => {
              // Switching to one rate starts from the rate the
              // rows were showing.
              if (e && rowCommissionStore != null) {
                setCommissionRaw(commissionRawShown);
                setCommissionManualText(commissionManualShown);
                setForm({
                  ...form,
                  all_product_types: e,
                  commission_store: rowCommissionStore,
                });
                return;
              }
              setForm({ ...form, all_product_types: e });
            }}
            defaultChecked={form.all_product_types}
            disabled={isLoading || !editingCashback}
          />
          <div className="min-w-0">
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
              All product types
            </p>
            <p className="text-theme-xs text-gray-500 dark:text-gray-400">
              Use one commission rate and tracking link for all lines. Turn off
              to add per-row names and commission.
            </p>
          </div>
        </div>
        <div className="mb-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setForm((prev) => ({
                ...prev,
                commission_entry_mode: "auto",
              }));
              void syncAutoCommissionFromPartner();
            }}
            disabled={
              isLoading ||
              commissionLockedToRows ||
              fetchBestCommission.isPending
            }
            aria-pressed={form.commission_entry_mode === "auto"}
            className={`${
              form.commission_entry_mode === "auto"
                ? COMMISSION_MODE_TOGGLE_ACTIVE
                : COMMISSION_MODE_TOGGLE_INACTIVE
            } touch-manipulation`}
          >
            {fetchBestCommission.isPending
              ? "Loading partner rate…"
              : `Auto applying with ${feePercent}% fee`}
          </button>
          <button
            type="button"
            onClick={() =>
              setForm((prev) => ({
                ...prev,
                commission_entry_mode: "manual",
              }))
            }
            disabled={isLoading || commissionLockedToRows}
            aria-pressed={form.commission_entry_mode === "manual"}
            className={`${
              form.commission_entry_mode === "manual"
                ? COMMISSION_MODE_TOGGLE_ACTIVE
                : COMMISSION_MODE_TOGGLE_INACTIVE
            } touch-manipulation`}
          >
            Manual
          </button>
        </div>
        <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
          {form.commission_entry_mode === "auto" ? (
            <>
              <div className="min-w-0">
                <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                  Raw %
                </p>
                {editingCashback ? (
                  <Input
                    type="text"
                    name="commission_raw"
                    value={commissionRawShown}
                    onChange={(e) => {
                      const v = e.target.value;
                      setCommissionRawEdited(true);
                      setCommissionRaw(v);
                      const n = Number(v);
                      setForm((prev) => ({
                        ...prev,
                        commission_store:
                          v.trim() === "" || Number.isNaN(n)
                            ? null
                            : applyPlatformFee(n, feePercent),
                      }));
                    }}
                    disabled={isLoading || commissionLockedToRows}
                    placeholder="e.g. 10"
                  />
                ) : (
                  <p className={CASHBACK_READONLY_VALUE}>
                    {commissionRawShown.trim() ? commissionRawShown : "—"}
                  </p>
                )}
              </div>
              <div className="min-w-0">
                <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                  % after {feePercent}% fee
                </p>
                {editingCashback ? (
                  <Input
                    type="text"
                    name="commission_store"
                    value={
                      commissionStore != null
                        ? formatPercentAmount(commissionStore)
                        : ""
                    }
                    disabled
                    placeholder="—"
                  />
                ) : (
                  <p className={CASHBACK_READONLY_VALUE}>
                    {commissionStore != null
                      ? formatPercentAmount(commissionStore)
                      : "—"}
                  </p>
                )}
              </div>
            </>
          ) : (
            <div className="min-w-0">
              {editingCashback ? (
                <Input
                  type="text"
                  inputMode="decimal"
                  name="commission_store"
                  value={commissionManualShown}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.trim() !== "" && !/^\d*\.?\d{0,2}$/.test(v.trim())) {
                      return;
                    }
                    setCommissionManualText(v);
                    if (v.trim() === "" || v.endsWith(".")) {
                      setForm((prev) => ({
                        ...prev,
                        commission_store:
                          v.trim() === "" ? null : prev.commission_store,
                      }));
                      return;
                    }
                    const n = Number(v);
                    setForm((prev) => ({
                      ...prev,
                      commission_store: Number.isFinite(n)
                        ? Number(n.toFixed(2))
                        : null,
                    }));
                  }}
                  disabled={isLoading || commissionLockedToRows}
                  placeholder="e.g. 0.29"
                />
              ) : (
                <p className={CASHBACK_READONLY_VALUE}>
                  {commissionStore != null
                    ? formatPercentAmount(commissionStore)
                    : "—"}
                </p>
              )}
            </div>
          )}
        </div>
        {commissionLockedToRows ? (
          <p className="text-theme-xs mt-1.5 text-gray-500 dark:text-gray-400">
            Auto-filled from the highest product-type cashback
            {highestRowCashback != null ? ` (${highestRowCashback}%)` : ""}.
            {savedCommissionNotice} Turn on “All product types” to set a single
            rate.
          </p>
        ) : null}
      </div>
      <div>
        {editingCashback ? (
          <div className="flex items-start gap-3">
            <Switch
              key={`${form.id}-max-cap-${cashbackEditKey}`}
              label=""
              ariaLabel="Max cap"
              checked={maxCapOn}
              onChange={(on) => {
                setMaxCapSwitch(on);
                setCashbackSaveError(null);
                if (!on) {
                  setMaxCapText("");
                  setForm((prev) => ({ ...prev, max_cap: null }));
                }
              }}
              disabled={isLoading}
            />
            <div className="min-w-0 flex-1">
              <FieldLabel
                label="Max cap"
                description={`The most a customer can earn from one purchase, after the ${feePercent}% fee.`}
              />
              {maxCapOn ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <div className="w-[220px] max-w-full">
                      <Input
                        type="text"
                        inputMode="decimal"
                        name="max_cap"
                        ariaLabel="Max cap amount"
                        value={maxCapText}
                        onChange={(e) => {
                          const v = e.target.value.trim();
                          // Digits and one dot, up to 2 decimals.
                          if (!isMaxCapDraft(v)) return;
                          const n = Number(v);
                          setMaxCapText(v);
                          setCashbackSaveError(null);
                          setForm((prev) => ({
                            ...prev,
                            max_cap: v === "" || !Number.isFinite(n) ? null : n,
                          }));
                        }}
                        disabled={isLoading}
                      />
                    </div>
                    <span className="text-head-sm inline-flex h-11 w-24 items-center rounded-lg border border-gray-300 bg-gray-50 px-3.5 text-gray-600 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-400">
                      {capCurrency}
                    </span>
                  </div>
                  <p className="text-head-sm-desc mt-1.5 text-gray-600 dark:text-gray-400">
                    Currency is the money this shop pays us in: THB, or USD for
                    any other currency. Not editable here.
                  </p>
                </>
              ) : (
                <p className="text-head-sm mt-2 text-gray-600 dark:text-gray-400">
                  {MAX_CAP_OFF_COPY}
                </p>
              )}
            </div>
          </div>
        ) : (
          <>
            <FieldLabel
              label="Max cap"
              description={`The most a customer can earn from one purchase, after the ${feePercent}% fee.`}
            />
            <p className={CASHBACK_READONLY_VALUE}>
              {formatMaxCap(form.max_cap, capCurrency)}
            </p>
          </>
        )}
      </div>
      <CompetitorRatesField model={model} />
      {form.commission_entry_mode === "auto" ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Partner rates on file:{" "}
            <span className="font-medium text-gray-700 dark:text-gray-300">
              {formatPartnerRatesMinMax(offer)}
            </span>
          </p>
        </div>
      ) : null}
    </div>
  );
}
