import type { ReactNode } from "react";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import { isLoopoThemeOn } from "../loopoTheme";
import CountUp from "./CountUp";
import { riseProps, useRiseOnce } from "./riseOnce";

/** The `chart-*` tokens: swatches and bar segments only, never text. */
export type ChartColor =
  "green" | "blue" | "grey" | "mint" | "red" | "gold" | "violet";

const CHART_FILL: Record<ChartColor, string> = {
  green: "bg-ggc-chart-green",
  blue: "bg-ggc-chart-blue",
  grey: "bg-ggc-chart-grey",
  mint: "bg-ggc-chart-mint",
  red: "bg-ggc-chart-red",
  gold: "bg-ggc-chart-gold",
  violet: "bg-ggc-chart-violet",
};

export type SummaryTotal = {
  label: string;
  value: ReactNode;
  unit: string;
  /** The breakdown on the number's line, e.g. "7 to send · 12 submitted". */
  sub?: ReactNode;
  /** What a screen reader reads for the bar, e.g. "To send 7, submitted 12". */
  barLabel?: string;
  /**
   * Each segment's width is its share of the segments' sum. Leave out for a
   * frame with no bar (Page 2's Pending frame carries a `foot` line instead).
   */
  segments?: readonly { value: number; color: ChartColor }[];
  /** One caption line under the number line, e.g. "Oldest waiting since …". */
  foot?: ReactNode;
  /**
   * Page 2: the whole frame is a button that opens its filtered view (no
   * action button). `label` names what a press does and is the frame's
   * accessible name.
   */
  open?: FrameOpen;
};

/** A frame that opens a view instead of toggling a filter (Page 2). */
export type FrameOpen = { label: string; onOpen: () => void };

export type SummaryType = {
  key: string;
  label: string;
  color: ChartColor;
  value: ReactNode;
  /** "claim" for 1, "claims" otherwise. */
  unit: string;
  sub?: ReactNode;
  /** A share percent at the right of the label line (Page 4). */
  pct?: string;
  /** The title when not pressed: what a press does, "Show only paid claims". */
  title: string;
  /** The title when pressed: "Show all open claims". */
  pressedTitle: string;
  /**
   * Page 2: the frame opens a view rather than toggling a filter. It renders
   * as a plain button named by `open.label`, never `aria-pressed`.
   */
  open?: FrameOpen;
};

type Props = {
  /** Row 1: the big frames, two per row at 900px. */
  totals: readonly SummaryTotal[];
  /** Row 2: one small frame per state, in flow order. */
  types?: readonly SummaryType[];
  /** The pressed small frame, or null for the open view. */
  pressedKey?: string | null;
  /** Called with the frame's key; the page clears the filter on a second press. */
  onToggle?: (key: string) => void;
  /** Small-frame minimum column: 180 on Page 5, 220 (the default) on Page 4. */
  typeMinWidth?: 180 | 220;
  /**
   * The frames are the answer to an action (a preview, a dry run, an apply):
   * drawn at once, never counted, so no motion delays the answer.
   */
  still?: boolean;
};

const FRAME = "rounded-ggc-2xl border bg-ggc-surface min-w-0";
const FRAME_BUTTON =
  "font-ggc cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * A big frame in the Loopo look (`loopo` piece), as Loopo's KPI card draws it
 * (`components/kpi-card.tsx`, Ingot UI, MIT): the label on the card and the
 * figure, its foot and its bar in an inner well, the card shadow under the
 * hairline.
 */
const TOTAL_LOOPO = "gap-3 p-3 shadow-ggc-selected";
const TOTAL_LABEL_LOOPO = "text-ggc-body text-ggc-ink-muted px-1";
const TOTAL_WELL_LOOPO =
  "rounded-ggc-md bg-ggc-subtle flex min-w-0 flex-auto flex-col gap-1.5 p-3";

const TYPE_COLUMNS = {
  180: "grid-cols-[repeat(auto-fit,minmax(180px,1fr))]",
  220: "grid-cols-[repeat(auto-fit,minmax(220px,1fr))]",
};

function NumberLine({
  value,
  unit,
  sub,
  large,
  still,
}: {
  value: ReactNode;
  unit: string;
  sub?: ReactNode;
  large: boolean;
  still: boolean;
}) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
      <span
        className={`${large ? "text-ggc-stat-large" : "text-ggc-stat"} text-ggc-ink font-bold`}
      >
        {!still && isAdminDesignMixOn("motion-extras") ? (
          <CountUp value={value} />
        ) : (
          value
        )}
      </span>
      <span className="text-ggc-body text-ggc-ink-muted">{unit}</span>
      {sub ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{sub}</span>
      ) : null}
    </span>
  );
}

function CompositionBar({
  label,
  segments,
}: Required<Pick<SummaryTotal, "segments">> & { label: string }) {
  const sum = segments.reduce((total, s) => total + Math.max(0, s.value), 0);
  return (
    <span
      role="img"
      aria-label={label}
      className="rounded-ggc-pill mt-2.5 flex h-2 w-full gap-0.5 overflow-hidden"
    >
      {sum > 0
        ? segments.map((segment, index) =>
            segment.value > 0 ? (
              <span
                key={index}
                className={CHART_FILL[segment.color]}
                style={{ width: `${(segment.value / sum) * 100}%` }}
              />
            ) : null,
          )
        : null}
    </span>
  );
}

