"use client";

import { FrameIcon } from "../frame/frameIcons";
import Button from "./Button";

export type FilterBarOption = { value: string; label: string };

export type FilterBarSelect = {
  /** The visible label above the select: "Status", "Partner", "Brand". */
  label: string;
  value: string;
  options: readonly FilterBarOption[];
  onChange: (value: string) => void;
};

/** Up to three labelled selects; any other filter goes behind More filters. */
export type FilterBarSelects =
  | readonly []
  | readonly [FilterBarSelect]
  | readonly [FilterBarSelect, FilterBarSelect]
  | readonly [FilterBarSelect, FilterBarSelect, FilterBarSelect];

type Props = {
  /** Names the row and the search box: "Search claims". */
  searchLabel: string;
  /** Says what the box matches: "Order ID, member, email or brand". */
  searchPlaceholder: string;
  searchValue: string;
  onSearchChange: (value: string) => void;
  filters?: FilterBarSelects;
  /** Shows "More filters" last in the row. */
  onMoreFilters?: () => void;
  /**
   * A `line` hairline above the row. Off by default: the card and the
   * approved boards draw the row with no divider.
   */
  divider?: boolean;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

// The guide's `control-height` (40px), not the legacy ladder.
// control-ok: guide control-height, see above.
const SELECT = `box-border h-10 min-w-40 rounded-ggc-md border border-ggc-line bg-ggc-field px-2.5 font-ggc text-ggc-body text-ggc-ink ${FOCUS}`;
// control-ok: guide control-height, see above.
const SEARCH_BOX =
  "box-border flex h-10 items-center gap-2 rounded-ggc-md border border-ggc-line bg-ggc-field px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ggc-focus";

const FIELD_LABEL = "font-ggc text-ggc-caption text-ggc-ink-muted";

/**
 * The FilterBar card: the row above a list, in `role="search"`, with up to
 * three labelled selects, a search box that grows to fill the free width
 * (240px start, never under 200px) and More filters last. No card around it;
 * items wrap in source order and the row never scrolls sideways.
 */
export default function FilterBar({
  searchLabel,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  filters = [],
  onMoreFilters,
  divider = false,
}: Props) {
  return (
    <div
      role="search"
      aria-label={searchLabel}
      className={`flex flex-wrap items-end gap-x-3 gap-y-2.5 pb-1 ${
        divider ? "border-ggc-line border-t pt-3" : "pt-0.5"
      }`}
    >
      {filters.map((filter) => (
        <label key={filter.label} className="flex flex-col gap-1">
          <span className={FIELD_LABEL}>{filter.label}</span>
          <select
            value={filter.value}
            onChange={(event) => filter.onChange(event.target.value)}
            className={SELECT}
          >
            {filter.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label className="flex min-w-50 flex-[1_1_240px] flex-col gap-1">
        <span className={FIELD_LABEL}>Search</span>
        <span className={SEARCH_BOX}>
          <FrameIcon
            name="search"
            size={16}
            strokeWidth={2}
            className="text-ggc-ink-faint shrink-0"
          />
          <input
            type="search"
            aria-label={searchLabel}
            placeholder={searchPlaceholder}
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            className="font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint h-full min-w-0 flex-1 border-0 bg-transparent outline-none"
          />
        </span>
      </label>
      {onMoreFilters ? (
        <Button variant="secondary" icon="sliders" onClick={onMoreFilters}>
          More filters
        </Button>
      ) : null}
    </div>
  );
}
