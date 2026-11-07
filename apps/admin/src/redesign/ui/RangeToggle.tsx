"use client";

import { bangkokDayKey, bangkokMidnight } from "@gogocash/contracts";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";

import Button from "./Button";
import FormField from "./FormField";
import {
  focusedByKeyboard,
  revealInStrip,
  STRIP_ITEM_FOCUS,
  STRIP_SCROLL,
  useStripEdges,
} from "./phoneStrip";

/** Filed claims (Page 5). */
export const FILED_RANGES = ["7D", "30D", "90D", "All"] as const;
/** Score history (Page 3); the default is 6M. */
export const SCORE_RANGES = ["3M", "6M", "1Y", "All"] as const;

export type FiledRange = (typeof FILED_RANGES)[number];

/**
 * The calendar months pages 10 and 15 draw after their day windows. Like the
 * other windows, each one's label is its id.
 */
export const MONTH_PERIODS = ["This month", "Last month"] as const;

export type MonthPeriod = (typeof MONTH_PERIODS)[number];

/**
 * A window as its first and last Bangkok day, `YYYY-MM-DD`, both included:
 * what the API's `custom:<from>:<to>` reads.
 */
export type PeriodDays = { from: string; to: string };

/** Bangkok keeps no daylight saving, so every Bangkok day is 24 hours. */
const DAY_MS = 86_400_000;

/**
 * This month is Bangkok's 1st up to Bangkok's today; Last month is the whole
 * Bangkok month before it. Read on Bangkok's calendar on every viewer's
 * clock: at 00:30 on 1 November in Bangkok, This month is November even where
 * the viewer's clock still says 31 October. Null for an unreadable `now`.
 */
