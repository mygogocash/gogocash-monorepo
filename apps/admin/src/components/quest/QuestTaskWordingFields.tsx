"use client";

import { useMemo, useState } from "react";
import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";

import {
  buildQuestWordingOptions,
  defaultQuestTaskWording,
  filterQuestWordingOptions,
  questWordingHelperText,
  type QuestWordingLocale,
} from "@/lib/questTaskWording";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import { mergeAutocompleteTextFieldSlotProps } from "@/lib/offerAutocompleteUi";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import type { Offer } from "@/types/api";

const WORDING_AUTOCOMPLETE_POPPER_Z = 100002;

export type QuestTaskWordingValue = {
  wording_en: string;
  wording_th: string;
};

type QuestTaskWordingFieldsProps = {
  idPrefix: string;
  disabled?: boolean;
  offer: Offer | null | undefined;
  /**
   * Resolved 1:1 brand mark. Empty for task types that have no brand, which
   * renders the placeholder rather than collapsing the slot.
   */
  logo?: string;
  value: QuestTaskWordingValue;
  onChange: (next: QuestTaskWordingValue) => void;
};

function WordingAutocomplete({
  id,
  disabled,
  label,
  locale,
  offer,
  value,
  onChange,
}: {
  id: string;
  disabled?: boolean;
  label: string;
  locale: QuestWordingLocale;
  offer: Offer | null | undefined;
  value: string;
  onChange: (next: string) => void;
}) {
  const brandLabel = getOfferDisplayName(offer);
  const [inputValue, setInputValue] = useState(value);
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setInputValue(value);
  }

  const options = useMemo(
    () => buildQuestWordingOptions(locale, brandLabel),
    [brandLabel, locale],
  );
  const filteredOptions = useMemo(
    () => filterQuestWordingOptions(options, inputValue),
    [inputValue, options],
  );

  return (
    <Autocomplete
      id={id}
      disabled={disabled}
      freeSolo
      options={filteredOptions}
      value={value}
      inputValue={inputValue}
      openOnFocus
      filterOptions={(items) => items}
      noOptionsText="Type to search presets or enter custom wording"
      slotProps={{
        popper: {
          sx: { zIndex: WORDING_AUTOCOMPLETE_POPPER_Z },
        },
      }}
      /*
        No MUI `label`: it floats inside the outlined box and pushes the
        control to 56px, which left this the only field on the row not
        matching Task type, Brand and Points. The visible label is a plain
        one above the box — the same shape QuestTaskBrandSelect uses — and
        the accessible name comes through aria-label.
      */
      sx={{
        width: "100%",
        "& .MuiOutlinedInput-root": { height: 44, borderRadius: "8px" },
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder={defaultQuestTaskWording(offer, locale)}
          slotProps={{
            ...mergeAutocompleteTextFieldSlotProps(params, label),
            htmlInput: {
              ...params.slotProps?.htmlInput,
              "aria-label": label,
              maxLength: 140,
            },
          }}
        />
      )}
      onInputChange={(_event, nextValue, reason) => {
        if (reason === "input" || reason === "clear") {
          setInputValue(nextValue);
          onChange(nextValue);
        }
      }}
      onChange={(_event, nextValue) => {
        const resolved = typeof nextValue === "string" ? nextValue : "";
        setInputValue(resolved);
        onChange(resolved);
      }}
    />
  );
}

/**
 * The brand's 1:1 mark, leading the wording row.
 *
 * Falls back to the placeholder on a load failure, not just on a missing URL.
 * A merchant logo that 404s otherwise renders the browser's broken-image
 * glyph inside the circle — which is what a rotted logo URL looks like in
 * production, and what the mock catalogue already shows today.
 */
function BrandMark({ logo }: { logo?: string }) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const [prevLogo, setPrevLogo] = useState(logo);
  if (logo !== prevLogo) {
    // Swapping the brand deserves a fresh attempt at the new URL.
    setPrevLogo(logo);
    setFailedLogo(null);
  }

  const usable = logo && logo !== failedLogo;

  return (
    <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full">
      {usable ? (
        <RemoteOrBlobImage
          src={logo}
          alt=""
          width={44}
          height={44}
          className="h-11 w-11 rounded-full object-cover"
          onError={() => setFailedLogo(logo)}
        />
      ) : (
        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-gray-300 text-center text-[9px] leading-tight text-gray-400 dark:border-gray-700 dark:text-gray-600">
          no
          <br />
          logo
        </div>
      )}
    </div>
  );
}

export function QuestTaskWordingFields({
  idPrefix,
  disabled = false,
  offer,
  logo,
  value,
  onChange,
}: QuestTaskWordingFieldsProps) {
  return (
    <div>
      {/*
        One line: the brand's own 1:1 mark, then Thai, then English.
        Thai leads because the customer app is Thai-first, and the two titles
        sit side by side so an operator reads both translations of the same
        sentence at once instead of scrolling between stacked boxes.
      */}
      <div className="flex flex-wrap items-end gap-3">
        {/*
          Held even when there is no logo. Referral, spend and partner tasks
          have no brand, and collapsing the slot would pull their title boxes
          left so no two rows in the list lined up.
        */}
        <BrandMark logo={logo} />
        <div className="min-w-[200px] flex-1">
          <label
            htmlFor={`${idPrefix}-wording-th`}
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
          >
            Thai title
          </label>
          <WordingAutocomplete
            id={`${idPrefix}-wording-th`}
            disabled={disabled}
            label="Thai title"
            locale="th"
            offer={offer}
            value={value.wording_th}
            onChange={(wording_th) => onChange({ ...value, wording_th })}
          />
        </div>
        <div className="min-w-[200px] flex-1">
          <label
            htmlFor={`${idPrefix}-wording-en`}
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
          >
            English title
          </label>
          <WordingAutocomplete
            id={`${idPrefix}-wording-en`}
            disabled={disabled}
            label="English title"
            locale="en"
            offer={offer}
            value={value.wording_en}
            onChange={(wording_en) => onChange({ ...value, wording_en })}
          />
        </div>
      </div>
      <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
        {questWordingHelperText(offer)}
      </p>
    </div>
  );
}
