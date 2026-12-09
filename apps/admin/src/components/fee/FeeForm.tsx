"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import type {
  FeeSettingsForm,
  FeeWithdrawRegion,
  GlobalMaxCapMode,
  ResponseFee,
} from "@/types/api";
import Label from "../form/Label";
import Input from "../form/input/InputField";
import NoData from "@/components/common/NoData";
import apiClient from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";
import {
  deriveLegacyWithdrawFields,
  ensureRegionIds,
  legacyRegionsFromResponse,
  normalizeRegionsForSave,
  resolveGlobalWithdrawalDefaults,
  validateGlobalWithdrawalDefaults,
  validateRegionMaxCaps,
  validateWithdrawRegions,
} from "@/lib/feeWithdrawRegions";
import {
  countryCodeToFlagEmoji,
  getFeeCountryCodeSet,
  getFeeCountrySelectOptions,
} from "@/data/feeCountrySelectOptions";
import { COMMON_CURRENCIES, FEE_REGION_PRESETS } from "@/data/feeRegionPresets";
import toast from "react-hot-toast";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { usePermissions } from "@/hooks/usePermissions";
import {
  feeSaveBody,
  hasProcessingDays,
  withdrawProcessingDaysError,
} from "./withdrawProcessingDays";

function isCommonCurrency(code: string): boolean {
  return (COMMON_CURRENCIES as readonly string[]).includes(code.toUpperCase());
}

function parseNum(raw: string): number {
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

function newRegionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `r-${Date.now()}-${cryptoRandomBase36(9)}`;
}

function newRegion(overrides?: Partial<FeeWithdrawRegion>): FeeWithdrawRegion {
  const merged: FeeWithdrawRegion = {
    id: newRegionId(),
    countryCode: "",
    currency: "THB",
    feeWithdraw: 0,
    minimumWithdraw: 0,
    max_cap_mode: "percent",
    max_cap_percent: 0,
    max_cap_amount: 0,
    max_cap_currency: "THB",
    ...overrides,
  };
  const cur = merged.currency.trim().toUpperCase() || "THB";
  return {
    ...merged,
    currency: cur,
    max_cap_currency:
      (merged.max_cap_currency ?? cur).trim().toUpperCase() || cur,
  };
}

const FIELD_SELECT_CLASS =
  "h-11 min-h-11 w-full min-w-0 max-w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 shadow-theme-xs dark:border-gray-600 dark:bg-gray-800 dark:text-white";