export function monthPeriodDays(
  period: MonthPeriod,
  now: Date | number,
): PeriodDays | null {
  const today = bangkokDayKey(now);
  const dayStart = bangkokMidnight(now);
  if (today === null || dayStart === null) return null;
  if (period === "This month") {
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  // 00:00 in Bangkok on this month's 1st; the instant before it is the last
  // Bangkok day of the month before.
  const monthStart = dayStart - (Number(today.slice(8, 10)) - 1) * DAY_MS;
  const lastDay = bangkokDayKey(monthStart - 1);
  if (lastDay === null) return null;
  return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
}

/** "15/10/2026" from the day key "2026-10-15". */
function dayWords(day: string): string {
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}

/** "01/10/2026 to 15/10/2026", or "01/11/2026" for a range of one day. */
export function periodDaysWords(days: PeriodDays): string {
  const from = dayWords(days.from);
  const to = dayWords(days.to);
  return from === to ? to : `${from} to ${to}`;
}

/**
 * The words a custom range is refused with. "Choose a date that exists." and
 * "The period cannot end before it starts." are the referral program's period
 * words (`PERIOD_HELP`); "A custom range needs both dates." is this card's.
 */
export const CUSTOM_RANGE_WORDS = {
  bothDays: "A custom range needs both dates.",
  realDay: "Choose a date that exists.",
  beforeFloor: "Choose a date on or after 01/01/2000.",
  endBeforeStart: "The period cannot end before it starts.",
} as const;

/**
 * The first day a custom range may start or end on. It lies before any
 * GoGoCash numbers, and it catches a year typed short: Chrome reads
 * 15/10/202 as the whole day 0202-10-15. There is no future cap, because
 * the dashboard API takes any later day.
 */
export const CUSTOM_RANGE_FLOOR = "2000-01-01";

type RangeBox = "from" | "to";

type CustomRangeCheck =
  { days: PeriodDays } | { problem: string; field: RangeBox };

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A real calendar day written exactly `YYYY-MM-DD`: no spaces, four-digit
 * years from 0100. Judged on no clock, as the API's `parseBangkokDate` does,
 * so a day a viewer's calendar skipped (30/12/2011 in Apia) is still a day.
 */
function isDayKey(text: string): boolean {
  const match = DAY_KEY.exec(text);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
}

/**
 * A custom range's days, or the words that refuse it and the box to fix,
 * From first: each box read (`unreadable` marks a box the browser could not
 * read, such as a half-typed day or 31/02, which a date box reports as ""),
 * filled, a real day, and not before `CUSTOM_RANGE_FLOOR`; then the first
 * day not after the last. One day is a range. The text is checked as it is,
 * never trimmed.
 */
export function checkCustomRange(
  from: string,
  to: string,
  unreadable: Partial<Record<RangeBox, boolean>> = {},
): CustomRangeCheck {
  for (const [field, text] of [
    ["from", from],
    ["to", to],
  ] as const) {
    if (unreadable[field])
      return { problem: CUSTOM_RANGE_WORDS.realDay, field };
    if (!text) return { problem: CUSTOM_RANGE_WORDS.bothDays, field };
    if (!isDayKey(text)) return { problem: CUSTOM_RANGE_WORDS.realDay, field };
    if (text < CUSTOM_RANGE_FLOOR) {
      return { problem: CUSTOM_RANGE_WORDS.beforeFloor, field };
    }
  }
  // Two real `YYYY-MM-DD` days sort as their text does.
  if (to < from) {
    return { problem: CUSTOM_RANGE_WORDS.endBeforeStart, field: "to" };
  }
  return { days: { from, to } };
}

type CustomRange = {
  /**
   * The custom range in use, or null while a window is picked. While it is
   * set no window reads as picked, and picking any window calls `onChange`.
   */
  value: PeriodDays | null;
  /** Called once with the checked days when the admin applies them. */
  onChange: (days: PeriodDays) => void;
};

type Props<T extends string> = {
  /**
   * The windows in order, as the board draws them: `FILED_RANGES`,
   * `SCORE_RANGES`, or up to six (page 10 draws six, page 15 five), with
   * `MONTH_PERIODS` for This month and Last month.
   */
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** The group's accessible name. */
  label?: string;
  /**
   * A free range after the windows (pages 10 and 15): a Custom range button
   * that opens From and To day boxes. Leave it out for windows only.
   */
  custom?: CustomRange;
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
 * From 768px up, the options that do not fit move whole to a second row of
 * the track, which is never wider than its column and never scrolls sideways
 * (WCAG 2.2 Reflow; founder, 4 Nov 2026, #4350). Below 768px the track is one
 * row that scrolls sideways inside its own box, so the page's work stays
 * high on a phone (#5707, ux-audit item 23). There the track sits in a box
 * whose least width is 0, so it never holds its column wider than the
 * column's own place, wherever a page puts it; a fade shows only on an end
 * that hides more options; the checked option scrolls into view on mount
 * and on a new value, and an option scrolls into view on keyboard focus
 * (never on a press's focus, which would move it from under the finger
 * before the click); and a focus ring sits inside its option,
 * since the scroll box clips the ring's top and bottom (`phoneStrip.ts`).
 *
 * With `custom`, a 36px Custom range button follows the track and opens From
 * and To day boxes under it. Apply (or Enter in a box) checks the range;
 * Escape, Cancel and a good range close the boxes and put focus back on the
 * button. Picking a window closes them too.
 */
export default function RangeToggle<T extends string>({
  options,
  value,
  onChange,
  label = "Time range",
  custom,
}: Props<T>) {
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const {
    stripRef: trackRef,
    measure,
    edges,
  } = useStripEdges<HTMLDivElement>();
  const [customOpen, setCustomOpen] = useState(false);
  // A custom range in use leaves every window unpicked.
  const selectedIndex = custom?.value ? -1 : options.indexOf(value);
  // With no match the first option keeps the group reachable by Tab.
  const tabStop = selectedIndex === -1 ? 0 : selectedIndex;

  // On a phone the checked option may start past the track's visible end:
  // Product access opens on "Everyone", its last option.
  useEffect(() => {
    const track = trackRef.current;
    const option = optionRefs.current[selectedIndex];
    if (track && option) revealInStrip(track, option);
  }, [selectedIndex, trackRef]);

  function pick(index: number) {
    optionRefs.current[index]?.focus();
    // A window replaces the range being typed: close the boxes, drop it.
    setCustomOpen(false);
    if (index !== selectedIndex) onChange(options[index]);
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

  const track = (
    // Below 768px: one minmax(0,1fr) column, so this box's least width is 0
    // and the track's one row never sets its parent's least width (review
    // round 1, M1). From 768px it is `contents`: the track lays out as
    // before.
    <div className="contents max-md:inline-grid max-md:grid-cols-1">
      <div
        ref={trackRef}
        role="radiogroup"
        aria-label={label}
        data-edges={edges}
        onKeyDown={onKeyDown}
        onScroll={measure}
        className={`rounded-ggc-md border-ggc-line bg-ggc-subtle inline-flex max-w-full flex-wrap gap-0.5 border p-0.5 max-md:flex-nowrap ${STRIP_SCROLL}`}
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
              onFocus={(event) => {
                // Keyboard focus only (review round 2, M1): a press focuses
                // on mousedown, and a scroll before mouseup loses its click.
                // A picked option scrolls clear once its value is set.
                const box = trackRef.current;
                const option = event.currentTarget;
                if (box && focusedByKeyboard(option)) {
                  revealInStrip(box, option);
                }
              }}
              // control-ok: our guide's segmented control, 30px options in a
              // 2px track with a 1px border, 36px overall (22 Oct 2026). A
              // wrapped row adds 32px; an option never breaks its words.
              className={`rounded-ggc-sm font-ggc text-ggc-body h-[30px] min-w-11 shrink-0 border-0 px-2.5 whitespace-nowrap ${
                selected
                  ? "bg-ggc-surface text-ggc-ink shadow-ggc-selected font-bold"
                  : "text-ggc-ink-muted bg-transparent font-medium"
              } ${FOCUS} ${STRIP_ITEM_FOCUS}`}
            >
              {option}
            </button>
          );
        })}
      </div>
    </div>
  );

  if (!custom) return track;
  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
      {track}
      <CustomRangeBox
        custom={custom}
        open={customOpen}
        onOpenChange={setCustomOpen}
      />
    </div>
  );
}

