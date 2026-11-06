"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { AdminV2CountryRegionGroup } from "@gogocash/contracts";

import { FrameIcon } from "../frame/frameIcons";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import {
  andList,
  toggleCountry,
  toggleRegion,
  toggleWorldwide,
  type CountryChoice,
} from "./createBrandModel";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * Countries, design A (board 6.5, owner 23 Oct 2026): one box with a short
 * summary; the list opens under it, grouped by region, with search,
 * Worldwide first (it stands alone) and Select all per region. Esc closes
 * the list and puts focus back on the box.
 */
export default function CountriesField({
  regions,
  value,
  onChange,
  allowWorldwide,
  help,
  disabled = false,
  nameOf,
}: {
  /** From `GET /admin/countries-with-regions`, only the admin's markets. */
  regions: readonly AdminV2CountryRegionGroup[];
  value: CountryChoice;
  onChange: (next: CountryChoice) => void;
  /** Only head office and region leads change a worldwide brand. */
  allowWorldwide: boolean;
  help: string;
  disabled?: boolean;
  nameOf: (code: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const labelId = useId();
  const helpId = useId();
  const empty = !value.worldwide && value.codes.length === 0;
  const count = value.worldwide
    ? "Worldwide"
    : empty
      ? "No countries yet"
      : `${value.codes.length} ${value.codes.length === 1 ? "country" : "countries"}`;
  const names = value.worldwide
    ? "Every country"
    : value.codes.length > 3
      ? `${value.codes.slice(0, 3).map(nameOf).join(", ")} and ${value.codes.length - 3} more`
      : andList(value.codes.map(nameOf));
  const q = query.trim().toLowerCase();

  const close = () => {
    setOpen(false);
    boxRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  };

  return (
    <div className="flex flex-col gap-1.5" onKeyDown={onKeyDown}>
      <span id={labelId} className="text-ggc-body text-ggc-ink font-medium">
        Countries
      </span>
      <button
        ref={boxRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelId}
        aria-describedby={helpId}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        className={`rounded-ggc-md bg-ggc-field flex min-h-9 w-full items-center gap-2 border px-3 py-1.5 text-left disabled:cursor-not-allowed ${
          empty && !disabled
            ? "border-ggc-danger ring-ggc-danger ring-1"
            : "border-ggc-line-strong"
        } ${FOCUS}`}
      >
        <span className="text-ggc-body text-ggc-ink font-medium">{count}</span>
        {names ? (
          <span className="text-ggc-body text-ggc-ink-muted min-w-0 flex-1 truncate">
            {names}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <FrameIcon
          name="chevronDown"
          size={18}
          className="text-ggc-ink-muted"
        />
      </button>
      <span
        id={helpId}
        className={`text-ggc-caption ${empty && !disabled ? "text-ggc-danger" : "text-ggc-ink-muted"}`}
      >
        {help}
      </span>
      {open ? (
        <div
          id={listId}
          role="group"
          aria-label="Pick countries"
          className="rounded-ggc-xl border-ggc-line flex flex-col gap-3 border px-4 py-3"
        >
          <FormField
            label="Search countries"
            hideLabel
            type="search"
            placeholder="Search countries"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {allowWorldwide && (!q || "worldwide".includes(q)) ? (
            <label className="text-ggc-body text-ggc-ink flex items-center gap-2 font-bold">
              <input
                type="checkbox"
                className="size-4"
                checked={value.worldwide}
                onChange={() => onChange(toggleWorldwide(value))}
              />
              Worldwide
              <span className="text-ggc-caption text-ggc-ink-muted font-normal">
                Every country
              </span>
            </label>
          ) : null}
          {regions.map((region) => {
            const codes = region.countries.map((c) => c.iso2);
            const shown = region.countries.filter(
              (c) => !q || c.name.toLowerCase().includes(q),
            );
            if (shown.length === 0) return null;
            const picked = codes.filter((code) =>
              value.codes.includes(code),
            ).length;
            const all = picked === codes.length;
            return (
              <fieldset
                key={region.slug}
                className="border-ggc-line m-0 flex flex-col gap-2 border-0 border-t p-0 pt-3"
              >
                <legend className="sr-only">{region.label}</legend>
                <div className="flex items-center gap-3">
                  <span className="text-ggc-body text-ggc-ink font-bold">
                    {region.label}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
                    {picked} of {codes.length}
                  </span>
                  <Button
                    variant="text"
                    className="ml-auto"
                    aria-label={`${all ? "Clear" : "Select all"} in ${region.label}`}
                    onClick={() => onChange(toggleRegion(value, codes))}
                  >
                    {all ? "Clear" : "Select all"}
                  </Button>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {shown.map((country) => (
                    <label
                      key={country.iso2}
                      className="text-ggc-body text-ggc-ink flex items-center gap-2"
                    >
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={value.codes.includes(country.iso2)}
                        onChange={() =>
                          onChange(toggleCountry(value, country.iso2))
                        }
                      />
                      {country.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
          <span>
            <Button variant="secondary" onClick={close}>
              Done
            </Button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
