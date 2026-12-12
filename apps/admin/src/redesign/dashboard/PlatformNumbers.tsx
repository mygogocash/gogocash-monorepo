import type { ReactNode } from "react";

import { isLoopoThemeOn } from "../loopoTheme";
import DeltaChip from "../ui/DeltaChip";
import KeepFocus, { KEEP_FOCUS_TARGET, keepFocusItem } from "../ui/KeepFocus";
import RangeToggle from "../ui/RangeToggle";
import { DashboardIcon } from "./dashboardIcons";
import CountryPicker from "../ui/CountryPicker";
import {
  DASHBOARD_RANGES,
  NOT_AVAILABLE,
  type CountryOption,
  type DashboardRangeLabel,
  type Delta,
  type KpiFrame,
} from "./dashboardModel";

const DELTA_INK: Record<Delta["direction"], string> = {
  up: "text-ggc-accent-strong",
  down: "text-ggc-danger",
  flat: "text-ggc-ink-faint",
};

const FRAME =
  "rounded-ggc-2xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col gap-1.5 border px-6 py-5 max-md:gap-1 max-md:px-3 max-md:py-3";

/**
 * A frame in the Loopo look (`loopo` piece), as Loopo's KPI card draws it
 * (`components/kpi-card.tsx`, Ingot UI, MIT): the label on the card, the
 * figure in an inner well, the card shadow under the hairline.
 */
const FRAME_LOOPO =
  "rounded-ggc-2xl border-ggc-line bg-ggc-surface shadow-ggc-selected flex min-w-0 flex-col gap-3 border p-3";
const LABEL_LOOPO = "text-ggc-body text-ggc-ink-muted px-1";
const WELL_LOOPO =
  "rounded-ggc-md bg-ggc-subtle flex min-w-0 flex-auto flex-col gap-1.5 p-3";

/**
 * The board's four number frames: one row of four, each at least as wide as
 * its own number, one height. That row needs about 960px; with less room
 * (a narrow window) they sit two to a row instead of running off the edge.
 * On a wide panel the four stretch across the row (#5707). The wrapper is the
 * container the row measures.
 */
const KPI_GRID =
  "grid grid-cols-2 items-stretch gap-4 @min-[960px]:grid-cols-[repeat(4,minmax(max-content,1fr))]";

/** "Up 8.2%" with its arrow, in the direction's ink. */
function DeltaText({ delta }: { delta: Delta }) {
  return (
    <span
      className={`text-ggc-caption flex items-center gap-1 font-medium ${DELTA_INK[delta.direction]}`}
    >
      <DashboardIcon name={delta.direction} size={14} />
      {delta.text}
    </span>
  );
}

/** The change line: Loopo's pill under the look, the board's words otherwise. */
function Change({ delta }: { delta: Delta }) {
  return isLoopoThemeOn() ? (
    <DeltaChip direction={delta.direction}>{delta.text}</DeltaChip>
  ) : (
    <DeltaText delta={delta} />
  );
}

/**
 * A frame's figure. One line is the board's big number with its change
 * under it. Money in more than one currency (D22) is one smaller line per
 * currency, each with its own unit and change, and never one total.
 */
function FrameFigure({ frame }: { frame: KpiFrame }) {
  const [only] = frame.lines;
  if (!only) {
    return (
      <span className="text-ggc-stat text-ggc-ink-faint font-bold">
        {NOT_AVAILABLE}
      </span>
    );
  }
  if (frame.lines.length === 1) {
    return (
      <>
        <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 tabular-nums">
          <span className="text-ggc-stat-large text-ggc-ink font-bold">
            {only.value}
          </span>
          <span className="text-ggc-body text-ggc-ink-muted">{only.unit}</span>
        </span>
        {only.delta ? <Change delta={only.delta} /> : null}
      </>
    );
  }
  return (
    <ul
      aria-label={`${frame.label} by currency`}
      className="m-0 flex list-none flex-col gap-1.5 p-0"
    >
      {frame.lines.map((line) => (
        <li
          key={line.key}
          className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums"
        >
          <span className="text-ggc-stat text-ggc-ink font-bold">
            {line.value}
          </span>
          <span className="text-ggc-body text-ggc-ink-muted">{line.unit}</span>
          {line.delta ? <Change delta={line.delta} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** The four number frames, one height per row. */
export function KpiFrames({ frames }: { frames: readonly KpiFrame[] }) {
  const loopo = isLoopoThemeOn();
  return (
    <div className="@container">
      <div className={KPI_GRID}>
        {frames.map((frame) =>
          loopo ? (
            <div key={frame.key} className={FRAME_LOOPO}>
              <span className={LABEL_LOOPO}>{frame.label}</span>
              <div className={WELL_LOOPO}>
                <FrameFigure frame={frame} />
              </div>
            </div>
          ) : (
            <div key={frame.key} className={FRAME}>
              <span className="text-ggc-body text-ggc-ink-muted">
                {frame.label}
              </span>
              <FrameFigure frame={frame} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** The frames' place while the numbers load: same shape, no motion. */
export function KpiFramesLoading() {
  return (
    <div className="@container">
      <div role="status" className={KPI_GRID}>
        <span className="sr-only">Loading the platform numbers</span>
        {[0, 1, 2, 3].map((n) => (
          <div key={n} aria-hidden="true" className={FRAME}>
            <span className="rounded-ggc-sm bg-ggc-subtle h-5 w-28" />
            <span className="rounded-ggc-sm bg-ggc-subtle h-9 w-36" />
            <span className="rounded-ggc-sm bg-ggc-subtle h-4 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

type Props = {
  range: DashboardRangeLabel;
  onRangeChange: (range: DashboardRangeLabel) => void;
  market: string;
  onMarketChange: (market: string) => void;
  countries: readonly CountryOption[];
  allCountriesLabel: string;
  /**
   * "Last 30 days, … against the same dates one period earlier."; empty until
   * loaded.
   */
  sentence: string;
  children: ReactNode;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * "How the platform did" (board 1A): the title and its range sentence, the
 * Country picker and the range toggle, then whatever the page puts under them.
 *
 * Focus (checklist rule 8): when a control under the title leaves while it has
 * focus (Try again, as its read starts over a first read that failed),
 * `KeepFocus` moves focus to the title, never to the page body (#5798 review
 * round 1, M2's sibling).
 */
export default function PlatformNumbers({
  range,
  onRangeChange,
  market,
  onMarketChange,
  countries,
  allCountriesLabel,
  sentence,
  children,
}: Props) {
  const countryName =
    countries.find((country) => country.code === market)?.name ?? "";
  return (
    <section
      aria-labelledby="dashboard-kpi-title"
      className="flex flex-col gap-2.5"
    >
      <KeepFocus className="contents">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div
            className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5"
            {...keepFocusItem("title")}
          >
            <h2
              id="dashboard-kpi-title"
              tabIndex={-1}
              {...KEEP_FOCUS_TARGET}
              className={`text-ggc-card-title text-ggc-ink rounded-ggc-md m-0 font-bold ${FOCUS}`}
            >
              How the platform did
            </h2>
            {sentence ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
                {countryName ? `${countryName} · ${sentence}` : sentence}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CountryPicker
              countries={countries}
              value={market}
              onChange={onMarketChange}
              allLabel={allCountriesLabel}
            />
            <RangeToggle
              options={DASHBOARD_RANGES}
              value={range}
              onChange={onRangeChange}
            />
          </div>
        </div>
        {children}
      </KeepFocus>
    </section>
  );
}