/** The Custom range button and the From and To day boxes it opens. */
function CustomRangeBox({
  custom,
  open,
  onOpenChange,
}: {
  custom: CustomRange;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const boxId = `${id}-box`;
  const fromId = `${id}-from`;
  const toId = `${id}-to`;
  const refusalId = `${id}-refusal`;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [refusal, setRefusal] = useState<{
    problem: string;
    field: RangeBox;
  } | null>(null);
  // Where focus goes once React has drawn the change that asked for it, so
  // the button already names the days and says it is closed, and a refused
  // box is already marked, when a screen reader reads them.
  const focusNext = useRef<"button" | RangeBox | null>(null);

  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    if (next === "button") buttonRef.current?.focus();
    else document.getElementById(next === "from" ? fromId : toId)?.focus();
  });

  function openBox() {
    setFrom(custom.value?.from ?? "");
    setTo(custom.value?.to ?? "");
    setRefusal(null);
    focusNext.current = "from";
    onOpenChange(true);
  }

  function close() {
    setRefusal(null);
    focusNext.current = "button";
    onOpenChange(false);
  }

  /** A box the browser could not read: its digits stay, its value is "". */
  function unreadable(inputId: string): boolean {
    const box = document.getElementById(inputId);
    return box instanceof HTMLInputElement && box.validity.badInput;
  }

  function apply() {
    const check = checkCustomRange(from, to, {
      from: unreadable(fromId),
      to: unreadable(toId),
    });
    if ("problem" in check) {
      setRefusal(check);
      focusNext.current = check.field;
      return;
    }
    close();
    custom.onChange(check.days);
  }

  function onBoxKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (
      event.key === "Enter" &&
      event.target instanceof HTMLInputElement
    ) {
      event.preventDefault();
      apply();
    }
  }

  const days = custom.value ? periodDaysWords(custom.value) : null;
  return (
    <>
      <Button
        ref={buttonRef}
        variant="secondary"
        size="header"
        icon="calendar"
        aria-expanded={open}
        aria-controls={open ? boxId : undefined}
        aria-label={days ? `Custom range, ${days}` : undefined}
        onClick={() => (open ? close() : openBox())}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open) return;
          event.preventDefault();
          close();
        }}
      >
        {days ?? "Custom range"}
      </Button>
      {open ? (
        <div
          id={boxId}
          role="group"
          aria-label="Custom range"
          onKeyDown={onBoxKeyDown}
          className="flex basis-full flex-wrap items-end gap-3"
        >
          <FormField
            label="From"
            id={fromId}
            type="date"
            className="w-40"
            value={from}
            min={CUSTOM_RANGE_FLOOR}
            state={refusal?.field === "from" ? "invalid" : "default"}
            aria-describedby={refusal?.field === "from" ? refusalId : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setFrom(event.target.value);
              setRefusal(null);
            }}
          />
          <FormField
            label="To"
            id={toId}
            type="date"
            className="w-40"
            value={to}
            // The picker offers no day before From (or the floor); a typed
            // one is refused.
            min={from > CUSTOM_RANGE_FLOOR ? from : CUSTOM_RANGE_FLOOR}
            state={refusal?.field === "to" ? "invalid" : "default"}
            aria-describedby={refusal?.field === "to" ? refusalId : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setTo(event.target.value);
              setRefusal(null);
            }}
          />
          <div className="flex gap-2">
            <Button variant="primary" size="md" onClick={apply}>
              Apply
            </Button>
            <Button variant="secondary" size="md" onClick={close}>
              Cancel
            </Button>
          </div>
          {refusal ? (
            <p
              id={refusalId}
              role="alert"
              className="text-ggc-body text-ggc-danger m-0 basis-full"
            >
              {refusal.problem}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
