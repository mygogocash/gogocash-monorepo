"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";
import toast from "react-hot-toast";

import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  createSearchGenerationGate,
  type SearchGenerationGate,
} from "@/lib/globalDashboardSearch";
import {
  mergeAutocompleteTextFieldSlotProps,
  offerAutocompletePopperSlotProps,
  syncAutocompleteSearchInput,
} from "@/lib/offerAutocompleteUi";
import type { RegularUser } from "@/types/api";

import {
  PRODUCT_ACCESS_USER_SEARCH_DEBOUNCE_MS,
  PRODUCT_ACCESS_USER_SEARCH_LIMIT,
  isMongoObjectId,
  productAccessUserOptionLabel,
  productAccessUserPrimaryLabel,
  productAccessUserSecondaryLabel,
  resolveProductAccessGrantUserId,
  shouldSearchProductAccessUsers,
} from "./productAccessGrantSearch";

type ProductAccessGrantPickerProps = {
  disabled?: boolean;
  busy?: boolean;
  /** Return true when the grant was added so the picker can clear. */
  onAdd: (userId: string) => boolean | Promise<boolean>;
};

export default function ProductAccessGrantPicker({
  disabled = false,
  busy = false,
  onAdd,
}: ProductAccessGrantPickerProps) {
  const [inputValue, setInputValue] = useState("");
  const [selected, setSelected] = useState<RegularUser | null>(null);
  const [options, setOptions] = useState<RegularUser[]>([]);
  const [loading, setLoading] = useState(false);
  const generationRef = useRef<SearchGenerationGate>(
    createSearchGenerationGate(),
  );

  const matchesSelected = useMemo(() => {
    if (!selected) return false;
    return inputValue.trim() === productAccessUserOptionLabel(selected);
  }, [inputValue, selected]);

  const searchQuery = matchesSelected ? "" : inputValue;
  const canSearch = shouldSearchProductAccessUsers(searchQuery);
  // Stale `loading` after a cancelled query must not keep the spinner on.
  const showLoading = canSearch && loading;

  useEffect(() => {
    if (!canSearch) {
      return;
    }
    const seq = generationRef.current.begin();
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        try {
          const response = await apiClient.getUsers({
            search: searchQuery.trim(),
            page: 1,
            limit: PRODUCT_ACCESS_USER_SEARCH_LIMIT,
          });
          if (cancelled || !generationRef.current.isCurrent(seq)) return;
          setOptions(response.data ?? []);
        } catch (error) {
          if (cancelled || !generationRef.current.isCurrent(seq)) return;
          setOptions([]);
          toast.error(getApiErrorMessage(error));
        } finally {
          if (!cancelled && generationRef.current.isCurrent(seq)) {
            setLoading(false);
          }
        }
      })();
    }, PRODUCT_ACCESS_USER_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canSearch, searchQuery]);

  const grantUserId = resolveProductAccessGrantUserId(selected, inputValue);
  // Resolved selection / ObjectId paste must stay Add-able while a search spins.
  const addDisabled = disabled || busy || !grantUserId;
  const showPasteHint =
    !selected && isMongoObjectId(inputValue) && Boolean(grantUserId);

  const handleAdd = () => {
    if (!grantUserId || addDisabled) return;
    void Promise.resolve(onAdd(grantUserId)).then((ok) => {
      if (!ok) return;
      setSelected(null);
      setInputValue("");
      setOptions([]);
      setLoading(false);
    });
  };

  const trimmed = inputValue.trim();
  const visibleOptions = canSearch || matchesSelected ? options : [];
  const noOptionsText = !canSearch
    ? "Type email, phone, or id"
    : showLoading
      ? "Searching…"
      : "No users found";

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-start gap-2">
        <Autocomplete
          id="product-access-grant-user"
          disabled={disabled || busy}
          options={visibleOptions}
          value={selected}
          inputValue={inputValue}
          loading={showLoading}
          filterOptions={(items) => items}
          getOptionLabel={(user) => productAccessUserOptionLabel(user)}
          getOptionKey={(user) => user._id}
          isOptionEqualToValue={(left, right) => left._id === right._id}
          noOptionsText={noOptionsText}
          slotProps={offerAutocompletePopperSlotProps}
          sx={{
            minWidth: 256,
            flex: "1 1 16rem",
            "& .MuiOutlinedInput-root": { minHeight: 44, borderRadius: "8px" },
          }}
          renderInput={(params) => (
            <TextField
              {...params}
              placeholder="Search email, phone, or name"
              slotProps={mergeAutocompleteTextFieldSlotProps(
                params,
                "Search email, phone, or name",
              )}
            />
          )}
          renderOption={(props, user) => {
            const { key: _key, ...optionProps } = props;
            return (
              <li {...optionProps} key={user._id}>
                <div className="flex min-w-0 flex-col">
                  <span className="truncate">
                    {productAccessUserPrimaryLabel(user)}
                  </span>
                  <span className="text-head-sm-desc truncate text-gray-600">
                    {productAccessUserSecondaryLabel(user)}
                  </span>
                </div>
              </li>
            );
          }}
          onInputChange={(_event, value, reason) => {
            syncAutocompleteSearchInput(reason, value, (next) => {
              setInputValue(next);
              if (
                selected &&
                reason === "input" &&
                next.trim() !== productAccessUserOptionLabel(selected)
              ) {
                setSelected(null);
              }
              if (!shouldSearchProductAccessUsers(next)) {
                setOptions([]);
              }
            });
          }}
          onChange={(_event, user) => {
            setSelected(user);
            if (user) {
              setInputValue(productAccessUserOptionLabel(user));
            }
          }}
        />
        <button
          type="button"
          disabled={addDisabled}
          aria-busy={busy || showLoading}
          onClick={handleAdd}
          className="text-head-sm rounded-lg border border-gray-200 px-3 py-2 disabled:opacity-50 dark:border-gray-800"
        >
          Add grant
        </button>
      </div>
      {showPasteHint ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          Paste id — Add grant will verify the user exists.
        </p>
      ) : trimmed &&
        !selected &&
        !isMongoObjectId(trimmed) &&
        !shouldSearchProductAccessUsers(inputValue) ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          Type email, phone, or id
        </p>
      ) : null}
    </div>
  );
}
