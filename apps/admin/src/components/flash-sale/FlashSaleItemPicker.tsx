"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { ControlButton, ControlInput } from "@/components/ui/control/Control";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  searchFlashSaleBrands,
  searchFlashSaleCoupons,
  type FlashSalePickerOption,
} from "@/lib/flashSaleApi";
import {
  FLASH_SALE_MAX_ITEMS,
  type FlashSaleRefKind,
} from "@gogocash/contracts";
import {
  flashSaleBrandOptionsQueryKey,
  flashSaleCouponOptionsQueryKey,
} from "./FlashSaleItemLabel";
import type { FlashSaleDraftItem } from "./flashSaleEditorModel";

const SEARCH_DEBOUNCE_MS = 250;

const KIND_TABS: ReadonlyArray<{ kind: FlashSaleRefKind; label: string }> = [
  { kind: "coupon", label: "Coupons" },
  { kind: "offer", label: "Brands" },
];

type Props = {
  market: string;
  items: readonly FlashSaleDraftItem[];
  disabled?: boolean;
  onAdd: (item: FlashSaleDraftItem) => void;
};

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Search existing coupons or brands through the admin list endpoints and add
 * them to the campaign. Nothing is created here: a Flash Sale only showcases
 * records that already exist, with their real values.
 */
export default function FlashSaleItemPicker({
  market,
  items,
  disabled = false,
  onAdd,
}: Props) {
  const [kind, setKind] = useState<FlashSaleRefKind>("coupon");
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search, SEARCH_DEBOUNCE_MS).trim();
  const searchId = useId();
  const resultsId = useId();

  const coupons = useQuery({
    queryKey: flashSaleCouponOptionsQueryKey(debounced),
    queryFn: () => searchFlashSaleCoupons(debounced),
    enabled: kind === "coupon",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });
  const brands = useQuery({
    queryKey: flashSaleBrandOptionsQueryKey(debounced, market),
    queryFn: () => searchFlashSaleBrands(debounced, market),
    enabled: kind === "offer",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });
  const active = kind === "coupon" ? coupons : brands;
  const options: FlashSalePickerOption[] = active.data ?? [];
  const full = items.length >= FLASH_SALE_MAX_ITEMS;
  const picked = new Set(items.map((item) => `${item.kind}:${item.refId}`));

  function blockedReason(option: FlashSalePickerOption): string | null {
    if (option.unavailableReason) return option.unavailableReason;
    if (picked.has(`${option.kind}:${option.refId}`)) return "Already added.";
    if (full) return `The campaign already has ${FLASH_SALE_MAX_ITEMS} items.`;
    return null;
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]">
      <div
        role="group"
        aria-label="Item type"
        className="mb-3 flex flex-wrap gap-2"
      >
        {KIND_TABS.map((tab) => (
          <ControlButton
            key={tab.kind}
            size="S"
            role={kind === tab.kind ? "primary" : "secondary"}
            aria-pressed={kind === tab.kind}
            onClick={() => setKind(tab.kind)}
            disabled={disabled}
          >
            {tab.label}
          </ControlButton>
        ))}
      </div>
      <label
        htmlFor={searchId}
        className="text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300"
      >
        {kind === "coupon" ? "Search coupons" : `Search brands in ${market}`}
      </label>
      <ControlInput
        id={searchId}
        type="search"
        value={search}
        disabled={disabled}
        aria-controls={resultsId}
        placeholder={kind === "coupon" ? "Coupon name…" : "Brand name…"}
        onChange={(event) => setSearch(event.target.value)}
      />
      <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
        {kind === "coupon"
          ? `Members only see coupons whose brand is available in ${market}; the rest are hidden when the sale is read.`
          : "Hidden and pending brands are left out."}
      </p>

      <div id={resultsId} aria-live="polite" className="mt-3">
        {active.isError ? (
          <p className="text-head-sm-desc text-red-700 dark:text-red-300">
            {getApiErrorMessage(
              active.error,
              "Couldn't search. Please try again, or contact an administrator if it continues.",
            )}
          </p>
        ) : active.isPending ? (
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Searching…
          </p>
        ) : options.length === 0 ? (
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {debounced ? "No matches." : "Nothing to pick yet."}
          </p>
        ) : (
          <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {options.map((option) => {
              const reason = blockedReason(option);
              return (
                <li
                  key={`${option.kind}:${option.refId}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-800 dark:bg-gray-900"
                >
                  <span className="min-w-0">
                    <span className="text-head-sm block truncate font-medium text-gray-900 dark:text-white">
                      {option.label}
                    </span>
                    <span className="text-head-sm-desc block truncate text-gray-600 dark:text-gray-400">
                      {option.detail}
                    </span>
                    {reason ? (
                      <span className="text-head-sm-desc block text-amber-700 dark:text-amber-600">
                        {reason}
                      </span>
                    ) : null}
                  </span>
                  <ControlButton
                    size="S"
                    role="secondary"
                    aria-label={`Add ${option.label}`}
                    disabled={disabled || reason !== null}
                    onClick={() =>
                      onAdd({
                        kind: option.kind,
                        refId: option.refId,
                        label: option.label,
                      })
                    }
                  >
                    Add
                  </ControlButton>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