function CashbackMaxCapFields({
  row,
  onChange,
}: {
  row: FeeWithdrawRegion;
  onChange: (patch: Partial<FeeWithdrawRegion>) => void;
}) {
  return (
    <section className="rounded-xl border border-dashed border-gray-300 bg-white/80 p-4 sm:p-5 dark:border-gray-600 dark:bg-gray-900/45">
      <h5 className="text-brand-600 dark:text-brand-400 text-xs font-semibold tracking-wide uppercase">
        Cashback max cap for this country
      </h5>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        Optional ceiling for this market. Use a percentage of tracked volume or
        a fixed amount.
      </p>
      <div className="mt-4 flex flex-wrap gap-4">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
          <input
            type="radio"
            name={`region_max_cap_mode_${row.id}`}
            className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-800"
            checked={row.max_cap_mode !== "fixed"}
            onChange={() => onChange({ max_cap_mode: "percent" })}
          />
          Percentage
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
          <input
            type="radio"
            name={`region_max_cap_mode_${row.id}`}
            className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-800"
            checked={row.max_cap_mode === "fixed"}
            onChange={() => onChange({ max_cap_mode: "fixed" })}
          />
          Fixed amount
        </label>
      </div>
      {row.max_cap_mode === "fixed" ? (
        <div className="mt-4 flex max-w-xl flex-col gap-4 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
              Amount
            </p>
            <Input
              type="number"
              placeholder="0.00"
              value={row.max_cap_amount ?? 0}
              min="0"
              onChange={(event) =>
                onChange({ max_cap_amount: parseNum(event.target.value) })
              }
            />
          </div>
          <div className="min-w-0 sm:w-44">
            <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
              Currency
            </p>
            <select
              value={
                isCommonCurrency(row.max_cap_currency ?? "")
                  ? (row.max_cap_currency ?? "THB").toUpperCase()
                  : "__custom__"
              }
              onChange={(event) => {
                const value = event.target.value;
                onChange({
                  max_cap_currency: value === "__custom__" ? "" : value,
                });
              }}
              className={FIELD_SELECT_CLASS}
            >
              {COMMON_CURRENCIES.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
              <option value="__custom__">Other…</option>
            </select>
            {!isCommonCurrency(row.max_cap_currency ?? "") && (
              <input
                type="text"
                maxLength={8}
                value={row.max_cap_currency ?? ""}
                onChange={(event) =>
                  onChange({
                    max_cap_currency: event.target.value.toUpperCase(),
                  })
                }
                placeholder="XXX"
                className="mt-2 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 uppercase dark:border-gray-600 dark:bg-gray-800 dark:text-white"
              />
            )}
          </div>
        </div>
      ) : (
        <div className="mt-4 flex max-w-sm items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              type="number"
              placeholder="0.00"
              value={row.max_cap_percent ?? 0}
              min="0"
              max="100"
              onChange={(event) =>
                onChange({ max_cap_percent: parseNum(event.target.value) })
              }
            />
          </div>
          <span className="flex h-11 min-w-[2.5rem] shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-100 px-2 text-xs font-medium text-gray-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300">
            %
          </span>
        </div>
      )}
    </section>
  );
}

export default function FeeForm() {
  const { canMutateGlobal, canChangeGlobalSetting } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  // #5366 (founder decision, 3 Nov 2026): the referral bonus applies to every
  // country, so only head office changes it; anyone else sees it read only.
  // The API refuses their change too, and accepts the unchanged number the
  // save sends back.
  const mayChangeReferralBonus = canChangeGlobalSetting === true;
  const [forms, setForms] = useState<FeeSettingsForm>({
    system: 0,
    fee_withdraw_usd: 0,
    fee_withdraw_thb: 0,
    minimum_withdraw_thb: 0,
    minimum_withdraw_usd: 0,
    id: "",
    withdraw_regions: [],
    global_max_cap_mode: "percent",
    global_max_cap_percent: 0,
    global_max_cap_amount: 0,
    global_max_cap_currency: "THB",
    global_withdraw_fee: 0,
    global_minimum_withdraw: 0,
    global_withdraw_currency: "THB",
    referral_bonus_percent: 15,
    withdraw_processing_days_min: 3,
    withdraw_processing_days_max: 5,
  });

  const [presetValue, setPresetValue] = useState("");
  /** Row ids where the user chose "enter ISO code manually" (environments without full country list). */
  const [countryManualByRow, setCountryManualByRow] = useState<
    Record<string, boolean>
  >({});
  const [fetching, setFetching] = useState(true);
  const [saving, setSaving] = useState(false);
  /** Baseline snapshot of the loaded form; drives "disable Save until changed". */
  const [initialForms, setInitialForms] = useState<FeeSettingsForm | null>(
    null,
  );

  /**
   * True when the loaded fee carried both processing-time fields. Only then are
   * the inputs shown and the fields sent, so an API that predates them is safe.
   */
  const [processingDaysKnown, setProcessingDaysKnown] = useState(false);

  const feeCountryOptions = useMemo(() => getFeeCountrySelectOptions(), []);
  const feeCountryCodeSet = useMemo(() => getFeeCountryCodeSet(), []);
  const countryNameByCode = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of feeCountryOptions) {
      m.set(o.code, o.name);
    }
    return m;
  }, [feeCountryOptions]);

  const applyFeeResponse = useCallback((res: ResponseFee) => {
    const fromApi = res.withdraw_regions?.length
      ? ensureRegionIds(res.withdraw_regions, legacyRegionsFromResponse(res))
      : legacyRegionsFromResponse(res);
    const legacy = deriveLegacyWithdrawFields(fromApi);
    const withdrawalDefaults = resolveGlobalWithdrawalDefaults(res);
    const capMode: GlobalMaxCapMode =
      res.global_max_cap_mode === "fixed" ? "fixed" : "percent";
    const loaded: FeeSettingsForm = {
      system: res.system,
      fee_withdraw_usd: legacy.fee_withdraw_usd,
      fee_withdraw_thb: legacy.fee_withdraw_thb,
      minimum_withdraw_thb: legacy.minimum_withdraw_thb,
      minimum_withdraw_usd: legacy.minimum_withdraw_usd,
      id: res._id,
      withdraw_regions: fromApi,
      global_max_cap_mode: capMode,
      global_max_cap_percent: res.global_max_cap_percent ?? 0,
      global_max_cap_amount: res.global_max_cap_amount ?? 0,
      global_max_cap_currency: (
        res.global_max_cap_currency ?? "THB"
      ).toUpperCase(),
      global_withdraw_fee: withdrawalDefaults.fee,
      global_minimum_withdraw: withdrawalDefaults.minimum,
      global_withdraw_currency: withdrawalDefaults.currency,
      referral_bonus_percent: res.referral_bonus_percent ?? 15,
      withdraw_processing_days_min: res.withdraw_processing_days_min ?? 3,
      withdraw_processing_days_max: res.withdraw_processing_days_max ?? 5,
    };
    setForms(loaded);
    setProcessingDaysKnown(hasProcessingDays(res));
    // Baseline reflects the LOADED entity so Save stays disabled until edited.
    setInitialForms(structuredClone(loaded));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setFetching(true);
      try {
        const response = await apiClient.getFee();
        if (cancelled) return;
        const res = response?.[0];
        if (!res) {
          toast.error("No fee configuration returned from the server.");
          return;
        }
        applyFeeResponse(res);
      } catch (err) {
        if (!cancelled) {
          devError("Failed to fetch fee settings:", err);
          toast.error(getApiErrorMessage(err, "Failed to load fee settings"));
        }
      } finally {
        if (!cancelled) setFetching(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyFeeResponse]);

  const regions = forms.withdraw_regions ?? [];

  // True once the user edits a field away from the loaded/saved baseline.
  const dirty = initialForms !== null && isDirty(forms, initialForms);

  const updateRegion = (id: string, patch: Partial<FeeWithdrawRegion>) => {
    setForms((f) => {
      const list = f.withdraw_regions ?? [];
      const next = list.map((r) => (r.id === id ? { ...r, ...patch } : r));
      const legacy = deriveLegacyWithdrawFields(next);
      return {
        ...f,
        withdraw_regions: next,
        ...legacy,
      };
    });
  };

  const removeRegion = (id: string) => {
    setCountryManualByRow((m) => {
      const next = { ...m };
      delete next[id];
      return next;
    });
    setForms((f) => {
      const list = (f.withdraw_regions ?? []).filter((r) => r.id !== id);
      const legacy = deriveLegacyWithdrawFields(list);
      return { ...f, withdraw_regions: list, ...legacy };
    });
  };

  const addBlankRegion = () => {
    setForms((f) => ({
      ...f,
      withdraw_regions: [...(f.withdraw_regions ?? []), newRegion()],
    }));
  };

  const addFromPreset = (value: string) => {
    if (!value) return;
    const preset = FEE_REGION_PRESETS.find(
      (p) => `${p.countryCode}|${p.currency}` === value,
    );
    if (!preset) return;
    setForms((f) => {
      const list = f.withdraw_regions ?? [];
      const dup = list.some(
        (r) =>
          r.countryCode.toUpperCase() === preset.countryCode &&
          r.currency.toUpperCase() === preset.currency,
      );
      if (dup) {
        queueMicrotask(() => {
          toast.error(`${preset.label} is already in the list.`);
        });
        return f;
      }
      const next = [
        ...list,
        newRegion({
          countryCode: preset.countryCode,
          currency: preset.currency,
        }),
      ];
      return {
        ...f,
        withdraw_regions: next,
        ...deriveLegacyWithdrawFields(next),
      };
    });
    setPresetValue("");
  };

  const saveSettings = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!mayMutateGlobal) return;
    if (!forms.id?.trim()) {
      toast.error("Fee record is not loaded yet. Please wait or refresh.");
      return;
    }
    const currentRegions = forms.withdraw_regions ?? [];
    const normalized = normalizeRegionsForSave(currentRegions);
    if (normalized.length === 0) {
      toast.error("Add at least one country/currency row for withdrawal fees.");
      return;
    }
    const err = validateWithdrawRegions(normalized);
    if (err) {
      toast.error(err);
      return;
    }
    const capErr = validateRegionMaxCaps(normalized);
    if (capErr) {
      toast.error(capErr);
      return;
    }
    if (forms.global_max_cap_mode === "percent") {
      const p = forms.global_max_cap_percent;
      if (p < 0 || p > 100) {
        toast.error("Global max cap (%) must be between 0 and 100.");
        return;
      }
    } else {
      if (forms.global_max_cap_amount < 0) {
        toast.error("Global max cap amount must be zero or greater.");
        return;
      }
      const cur = forms.global_max_cap_currency.trim().toUpperCase();
      if (cur.length < 3) {
        toast.error(
          "Select or enter a valid currency (ISO 4217) for the fixed max cap.",
        );
        return;
      }
    }
    const globalWithdrawalError = validateGlobalWithdrawalDefaults({
      fee: forms.global_withdraw_fee,
      minimum: forms.global_minimum_withdraw,
      currency: forms.global_withdraw_currency,
    });
    if (globalWithdrawalError) {
      toast.error(globalWithdrawalError);
      return;
    }
    if (processingDaysKnown) {
      const processingDaysError = withdrawProcessingDaysError(
        forms.withdraw_processing_days_min,
        forms.withdraw_processing_days_max,
      );
      if (processingDaysError) {
        toast.error(processingDaysError);
        return;
      }
    }
    const legacy = deriveLegacyWithdrawFields(normalized);
    const payload: FeeSettingsForm = {
      ...forms,
      ...legacy,
      global_max_cap_currency: forms.global_max_cap_currency
        .trim()
        .toUpperCase(),
      global_withdraw_currency: forms.global_withdraw_currency
        .trim()
        .toUpperCase(),
      withdraw_regions: normalized,
    };
    const savedSnapshot = structuredClone(payload);
    // An API that predates the processing-time fields answers 400 to unknown
    // keys, so they are sent only when the loaded fee had them.
    const body = feeSaveBody(payload, processingDaysKnown);
    setSaving(true);
    try {
      await apiClient.updateFee(body);
      // Refresh baseline so Save disables again until the next edit.
      setInitialForms(savedSnapshot);
      toast.success("Fee settings updated successfully");
    } catch (saveErr) {
      devError("Failed to save fee settings:", saveErr);
      toast.error(getApiErrorMessage(saveErr, "Failed to save fee settings"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="relative px-6 py-5">
        {fetching && (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-white/80 dark:bg-gray-950/80"
            aria-busy="true"
            aria-live="polite"
          >
            <div className="flex items-center gap-3 text-sm text-gray-600 dark:text-gray-300">
              <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-600" />
              Loading fee settings…
            </div>
          </div>
        )}
        <form
          onSubmit={saveSettings}
          className={`space-y-8 ${fetching ? "pointer-events-none opacity-60" : ""}`}
        >
          <section className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-gray-900 dark:text-white">
                Cashback transaction fee management
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Configure the cashback transaction fee and cap defaults, then
                override the cashback cap for individual countries.
              </p>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                Default setup for all brands
              </h4>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Applied to every brand unless a country-specific cashback cap is
                configured below.
              </p>
            </div>
            <div>
              <Label>
                Cashback transaction fee{" "}
                <span className="text-error-500">*</span>
              </Label>
              <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
                Platform fee percentage applied to transactions (e.g. 2.5 for
                2.5%).
              </p>
              <div className="mt-2 flex max-w-md items-center gap-3">
                <Input
                  placeholder="0.00"
                  type="number"
                  value={forms.system}
                  min="0"
                  onChange={(e) =>
                    setForms({
                      ...forms,
                      system: parseNum(e.target.value),
                    })
                  }
                />
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  %
                </span>
              </div>
            </div>
            <div>
              <Label htmlFor="referral-bonus-percent">
                Referral bonus % (of the friend&apos;s cashback)
              </Label>
              <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
                The inviter&apos;s share of the cashback their friend actually
                receives — 15 means 15% of a 70 cashback, paying 10.50. It comes
                out of GoGoCash&apos;s own fee, so the friend&apos;s cashback is
                unchanged. Paid as cash on that friend&apos;s first 10 approved
                conversions and nothing after, and only for friends who signed
                up while the Referral bonus switch on the Referral page was on.
              </p>
              <p className="text-head-sm mt-1 font-medium text-amber-600">
                This number is quoted to members word for word on the referral
                screen. Until 2026-09-10 it was a share of the brand&apos;s raw
                payout instead, so a value left at the old 10 now means 10% of
                the cashback — LESS than before the change, not more.
              </p>
              <div className="mt-2 flex max-w-md items-center gap-3">
                <Input
                  id="referral-bonus-percent"
                  placeholder="0.00"
                  type="number"
                  value={forms.referral_bonus_percent}
                  min="0"
                  max="100"
                  disabled={!mayChangeReferralBonus}
                  onChange={(e) =>
                    setForms({
                      ...forms,
                      referral_bonus_percent: parseNum(e.target.value),
                    })
                  }
                />
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  %
                </span>
              </div>
              {mayChangeReferralBonus ? null : (
                <p className="text-head-sm mt-1 font-medium text-amber-600">
                  The referral bonus is set by head office for every country, so
                  it is read only here.
                </p>
              )}
            </div>
            <div>
              <Label>Max cap</Label>
              <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
                Upper limit applied across offers and brands: a percentage of
                the tracked amount or a fixed amount in the currency you choose.
                Your API decides how this combines with per-offer caps.
              </p>
              <div className="mt-3 flex flex-wrap gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input
                    type="radio"
                    name="global_max_cap_mode"
                    className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-800"
                    checked={forms.global_max_cap_mode === "percent"}
                    onChange={() =>
                      setForms((f) => ({
                        ...f,
                        global_max_cap_mode: "percent",
                      }))
                    }
                  />
                  Percentage
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input
                    type="radio"
                    name="global_max_cap_mode"
                    className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-800"
                    checked={forms.global_max_cap_mode === "fixed"}
                    onChange={() =>
                      setForms((f) => ({ ...f, global_max_cap_mode: "fixed" }))
                    }
                  />
                  Fixed amount
                </label>
              </div>
              {forms.global_max_cap_mode === "percent" ? (
                <div className="mt-2 flex max-w-md items-center gap-3">
                  <Input
                    placeholder="0.00"
                    type="number"
                    value={forms.global_max_cap_percent}
                    min="0"
                    onChange={(e) =>
                      setForms({
                        ...forms,
                        global_max_cap_percent: parseNum(e.target.value),
                      })
                    }
                  />
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    %
                  </span>
                </div>
              ) : (
                <div className="mt-2 flex max-w-md flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="min-w-0 flex-1">
                    <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
                      Amount
                    </p>
                    <Input
                      placeholder="0.00"
                      type="number"
                      value={forms.global_max_cap_amount}
                      min="0"
                      onChange={(e) =>
                        setForms({
                          ...forms,
                          global_max_cap_amount: parseNum(e.target.value),
                        })
                      }
                    />
                  </div>
                  <div className="min-w-0 sm:w-40">
                    <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
                      Currency
                    </p>
                    <select
                      value={
                        isCommonCurrency(forms.global_max_cap_currency)
                          ? forms.global_max_cap_currency.toUpperCase()
                          : "__custom__"
                      }
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "__custom__") {
                          setForms((f) => ({
                            ...f,
                            global_max_cap_currency: "",
                          }));
                          return;
                        }
                        setForms((f) => ({ ...f, global_max_cap_currency: v }));
                      }}
                      className="h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                    >
                      {COMMON_CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                      <option value="__custom__">Other…</option>
                    </select>
                    {!isCommonCurrency(forms.global_max_cap_currency) && (
                      <input
                        type="text"
                        maxLength={8}
                        value={forms.global_max_cap_currency}
                        onChange={(e) =>
                          setForms({
                            ...forms,
                            global_max_cap_currency:
                              e.target.value.toUpperCase(),
                          })
                        }
                        placeholder="XXX"
                        className="mt-2 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 uppercase dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="space-y-3 border-t border-gray-100 pt-5 dark:border-gray-800">
              <div>
                <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                  Cashback setup for each country
                </h4>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Country and currency are managed in the withdrawal section;
                  the cashback cap itself belongs here.
                </p>
              </div>
              {regions.length === 0 ? (
                <NoData>
                  No countries yet. Add a country under withdrawal fee
                  management.
                </NoData>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {regions.map((row) => {
                    const countryCode = row.countryCode.trim().toUpperCase();
                    const countryName =
                      countryNameByCode.get(countryCode) ?? countryCode;
                    return (
                      <article
                        key={`cashback-${row.id}`}
                        className="space-y-4 rounded-xl border border-gray-200 bg-gray-50/50 p-4 dark:border-gray-700 dark:bg-gray-900/30"
                      >
                        <div>
                          <h5 className="font-semibold text-gray-900 dark:text-white">
                            {countryCode
                              ? `${countryCodeToFlagEmoji(countryCode)} ${countryName}`
                              : "New region"}
                          </h5>
                          <p className="mt-1 font-mono text-xs text-gray-500 dark:text-gray-400">
                            {[countryCode, row.currency.toUpperCase()]
                              .filter(Boolean)
                              .join(" · ") || "Country not selected"}
                          </p>
                        </div>
                        <CashbackMaxCapFields
                          row={row}
                          onChange={(patch) => updateRegion(row.id, patch)}
                        />
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
            {mayMutateGlobal ? (
              <div className="pt-2">
                {/* Founder: the platform-fee block needs its own Save, not just
                    the button far below the country list. Reuses saveSettings
                    (persists the whole form) with the same dirty/loaded guard. */}
                <button
                  type="button"
                  onClick={() => void saveSettings()}
                  disabled={saving || fetching || !forms.id || !dirty}
                  className="h-11 w-full rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:min-w-[12rem]"
                >
                  {saving ? "Saving…" : "Save cashback fees"}
                </button>
              </div>
            ) : null}
          </section>

          <section className="space-y-4 border-t border-gray-100 pt-8 dark:border-gray-800">
            <div>
              <h3 className="text-base font-semibold text-gray-900 dark:text-white">
                Withdrawal fee management
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Configure a global withdrawal default and country-specific fee
                overrides. Legacy THB/USD fields stay synchronized for older
                payout flows.
              </p>
            </div>

            <div className="space-y-4 rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-700 dark:bg-gray-900/30">
              <div>
                <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                  Default setup for global
                </h4>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Saved as the default withdrawal fee and minimum for markets
                  without a country override.
                </p>
              </div>
              <div className="grid gap-5 md:grid-cols-3">
                <div>
                  <Label className="mb-1">Withdrawal fee</Label>
                  <Input
                    type="number"
                    min="0"
                    value={forms.global_withdraw_fee}
                    onChange={(event) =>
                      setForms((current) => ({
                        ...current,
                        global_withdraw_fee: parseNum(event.target.value),
                      }))
                    }
                  />
                </div>
                <div>
                  <Label className="mb-1">Minimum withdrawal</Label>
                  <Input
                    type="number"
                    min="0"
                    value={forms.global_minimum_withdraw}
                    onChange={(event) =>
                      setForms((current) => ({
                        ...current,
                        global_minimum_withdraw: parseNum(event.target.value),
                      }))
                    }
                  />
                </div>
                <div>
                  <Label className="mb-1">Currency</Label>
                  <select
                    value={
                      isCommonCurrency(forms.global_withdraw_currency)
                        ? forms.global_withdraw_currency.toUpperCase()
                        : "__custom__"
                    }
                    onChange={(event) =>
                      setForms((current) => ({
                        ...current,
                        global_withdraw_currency:
                          event.target.value === "__custom__"
                            ? ""
                            : event.target.value,
                      }))
                    }
                    className={FIELD_SELECT_CLASS}
                  >
                    {COMMON_CURRENCIES.map((currency) => (
                      <option key={currency} value={currency}>
                        {currency}
                      </option>
                    ))}
                    <option value="__custom__">Other…</option>
                  </select>
                  {!isCommonCurrency(forms.global_withdraw_currency) && (
                    <input
                      type="text"
                      maxLength={8}
                      value={forms.global_withdraw_currency}
                      onChange={(event) =>
                        setForms((current) => ({
                          ...current,
                          global_withdraw_currency:
                            event.target.value.toUpperCase(),
                        }))
                      }
                      placeholder="XXX"
                      className="mt-2 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 uppercase dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                    />
                  )}
                </div>
              </div>
            </div>

            {processingDaysKnown ? (
              <div>
                <Label className="mb-1">
                  Withdrawal processing time (business days)
                </Label>
                <div className="grid gap-5 md:grid-cols-3">
                  <div>
                    <Label className="mb-1">From</Label>
                    <Input
                      type="number"
                      min="1"
                      max="30"
                      value={forms.withdraw_processing_days_min}
                      onChange={(event) =>
                        setForms((current) => ({
                          ...current,
                          withdraw_processing_days_min: parseNum(
                            event.target.value,
                          ),
                        }))
                      }
                    />
                  </div>
                  <div>
                    <Label className="mb-1">To</Label>
                    <Input
                      type="number"
                      min="2"
                      max="30"
                      value={forms.withdraw_processing_days_max}
                      onChange={(event) =>
                        setForms((current) => ({
                          ...current,
                          withdraw_processing_days_max: parseNum(
                            event.target.value,
                          ),
                        }))
                      }
                    />
                  </div>
                </div>
              </div>
            ) : null}

            <div>
              <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                Withdrawal setup for each country
              </h4>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Add countries and override the global withdrawal fee and minimum
                for each market.
              </p>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
              <div className="min-w-0 flex-1 sm:max-w-xs">
                <label className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400">
                  Quick add
                </label>
                <select
                  value={presetValue}
                  onChange={(e) => {
                    const v = e.target.value;
                    setPresetValue(v);
                    addFromPreset(v);
                  }}
                  className="h-11 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                >
                  <option value="">Choose a country…</option>
                  {FEE_REGION_PRESETS.map((p) => (
                    <option
                      key={`${p.countryCode}|${p.currency}`}
                      value={`${p.countryCode}|${p.currency}`}
                    >
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={addBlankRegion}
                className="h-11 shrink-0 rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
              >
                Add custom row
              </button>
            </div>

            <div className="space-y-6">
              {regions.length === 0 && (
                <NoData>
                  No countries yet. Use quick add or add a custom row.
                </NoData>
              )}
              {regions.map((row) => {
                const cc = row.countryCode.trim().toUpperCase();
                const inList = cc.length === 2 && feeCountryCodeSet.has(cc);
                const isManual = countryManualByRow[row.id] ?? false;
                const unknownValid =
                  cc.length === 2 &&
                  /^[A-Z]{2}$/.test(cc) &&
                  !feeCountryCodeSet.has(cc);
                let countrySelectValue: string;
                if (isManual && cc === "") {
                  countrySelectValue = "__manual__";
                } else if (cc === "") {
                  countrySelectValue = "";
                } else if (inList || unknownValid) {
                  countrySelectValue = cc;
                } else {
                  countrySelectValue = "";
                }

                const countryDisplayName =
                  cc.length === 2 ? (countryNameByCode.get(cc) ?? cc) : "";
                const regionTitle =
                  cc.length === 2
                    ? `${countryCodeToFlagEmoji(cc)} ${countryDisplayName}`
                    : "New region";
                const regionMetaLine = [
                  cc.length === 2 ? cc : null,
                  row.currency?.trim()
                    ? row.currency.trim().toUpperCase()
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <div
                    key={row.id}
                    className="overflow-hidden rounded-xl border border-gray-200 bg-gray-50/50 dark:border-gray-700 dark:bg-gray-900/30"
                  >
                    <div className="flex flex-col gap-3 border-b border-gray-200 bg-white/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5 dark:border-gray-700 dark:bg-gray-950/25">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                          Region
                        </p>
                        <p
                          className="mt-1 text-base leading-snug font-semibold break-words text-gray-900 dark:text-white"
                          title={regionTitle}
                        >
                          {regionTitle}
                        </p>
                        {regionMetaLine ? (
                          <p className="mt-1 font-mono text-xs text-gray-500 dark:text-gray-400">
                            {regionMetaLine}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                            Choose country and currency below, then set fees.
                          </p>
                        )}
                      </div>
                      <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row sm:justify-end">
                        {mayMutateGlobal ? (
                          <button
                            type="button"
                            onClick={() => void saveSettings()}
                            disabled={saving || fetching || !forms.id || !dirty}
                            className="h-11 w-full rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:min-w-[7.5rem]"
                          >
                            {saving ? "Saving…" : "Save"}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeRegion(row.id)}
                          disabled={saving}
                          className="h-11 w-full rounded-lg border border-red-200 bg-white px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto dark:border-red-900/50 dark:bg-gray-800 dark:text-red-300 dark:hover:bg-red-950/40"
                        >
                          Remove row
                        </button>
                      </div>
                    </div>

                    <div className="space-y-8 p-4 sm:p-5">
                      <section className="space-y-3">
                        <div>
                          <h4 className="text-xs font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-300">
                            Market
                          </h4>
                          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                            Where this rule applies (ISO country + currency).
                          </p>
                        </div>
                        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-8">
                          <div className="min-w-0">
                            <Label className="mb-1">Country</Label>
                            <select
                              value={countrySelectValue}
                              autoComplete="country"
                              title={
                                cc.length === 2
                                  ? feeCountryOptions.find((o) => o.code === cc)
                                      ?.label
                                  : undefined
                              }
                              onChange={(e) => {
                                const v = e.target.value;
                                if (v === "") {
                                  setCountryManualByRow((m) => ({
                                    ...m,
                                    [row.id]: false,
                                  }));
                                  updateRegion(row.id, { countryCode: "" });
                                  return;
                                }
                                if (v === "__manual__") {
                                  setCountryManualByRow((m) => ({
                                    ...m,
                                    [row.id]: true,
                                  }));
                                  updateRegion(row.id, { countryCode: "" });
                                  return;
                                }
                                setCountryManualByRow((m) => ({
                                  ...m,
                                  [row.id]: false,
                                }));
                                updateRegion(row.id, { countryCode: v });
                              }}
                              className={FIELD_SELECT_CLASS}
                            >
                              <option value="">
                                Search or choose country…
                              </option>
                              {feeCountryOptions.map((o) => (
                                <option key={o.code} value={o.code}>
                                  {o.label}
                                </option>
                              ))}
                              {unknownValid && (
                                <option value={cc}>
                                  {countryCodeToFlagEmoji(cc)} {cc} (from API)
                                </option>
                              )}
                              <option value="__manual__">
                                Other — type 2-letter code…
                              </option>
                            </select>
                            {isManual && (
                              <input
                                type="text"
                                maxLength={2}
                                autoComplete="off"
                                value={cc}
                                onChange={(e) =>
                                  updateRegion(row.id, {
                                    countryCode: e.target.value
                                      .toUpperCase()
                                      .replace(/[^A-Z]/g, "")
                                      .slice(0, 2),
                                  })
                                }
                                placeholder="e.g. TH"
                                className="focus:ring-brand-500/20 mt-2 h-11 w-full min-w-0 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 uppercase placeholder:text-gray-400 focus:ring-3 focus:outline-hidden dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                              />
                            )}
                          </div>
                          <div className="min-w-0">
                            <Label className="mb-1">Currency</Label>
                            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                              ISO 4217 code for withdrawals in this market.
                            </p>
                            <select
                              value={
                                isCommonCurrency(row.currency)
                                  ? row.currency.toUpperCase()
                                  : "__custom__"
                              }
                              onChange={(e) => {
                                const v = e.target.value;
                                if (v === "__custom__") {
                                  updateRegion(row.id, { currency: "" });
                                  return;
                                }
                                updateRegion(row.id, { currency: v });
                              }}
                              className={FIELD_SELECT_CLASS}
                            >
                              {COMMON_CURRENCIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                              <option value="__custom__">Other…</option>
                            </select>
                            {!isCommonCurrency(row.currency) && (
                              <input
                                type="text"
                                maxLength={8}
                                value={row.currency}
                                onChange={(e) =>
                                  updateRegion(row.id, {
                                    currency: e.target.value.toUpperCase(),
                                  })
                                }
                                placeholder="XXX"
                                className="mt-2 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 uppercase dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                              />
                            )}
                          </div>
                        </div>
                      </section>

                      <section className="space-y-3">
                        <div>
                          <h4 className="text-xs font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-300">
                            Withdrawal fees
                          </h4>
                          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                            Amounts are in the currency you selected above.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-8">
                          <div className="min-w-0">
                            <Label className="mb-1">
                              Withdrawal fee{" "}
                              <span className="text-error-500">*</span>
                            </Label>
                            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                              Fixed fee charged each time a user withdraws.
                            </p>
                            <div className="flex min-w-0 items-stretch gap-2">
                              <div className="min-w-0 flex-1">
                                <Input
                                  type="number"
                                  placeholder="0.00"
                                  value={row.feeWithdraw}
                                  min="0"
                                  onChange={(e) =>
                                    updateRegion(row.id, {
                                      feeWithdraw: parseNum(e.target.value),
                                    })
                                  }
                                />
                              </div>
                              <span className="flex h-11 min-w-[3.25rem] shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-100 px-2 text-xs font-medium text-gray-600 tabular-nums dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                {row.currency || "—"}
                              </span>
                            </div>
                          </div>
                          <div className="min-w-0">
                            <Label className="mb-1">
                              Minimum withdrawal{" "}
                              <span className="text-error-500">*</span>
                            </Label>
                            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                              Smallest amount a user can cash out in one
                              request.
                            </p>
                            <div className="flex min-w-0 items-stretch gap-2">
                              <div className="min-w-0 flex-1">
                                <Input
                                  type="number"
                                  placeholder="0.00"
                                  value={row.minimumWithdraw}
                                  min="0"
                                  onChange={(e) =>
                                    updateRegion(row.id, {
                                      minimumWithdraw: parseNum(e.target.value),
                                    })
                                  }
                                />
                              </div>
                              <span className="flex h-11 min-w-[3.25rem] shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-100 px-2 text-xs font-medium text-gray-600 tabular-nums dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                {row.currency || "—"}
                              </span>
                            </div>
                          </div>
                        </div>
                      </section>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {mayMutateGlobal ? (
            <div className="border-t border-gray-100 pt-6 dark:border-gray-800">
              <button
                type="submit"
                disabled={saving || fetching || !forms.id || !dirty}
                className="w-full rounded-lg bg-blue-600 px-4 py-3 text-sm text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:min-w-[200px]"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          ) : null}
        </form>
      </div>
    </div>
  );
}
