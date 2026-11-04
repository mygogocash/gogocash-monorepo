"use client";

import type { Ref } from "react";

import { FrameIcon } from "../frame/frameIcons";

export type MemberFilterSelect = {
  label: string;
  value: string;
  /**
   * The first option, shown when nothing is picked: "All statuses". Left out
   * for a select that always has a pick, as the Date window does.
   */
  all?: string;
  options: readonly string[];
  onChange: (value: string) => void;
  /** Drawn, but nothing serves it yet: shown at rest, cannot be changed. */
  disabled?: boolean;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
const LABEL =
  "flex flex-col gap-1 font-ggc text-ggc-caption text-ggc-ink-muted";
// control-ok: the member board's 36px filter controls.
const SELECT = `box-border h-9 min-w-40 rounded-ggc-md border border-ggc-line bg-ggc-field px-2.5 font-ggc text-ggc-body text-ggc-ink ${FOCUS}`;
// control-ok: the member board's 36px filter controls.
const MORE =
  "inline-flex h-9 items-center gap-1.5 rounded-ggc-md border border-ggc-line bg-ggc-surface px-3 font-ggc text-ggc-body text-ggc-ink";

/**
 * The member board's row between a list's title and its rows (MemberC,
 * filtered): labelled selects, a search that takes the free width, and More
 * filters, drawn but with nothing behind it yet. `more={false}` for a list
 * the board draws without it.
 */
export default function MemberFilters({
  searchLabel,
  placeholder,
  search,
  onSearch,
  selects,
  more = true,
  searchRef,
}: {
  searchLabel: string;
  placeholder: string;
  search: string;
  onSearch: (value: string) => void;
  selects: readonly MemberFilterSelect[];
  more?: boolean;
  /** The search box, for a page that sends focus back to it (a pop-up's `returnFocus`). */
  searchRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div
      role="search"
      aria-label={searchLabel}
      className="flex flex-wrap items-end gap-x-3 gap-y-2.5 pt-0.5 pb-1"
    >
      {selects.map((select) => (
        <label key={select.label} className={LABEL}>
          {select.label}
          <select
            value={select.value}
            disabled={select.disabled}
            onChange={(event) => select.onChange(event.target.value)}
            className={SELECT}
          >
            {select.all !== undefined ? (
              <option value="">{select.all}</option>
            ) : null}
            {select.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label className={`${LABEL} min-w-[200px] flex-[1_1_240px]`}>
        Search
        <span
          className={`border-ggc-line bg-ggc-field rounded-ggc-md focus-within:outline-ggc-focus box-border flex h-9 items-center gap-2 border px-3 focus-within:outline-2 focus-within:outline-offset-2`}
        >
          <FrameIcon
            name="search"
            size={16}
            strokeWidth={2}
            className="text-ggc-ink-faint shrink-0"
          />
          <input
            ref={searchRef}
            type="search"
            aria-label={searchLabel}
            placeholder={placeholder}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            // px-0.5 and the 16px line are what the board's bare input keeps
            // from the browser and its 12px label.
            className="font-ggc text-ggc-body text-ggc-ink min-w-0 flex-auto border-0 bg-transparent px-0.5 leading-4 outline-none"
          />
        </span>
      </label>
      {/* Drawn with no further filters behind it yet: shown, does nothing. */}
      {more ? (
        <button type="button" aria-disabled="true" className={MORE}>
          <FrameIcon name="sliders" size={16} strokeWidth={2} />
          More filters
        </button>
      ) : null}
    </div>
  );
}
