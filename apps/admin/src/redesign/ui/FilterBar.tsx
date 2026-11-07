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
  /**
   * Row layout. Both values paint 36px-tall controls (D1 / #4348). `36` is the
   * Withdraw board's tighter widths (170px selects, 280px search start); `40`
   * (the default) is the card's 160px / 240px widths — its old 40px height is
   * remapped to 36px.
   */
  height?: 36 | 40;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

// control-ok: D1 control-height 36px (h-9); 40 is remapped to this.
const SELECT = `box-border h-9 min-w-40 rounded-ggc-md border border-ggc-line bg-ggc-field px-2.5 font-ggc text-ggc-body text-ggc-ink ${FOCUS}`;
// control-ok: D1 control-height 36px, see above.
const SEARCH_BOX =
  "box-border flex h-9 items-center gap-2 rounded-ggc-md border border-ggc-line bg-ggc-field px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ggc-focus";

const FIELD_LABEL = "font-ggc text-ggc-caption text-ggc-ink-muted";

const ROW_36 = {
  row: "flex flex-wrap items-end gap-3",
  select: `box-border h-9 min-w-[170px] rounded-ggc-md border border-ggc-line bg-ggc-field px-2.5 font-ggc text-ggc-body text-ggc-ink ${FOCUS}`,
  searchLabel: "flex flex-[1_1_280px] flex-col gap-1",
  searchBox:
    "box-border flex h-9 items-center gap-2 rounded-ggc-md border border-ggc-line bg-ggc-field px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ggc-focus",
  // px-0.5 is the 2px the board's input keeps from the browser. The board's
  // placeholder grey, #757575, is 3.85:1 on the dark field; `ink-faint` is
  // the token pair at 5.44:1 and 6.03:1 (#5705).
  placeholder: "px-0.5 placeholder:text-ggc-ink-faint",
};

/**
 * The FilterBar card: the row above a list, in `role="search"`, with up to
 * three labelled selects, a search box that grows to fill the free width
 * (240px start, never under 200px) and More filters last. No card around it;
 * items wrap in source order and the row never scrolls sideways. Every control
 * is 36px high (D1); `height={40}` is ignored for height.
 */
export default function FilterBar({
  searchLabel,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  filters = [],
  onMoreFilters,
  divider = false,
  height = 40,
}: Props) {
  // Withdraw boards pass 36 for the tighter select/search widths; default 40
  // keeps the card's 160px / 240px widths — both at 36px high.
  const tight = height === 36;
  return (
    <div
      role="search"
      aria-label={searchLabel}
      className={
        tight
          ? ROW_36.row
          : `flex flex-wrap items-end gap-x-3 gap-y-2.5 pb-1 ${
              divider ? "border-ggc-line border-t pt-3" : "pt-0.5"
            }`
      }
    >
      {filters.map((filter) => (
        <label key={filter.label} className="flex flex-col gap-1">
          <span className={FIELD_LABEL}>{filter.label}</span>
          <select
            value={filter.value}
            onChange={(event) => filter.onChange(event.target.value)}
            className={tight ? ROW_36.select : SELECT}
          >
            {filter.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label
        className={
          tight
            ? ROW_36.searchLabel
            : "flex min-w-50 flex-[1_1_240px] flex-col gap-1"
        }
      >
        <span className={FIELD_LABEL}>Search</span>
        <span className={tight ? ROW_36.searchBox : SEARCH_BOX}>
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
            className={`font-ggc text-ggc-body text-ggc-ink h-full min-w-0 flex-1 border-0 bg-transparent outline-none ${
              tight ? ROW_36.placeholder : "placeholder:text-ggc-ink-faint"
            }`}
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
