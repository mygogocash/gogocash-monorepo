"use client";

import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import Input from "../form/input/InputField";
import { fetcher } from "@/lib/axios/client";
import { isActiveGoGoCashOffer } from "@/lib/isActiveGoGoCashOffer";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import {
  mergeAutocompleteTextFieldSlotProps,
  offerAutocompletePopperSlotProps,
  syncAutocompleteSearchInput,
} from "@/lib/offerAutocompleteUi";
import { fetchOffersList } from "@/lib/query/offersQueries";
import type { Offer } from "@/types/api";
import type { ResCategoryList } from "@/types/category";

/**
 * The id half of a parameterised banner destination (`shop:…`, `category:…`).
 *
 * #1412 shipped this as a freeform text box: the admin had to paste a Mongo
 * `_id` copied from another tab, and a typo produced a banner that dead-ended
 * for members — the exact failure the destination registry exists to prevent.
 * Brands and categories are both listable, so they get real pickers here and the
 * id never has to be typed.
 *
 * Quest rounds keep the text box on purpose: rounds are short-lived and there is
 * no admin list endpoint to populate a dropdown from.
 */
// Matches the quest brand picker. Inactive rows are dropped after the fetch, so
// a larger page keeps live brands from being crowded out of the results.
const PICKER_RESULTS_LIMIT = 100;

type Props = {
  destinationKey: string;
  value: string;
  disabled?: boolean;
  onChange: (id: string) => void;
};

/** `/shop/{id}` routes on the offer `_id`, so that is what the slot stores. */
function BrandPicker({
  value,
  disabled,
  onChange,
}: Omit<Props, "destinationKey">) {
  const [search, setSearch] = useState("");

  /*
   * No `status` filter on the request.
   *
   * This asked the API for `status: "approved"` on the reasoning that it is the
   * schema default. It is not the same thing: the default only applies to
   * documents Mongoose creates with the field unset, and legacy Involve rows
   * arrive through bulk upsert without one. `filter.status = 'approved'` then
   * matches nothing for them, so a live brand like HomePro was missing from the
   * picker while the Brands table — which sends no status filter — listed it.
   *
   * Activity is decided client-side by `isActiveGoGoCashOffer`, the same helper
   * the quest brand picker uses. It excludes by blocklist (hidden, pending or
   * rejected) rather than requiring a specific value, so an offer with no
   * `status` at all still counts as live — which is what the customer app does.
   */
  const query = useMemo(
    () => ({
      search: search.trim(),
      page: 1,
      limit: PICKER_RESULTS_LIMIT,
      country: "",
    }),
    [search],
  );

  const { data: page, isFetching } = useQuery({
    queryKey: ["banner-destination", "brands", query.search],
    queryFn: () => fetchOffersList(query),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  /*
   * A saved banner arrives as a bare `_id`. Resolve it so the box shows the
   * brand's name rather than a hex string the admin cannot check at a glance —
   * and so a brand that has since been retired is still visible as the current
   * selection instead of silently reading as empty.
   */
  const { data: selectedOffer } = useQuery({
    queryKey: ["banner-destination", "brand", value],
    queryFn: () => fetcher(`/offer/admin/${value}`) as Promise<Offer>,
    enabled: Boolean(value),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const options = useMemo(() => {
    const rows = (page?.data ?? []).filter(isActiveGoGoCashOffer);
    if (
      selectedOffer &&
      !rows.some((offer) => offer._id === selectedOffer._id)
    ) {
      return [selectedOffer, ...rows];
    }
    return rows;
  }, [page?.data, selectedOffer]);

  const current = selectedOffer ?? options.find((o) => o._id === value) ?? null;

  return (
    <Autocomplete
      id="banner-destination-brand"
      options={options}
      value={current}
      loading={isFetching}
      disabled={disabled}
      openOnFocus
      filterOptions={(items) => items}
      getOptionLabel={(offer) => getOfferDisplayName(offer)}
      getOptionKey={(offer) => offer._id}
      isOptionEqualToValue={(left, right) => left._id === right._id}
      noOptionsText={
        search.trim() ? "No matching brands" : "Type to search brands"
      }
      slotProps={offerAutocompletePopperSlotProps}
      sx={{ width: "100%" }}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder="Search a brand…"
          slotProps={mergeAutocompleteTextFieldSlotProps(
            params,
            "Choose the brand this banner opens",
          )}
        />
      )}
      renderOption={(props, offer) => {
        const { key: _key, ...optionProps } = props;
        return (
          <li {...optionProps} key={offer._id}>
            <span className="truncate">{getOfferDisplayName(offer)}</span>
          </li>
        );
      }}
      onInputChange={(_event, next, reason) => {
        syncAutocompleteSearchInput(reason, next, setSearch);
      }}
      onChange={(_event, offer) => onChange(offer?._id ?? "")}
    />
  );
}

/** `/category/{name}` routes on the category NAME, not its `_id`. */
function CategoryPicker({
  value,
  disabled,
  onChange,
}: Omit<Props, "destinationKey">) {
  // The endpoint already returns active categories only (retired ones are
  // filtered server-side), so every option here is one the app can open.
  const { data: categories, isFetching } = useQuery<ResCategoryList[]>({
    queryKey: ["banner-destination", "categories"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 5 * 60_000,
  });

  const options = useMemo(() => {
    const names = (categories ?? []).map((category) => category.name);
    // Keep a saved-but-since-retired category visible as the current value
    // rather than dropping the admin's selection on open.
    return value && !names.includes(value) ? [value, ...names] : names;
  }, [categories, value]);

  return (
    <Autocomplete
      id="banner-destination-category"
      options={options}
      value={value || null}
      loading={isFetching}
      disabled={disabled}
      openOnFocus
      getOptionLabel={(name) => name}
      isOptionEqualToValue={(left, right) => left === right}
      noOptionsText="No matching categories"
      slotProps={offerAutocompletePopperSlotProps}
      sx={{ width: "100%" }}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder="Search a category…"
          slotProps={mergeAutocompleteTextFieldSlotProps(
            params,
            "Choose the category this banner opens",
          )}
        />
      )}
      onChange={(_event, name) => onChange(name ?? "")}
    />
  );
}

export default function BannerDestinationIdPicker({
  destinationKey,
  value,
  disabled,
  onChange,
}: Props) {
  if (destinationKey === "shop") {
    return (
      <BrandPicker value={value} disabled={disabled} onChange={onChange} />
    );
  }

  if (destinationKey === "category") {
    return (
      <CategoryPicker value={value} disabled={disabled} onChange={onChange} />
    );
  }

  return (
    <Input
      type="text"
      name="banner-destination-id"
      placeholder="Quest round id"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    />
  );
}
