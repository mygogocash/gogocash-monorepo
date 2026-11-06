"use client";

import { useRef, type KeyboardEvent } from "react";

/** Filed claims (Page 5). */
export const FILED_RANGES = ["7D", "30D", "90D", "All"] as const;
/** Score history (Page 3); the default is 6M. */
export const SCORE_RANGES = ["3M", "6M", "1Y", "All"] as const;

export type FiledRange = (typeof FILED_RANGES)[number];

type Props<T extends string> = {
  /**
   * The windows in order, as the board draws them: `FILED_RANGES`,
   * `SCORE_RANGES`, or up to six (page 10 draws six, page 15 five).
   */
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** The group's accessible name. */
  label?: string;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

/**
 * The RangeToggle card: a segmented time window (7D / 30D / 90D / All) on the
 * right of a list or chart title row. The selected option sits on `surface`
 * with `shadow-ggc-selected` and bold text. A radiogroup: one tab stop, the
 * arrow keys, Home and End move and select.
 *
 * On a narrow screen the options that do not fit move whole to a second row
 * of the track, which is never wider than its column and never scrolls
 * sideways (WCAG 2.2 Reflow; founder, 4 Nov 2026, #4350).
 */
export default function RangeToggle<T extends string>({
  options,
  value,
  onChange,
  label = "Time range",
}: Props<T>) {
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.indexOf(value);
  // With no match the first option keeps the group reachable by Tab.
  const tabStop = selectedIndex === -1 ? 0 : selectedIndex;

  function pick(index: number) {
    const next = options[index];
    optionRefs.current[index]?.focus();
    if (next !== value) onChange(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = options.length - 1;
    let index: number | null = null;
    if (NEXT_KEYS.has(event.key)) index = tabStop === last ? 0 : tabStop + 1;
    else if (PREVIOUS_KEYS.has(event.key))
      index = tabStop === 0 ? last : tabStop - 1;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = last;
    if (index === null) return;
    event.preventDefault();
    pick(index);
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="rounded-ggc-md border-ggc-line bg-ggc-subtle inline-flex max-w-full flex-wrap gap-0.5 border p-0.5"
    >
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={option}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === tabStop ? 0 : -1}
            onClick={() => pick(index)}
            // control-ok: our guide's segmented control, 30px options in a
            // 2px track with a 1px border, 36px overall (22 Oct 2026). A
            // wrapped row adds 32px; an option never breaks its words.
            className={`rounded-ggc-sm font-ggc text-ggc-body h-[30px] min-w-11 border-0 px-2.5 whitespace-nowrap ${
              selected
                ? "bg-ggc-surface text-ggc-ink shadow-ggc-selected font-bold"
                : "text-ggc-ink-muted bg-transparent font-medium"
            } ${FOCUS}`}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}