/**
 * The SummaryFrames card: big total frames with a composition bar, then one
 * toggle frame per state that filters the list. Frames in a row share one
 * height. A pressed frame is `aria-pressed` with the `accent` border, ring and
 * `accent-tint` fill, and its title says what the next press does.
 */
export default function SummaryFrames({
  totals,
  types,
  pressedKey = null,
  onToggle,
  typeMinWidth = 220,
  still = false,
}: Props) {
  const wave = useRiseOnce(totals.length + (types?.length ?? 0));
  // An action's answer never rises: nothing may delay it.
  const rise = still ? { rise: false, start: 0 } : wave;
  const loopo = isLoopoThemeOn();
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-stretch gap-4">
        {totals.map((total, index) => {
          const { className: riseClass, style } = riseProps(rise, index);
          const frame = `${FRAME} border-ggc-line text-ggc-ink flex flex-col ${loopo ? TOTAL_LOOPO : "gap-1.5 px-6 py-5"}${riseClass ? ` ${riseClass}` : ""}`;
          const body = loopo ? (
            <>
              <span className={TOTAL_LABEL_LOOPO}>{total.label}</span>
              <span className={TOTAL_WELL_LOOPO}>
                <NumberLine
                  value={total.value}
                  unit={total.unit}
                  sub={total.sub}
                  large
                  still={still}
                />
                {total.foot ? (
                  <span className="text-ggc-caption text-ggc-ink-faint mt-2 tabular-nums">
                    {total.foot}
                  </span>
                ) : null}
                {total.segments ? (
                  <CompositionBar
                    label={total.barLabel ?? total.label}
                    segments={total.segments}
                  />
                ) : null}
              </span>
            </>
          ) : (
            <>
              <span className="text-ggc-body text-ggc-ink-muted">
                {total.label}
              </span>
              <NumberLine
                value={total.value}
                unit={total.unit}
                sub={total.sub}
                large
                still={still}
              />
              {total.foot ? (
                <span className="text-ggc-caption text-ggc-ink-faint mt-2 tabular-nums">
                  {total.foot}
                </span>
              ) : null}
              {total.segments ? (
                <CompositionBar
                  label={total.barLabel ?? total.label}
                  segments={total.segments}
                />
              ) : null}
            </>
          );
          return total.open ? (
            <button
              key={total.label}
              type="button"
              aria-label={total.open.label}
              title={total.open.label}
              onClick={total.open.onOpen}
              className={`${frame} ${FRAME_BUTTON}`}
              style={style}
            >
              {body}
            </button>
          ) : (
            <div key={total.label} className={frame} style={style}>
              {body}
            </div>
          );
        })}
      </div>
      {types && types.length > 0 ? (
        <div
          className={`grid items-stretch gap-4 ${TYPE_COLUMNS[typeMinWidth]}`}
        >
          {types.map((type, index) => {
            const { className: riseClass, style } = riseProps(
              rise,
              totals.length + index,
            );
            const pressed = pressedKey === type.key;
            const look = pressed
              ? "border-ggc-accent bg-ggc-accent-tint ring-1 ring-ggc-accent"
              : "border-ggc-line";
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className={`mt-[5px] h-2.5 w-2.5 shrink-0 rounded-[3px] ${CHART_FILL[type.color]}`}
                />
                <span className="flex min-w-0 flex-auto flex-col gap-0.5">
                  <span className="text-ggc-body text-ggc-ink-muted flex items-baseline justify-between gap-2">
                    <span>{type.label}</span>
                    {type.pct ? (
                      <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
                        {type.pct}
                      </span>
                    ) : null}
                  </span>
                  <NumberLine
                    value={type.value}
                    unit={type.unit}
                    sub={type.sub}
                    large={false}
                    still={still}
                  />
                </span>
              </>
            );
            const frame = `${FRAME} ${look} text-ggc-ink flex items-start gap-3 px-5 py-4 text-left${riseClass ? ` ${riseClass}` : ""}`;
            if (type.open) {
              return (
                <button
                  key={type.key}
                  type="button"
                  aria-label={type.open.label}
                  title={type.open.label}
                  onClick={type.open.onOpen}
                  className={`${frame} ${FRAME_BUTTON}`}
                  style={style}
                >
                  {body}
                </button>
              );
            }
            return onToggle ? (
              <button
                key={type.key}
                type="button"
                aria-pressed={pressed}
                title={pressed ? type.pressedTitle : type.title}
                onClick={() => onToggle(type.key)}
                className={`${frame} focus-visible:outline-ggc-focus font-ggc focus-visible:outline-2 focus-visible:outline-offset-2`}
                style={style}
              >
                {body}
              </button>
            ) : (
              <div key={type.key} className={frame} style={style}>
                {body}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
