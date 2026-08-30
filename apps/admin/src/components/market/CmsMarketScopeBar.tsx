"use client";

import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";
import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import {
  mergeAutocompleteTextFieldSlotProps,
  offerAutocompletePopperSlotProps,
} from "@/lib/offerAutocompleteUi";
import {
  pathWithMarket,
  type MarketFilter,
  type MarketFilterOption,
} from "@/lib/marketFilter";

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
  const { options, loading } = useLiveMarketFilterOptions();

  const scopeOptions = useMemo(
    () => options.filter((option) => option.value !== ""),
    [options],
  );

  const selected =
    scopeOptions.find((option) => option.value === market) ?? undefined;

  return (
    <div className="max-w-md" role="navigation" aria-label="Market">
      <Autocomplete
        options={scopeOptions}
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
