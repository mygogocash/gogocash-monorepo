"use client";

import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";
import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import apiClient from "@/lib/api";
import {
  buildMarketFilterOptions,
  pathWithMarket,
  type MarketFilter,
  type MarketFilterOption,
} from "@/lib/marketFilter";
import {
  mergeAutocompleteTextFieldSlotProps,
  offerAutocompletePopperSlotProps,
} from "@/lib/offerAutocompleteUi";

/**
 * CMS banner/popup market switcher. Loads the live country registry (seeded
 * fallback) and typeahead-filters — chip bars do not scale past ~8 markets.
 * No RBAC countrySet filter: CMS art is HQ-global.
 */
export default function CmsMarketScopeBar({
  pathname,
  search,
  market,
}: {
  pathname: string;
  search: string;
  market: MarketFilter;
}) {
  const router = useRouter();
  const [options, setOptions] = useState<MarketFilterOption[]>(() =>
    buildMarketFilterOptions(SEEDED_COUNTRIES).filter(
      (option) => option.value !== "",
    ),
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.listCountries();
        if (cancelled) return;
        setOptions(
          buildMarketFilterOptions(next.countries).filter(
            (option) => option.value !== "",
          ),
        );
      } catch {
        // Keep seeded fallback.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = useMemo(
    () => options.find((option) => option.value === market),
    [options, market],
  );

  return (
    <div className="max-w-md" role="navigation" aria-label="Market">
      <Autocomplete
        options={options}
        value={selected}
        loading={loading}
        disableClearable
        getOptionLabel={(option: MarketFilterOption) => option.label}
        isOptionEqualToValue={(a, b) => a.value === b.value}
        onChange={(_event, next) => {
          if (!next) return;
          router.push(pathWithMarket(pathname, search, next.value));
        }}
        slotProps={offerAutocompletePopperSlotProps}
        renderInput={(params) => (
          <TextField
            {...params}
            size="small"
            placeholder="Search market…"
            slotProps={mergeAutocompleteTextFieldSlotProps(params, "Market")}
          />
        )}
      />
    </div>
  );
}
