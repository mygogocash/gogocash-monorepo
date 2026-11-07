"use client";

import { useState, type ReactNode } from "react";

import { DashboardIcon } from "../dashboard/dashboardIcons";
import type { Delta } from "../dashboard/dashboardModel";
import { EMPTY_VALUE } from "../format";
import { ButtonLink } from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  ALL_TIME,
  CARD_LABELS,
  CHANGE_WAITING,
  NOT_YET,
  WAITING,
  bangkokStamp,
  type BrandRow,
  type CardKey,
  type ChartKey,
  type ChartView,
  type CommissionPart,
  type PartnerList,
  type RiskRow,
  type ScoreCard,
} from "./executiveModel";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** The section frame every block of the page sits in (board 1A). */
const PANEL =
  "rounded-ggc-2xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col gap-3 border px-6 py-5";

/**
 * Four cards to a row, as drawn; two to a row in a narrow window, so a
 * money figure never runs off its card.
 */
const CARD_GRID =
  "grid grid-cols-2 items-stretch gap-4 @min-[960px]:grid-cols-4";

const CARD =
  "rounded-ggc-2xl font-ggc text-ggc-body text-ggc-ink flex min-w-0 flex-col gap-1.5 text-left";
const CARD_PLAIN =
  "border-ggc-line bg-ggc-surface border px-6 py-5 max-md:px-3 max-md:py-3";
// The board's picked card: a 2px accent line on the accent tint, 1px less
// padding so it keeps its size (11px is 12px of the compact card, less that
// line).
// design-ok: the compact card's 12px padding minus the picked card's extra 1px line.
const CARD_PICKED =
  "border-ggc-accent bg-ggc-accent-tint border-2 px-[23px] py-[19px] max-md:px-[11px] max-md:py-[11px]";

const DELTA_INK: Record<Delta["direction"], string> = {
  up: "text-ggc-accent-strong",
  down: "text-ggc-danger",
  flat: "text-ggc-ink-faint",
};

/** "Up 8.2%" with its arrow, in the direction's ink. */
function DeltaText({ delta }: { delta: Delta }) {
  return (
    <span
      className={`text-ggc-caption flex items-center gap-1 font-medium ${DELTA_INK[delta.direction]}`}
    >
      <DashboardIcon name={delta.direction} size={14} strokeWidth={2.25} />
      {delta.text}
    </span>
  );
}

function Note({ text }: { text: string }) {
  return (
    <span className="text-ggc-caption text-ggc-ink-muted font-medium">
      {text}
    </span>
  );
}

/** The card's trend line: decorative, the figure above is the number. */
function TrendLine({ values }: { values: readonly number[] }) {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const spread = max - min || 1;
  const step = 120 / Math.max(values.length - 1, 1);
  const points = values
    .map(
      (value, index) =>
        `${(index * step).toFixed(1)},${(30 - ((value - min) / spread) * 28).toFixed(1)}`,
    )
    .join(" ");
  return (
    <span className="block pt-1.5 max-md:hidden">
      <svg
        viewBox="0 0 120 32"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="block h-8 w-full"
      >
        <polyline
          points={points}
          fill="none"
          className="stroke-ggc-accent"
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </span>
  );
}

/**
 * A part board 1A draws whose server is not live yet, in the kit's words and
 * grey ("Waiting on the server"). The kit's `StateBlock variant="waiting"` is
 * a block, and a block cannot sit inside the card's button.
 */
function Waiting({ text }: { text: string }) {
  return <span className="text-ggc-caption text-ggc-ink-faint">{text}</span>;
}

const TREND_WAITING = `Trend line · ${WAITING}`;
/** A window of one day: the server sends the series, and a day is no line. */
const TREND_ONE_DAY = "Trend line · One day so far";

/**
 * Where board 1A draws a trend line and there is none to draw: a flat grey
 * line in its place, decorative like the trend line, and the reason under
 * it, never a made-up line. A series the server does not send yet says the
 * kit's greyed "Waiting on the server"; a window of one day, where the
 * server is missing nothing, says so in the muted ink of a note. Below
 * 768px no card draws a trend line (#5707), so the grey line and its words
 * are hidden together: a phone says nothing about a line it never draws.
 */
function TrendGap({ oneDay }: { oneDay: boolean }) {
  return (
    <span className="flex flex-col gap-1 pt-1.5 max-md:hidden">
      <svg
        viewBox="0 0 120 32"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="block h-8 w-full"
      >
        <line
          x1={0}
          y1={16}
          x2={120}
          y2={16}
          className="stroke-ggc-line"
          strokeWidth={1.75}
          strokeDasharray="4 4"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {oneDay ? (
        <Note text={TREND_ONE_DAY} />
      ) : (
        <Waiting text={TREND_WAITING} />
      )}
    </span>
  );
}

/** A card's figure: one big line, or one line per currency (D22). */
function Figure({ card }: { card: ScoreCard }) {
  const [only] = card.lines;
  const changeWaiting = card.changeWaiting ? (
    <Waiting text={CHANGE_WAITING} />
  ) : null;
  if (card.lines.length === 1) {
    return (
      <>
        <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 tabular-nums">
          <span className="text-ggc-stat text-ggc-ink font-bold">
            {only.value}
          </span>
          {only.unit ? (
            <span className="text-ggc-body text-ggc-ink-muted">
              {only.unit}
            </span>
          ) : null}
        </span>
        {only.delta ? <DeltaText delta={only.delta} /> : null}
        {!only.delta && card.note ? <Note text={card.note} /> : null}
        {changeWaiting}
      </>
    );
  }
  return (
    <>
      {card.lines.map((line) => (
        <span
          key={line.key}
          className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums"
        >
          <span className="text-ggc-stat text-ggc-ink font-bold">
            {line.value}
          </span>
          <span className="text-ggc-body text-ggc-ink-muted">{line.unit}</span>
          {line.delta ? <DeltaText delta={line.delta} /> : null}
        </span>
      ))}
      {card.note ? <Note text={card.note} /> : null}
      {changeWaiting}
    </>
  );
}

/**
 * A part's figures, one line per currency (D22), or what is said in their
 * place. On All the page does not ask for the share, so it waits on the
 * server, greyed with the kit's words: the kit's `StateBlock
 * variant="waiting"` is a block, and a block cannot sit inside the card's
 * button. A share the server left out is Not available yet (1E) in the
 * muted ink, never 0. On the right of the card, also when a narrow card
 * puts them under the part's name.
 */
function PartFigures({ part }: { part: CommissionPart }) {
  if (part.note) {
    return (
      <span
        className={`ml-auto text-right ${
          part.note === WAITING ? "text-ggc-ink-faint" : "text-ggc-ink-muted"
        }`}
      >
        {part.note}
      </span>
    );
  }
  return (
    <span className="ml-auto flex flex-col items-end text-right tabular-nums">
      {part.lines.map((line) =>
        line.sent ? (
          <span key={line.key} className="text-ggc-ink">
            {`${line.value} ${line.unit}`}
          </span>
        ) : (
          <span key={line.key} className="text-ggc-ink-muted">
            {`${NOT_YET} (${line.unit})`}
          </span>
        ),
      )}
    </span>
  );
}

/**
 * The commission split into member cashback and GoGoCash's share (#4366),
 * which add up to it in each currency.
 */
function CommissionParts({ parts }: { parts: readonly CommissionPart[] }) {
  if (parts.length === 0) return null;
  return (
    <span className="border-ggc-line mt-1 flex flex-col gap-0.5 border-t pt-2">
      {parts.map((part) => (
        <span
          key={part.label}
          className="text-ggc-caption flex flex-wrap justify-between gap-x-2"
        >
          <span className="text-ggc-ink-muted">{part.label}</span>
          <PartFigures part={part} />
        </span>
      ))}
    </span>
  );
}

function Card({
  card,
  picked,
  onPick,
}: {
  card: ScoreCard;
  picked: boolean;
  onPick: (key: ChartKey) => void;
}) {
  if (card.lines.length === 0) {
    // Board 1E: the dashed card, never a 0.
    return (
      <div data-card className="grid">
        <StateBlock variant="notYet" label={card.label} />
      </div>
    );
  }
  const body = (
    <>
      <span className="text-ggc-body text-ggc-ink-muted">{card.label}</span>
      <Figure card={card} />
      <CommissionParts parts={card.parts} />
      {card.trend ? <TrendLine values={card.trend} /> : null}
      {!card.trend && (card.trendWaiting || card.trendOneDay) ? (
        <TrendGap oneDay={card.trendOneDay} />
      ) : null}
    </>
  );
  const { chart } = card;
  if (!chart) {
    return (
      <div data-card className={`${CARD} ${CARD_PLAIN}`}>
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-card
      aria-pressed={picked}
      onClick={() => onPick(chart)}
      // control-ok: a scorecard card the admin picks to chart (board 1A),
      // drawn as a card, not a button of the 36px ladder.
      className={`${CARD} ${picked ? CARD_PICKED : CARD_PLAIN} cursor-pointer ${FOCUS}`}
    >
      {body}
    </button>
  );
}

export function Scorecards({
  cards,
  picked,
  onPick,
}: {
  cards: readonly ScoreCard[];
  picked: ChartKey;
  onPick: (key: ChartKey) => void;
}) {
  return (
    <div className="@container">
      <div className={CARD_GRID}>
        {cards.map((card) => (
          <Card
            key={card.key}
            card={card}
            picked={card.chart === picked}
            onPick={onPick}
          />
        ))}
      </div>
    </div>
  );
}

const CARD_ORDER = Object.keys(CARD_LABELS) as CardKey[];

/** Board 1C: each card's name over grey blocks; they do not move. */
export function ScorecardsLoading() {
  return (
    <div className="@container">
      <div role="status" className={CARD_GRID}>
        <span className="sr-only">Loading the numbers</span>
        {CARD_ORDER.map((key) => (
          <div key={key} data-card className={`${CARD} ${CARD_PLAIN}`}>
            <span className="text-ggc-body text-ggc-ink-muted">
              {CARD_LABELS[key]}
            </span>
            <span
              aria-hidden="true"
              className="rounded-ggc-sm bg-ggc-subtle block h-7 w-36"
            />
            <span
              aria-hidden="true"
              className="rounded-ggc-sm bg-ggc-subtle block h-4 w-20"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Board 1D: the cards keep their names and say they were not loaded. */
export function ScorecardsNotLoaded() {
  return (
    <div className="@container">
      <div className={CARD_GRID}>
        {CARD_ORDER.map((key) => (
          <div key={key} data-card className={`${CARD} ${CARD_PLAIN}`}>
            <span className="text-ggc-body text-ggc-ink-muted">
              {CARD_LABELS[key]}
            </span>
            <span className="text-ggc-stat text-ggc-ink-faint font-bold">
              —
            </span>
            <Note text="Not loaded" />
          </div>
        ))}
      </div>
    </div>
  );
}

function SectionHead({
  id,
  title,
  sentence,
  side,
}: {
  id: string;
  title: string;
  sentence?: string;
  side?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <h2
            id={id}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
          {side}
        </span>
        {sentence ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
            {sentence}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The picked number by month (or by day for a short period). */
export function PeriodChart({ chart }: { chart: ChartView }) {
  return (
    <section aria-labelledby="exec-chart-title" className={PANEL}>
      <SectionHead
        id="exec-chart-title"
        title={chart.title}
        sentence={chart.sentence}
      />
      {chart.notYet ? (
        <StateBlock variant="notYet" label={chart.title} />
      ) : chart.empty ? (
        <StateBlock
          variant="empty"
          title={chart.empty.title}
          text={chart.empty.text}
        />
      ) : (
        <div
          role="img"
          aria-label={chart.summary}
          className="flex h-50 items-stretch gap-2 pt-5"
        >
          {chart.bars.map((bar) => (
            <div key={bar.key} className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="relative flex-1">
                <span
                  className="rounded-ggc-sm bg-ggc-accent absolute inset-x-0 bottom-0 mx-auto block max-w-14"
                  style={{ height: `${bar.heightPct}%` }}
                />
                {chart.showValues ? (
                  <span
                    className="text-ggc-caption text-ggc-ink-muted absolute inset-x-0 text-center whitespace-nowrap tabular-nums"
                    style={{ bottom: `calc(${bar.heightPct}% + 4px)` }}
                  >
                    {bar.text}
                  </span>
                ) : null}
              </div>
              <span className="text-ggc-caption text-ggc-ink-faint truncate text-center">
                {bar.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * The month chart while its own read loads (grey blocks, board 1C), or after
 * that read failed (its reason and Try again, board 1D). The rest of the page
 * stands: it comes from the page's own read.
 */
export function PeriodChartState({
  title,
  error,
}: {
  title: string;
  error?: { reason: string; onRetry: () => void };
}) {
  return (
    <section aria-labelledby="exec-chart-title" className={PANEL}>
      <SectionHead id="exec-chart-title" title={title} />
      {error ? (
        <StateBlock
          variant="error"
          what="the month chart"
          reason={error.reason}
          onRetry={error.onRetry}
        />
      ) : (
        <StateBlock
          variant="loading"
          shape="lines"
          count={6}
          label={`Loading ${title}`}
        />
      )}
    </section>
  );
}

function Tile({ children }: { children: string }) {
  return (
    <span
      aria-hidden="true"
      className="rounded-ggc-md border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted flex h-8 w-8 flex-[0_0_32px] items-center justify-center overflow-hidden border font-bold"
    >
      {children}
    </span>
  );
}

/** Where the sales came from: each partner's sales and share, then the total. */
export function PartnerSales({ partners }: { partners: PartnerList }) {
  return (
    <section aria-labelledby="exec-partners-title" className={PANEL}>
      <SectionHead
        id="exec-partners-title"
        title="By partner"
        sentence="Where the sales came from."
      />
      {partners.rows.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No sales in this period"
          text="Pick a longer period to see where sales came from."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col p-0">
            {partners.rows.map((row) => (
              <li
                key={row.key}
                className="border-ggc-line flex items-start gap-3 border-b py-2.5"
              >
                <Tile>{row.initials}</Tile>
                <span className="text-ggc-body text-ggc-ink flex-auto pt-1.5 font-bold [overflow-wrap:anywhere]">
                  {row.name}
                </span>
                <span className="flex flex-col items-end gap-1 pt-1.5 text-right tabular-nums">
                  {row.lines.map((line) => (
                    <span key={line.key} className="flex flex-col items-end">
                      <span className="text-ggc-body text-ggc-ink whitespace-nowrap">
                        {`${line.value} ${line.unit}`}
                      </span>
                      {line.share ? (
                        <span className="text-ggc-caption text-ggc-ink-muted">
                          {line.share}
                        </span>
                      ) : null}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-start justify-between gap-3">
            <span className="text-ggc-body text-ggc-ink font-bold">Total</span>
            <span className="text-ggc-body text-ggc-ink flex flex-col items-end font-bold whitespace-nowrap tabular-nums">
              {partners.total.map((line) => (
                <span key={line.key}>{`${line.value} ${line.unit}`}</span>
              ))}
            </span>
          </div>
        </>
      )}
    </section>
  );
}

/** The brand's own logo, or its first letter when it has none or it fails. */
function BrandTile({ row }: { row: BrandRow }) {
  const [failed, setFailed] = useState(false);
  if (!row.logoUrl || failed) return <Tile>{row.initial}</Tile>;
  return (
    <span
      aria-hidden="true"
      className="rounded-ggc-md border-ggc-line bg-ggc-surface flex h-8 w-8 flex-[0_0_32px] items-center justify-center overflow-hidden border"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- brand logos are partner CDN URLs, not optimisable assets */}
      <img
        src={row.logoUrl}
        alt=""
        className="h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

/**
 * One line per currency, in the row's currency order; a long line wraps
 * inside its column. Keyed by place, not text: two currencies can print the
 * same words (two empty shares when a brand's sales are all still pending).
 */
function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <span className="text-ggc-body text-ggc-ink flex min-w-0 flex-col tabular-nums">
      {lines.map((line, index) => (
        <span key={index}>{line}</span>
      ))}
    </span>
  );
}

/**
 * The brand's change against the period before, which the server does not
 * send yet: greyed "Waiting on the server", never a 0. All has no period
 * before, so it says "All time" there, as the cards do.
 */
function BrandChange({ hasBefore }: { hasBefore: boolean }) {
  return hasBefore ? (
    <span className="text-ggc-caption text-ggc-ink-faint">{WAITING}</span>
  ) : (
    <Note text={ALL_TIME} />
  );
}

/**
 * Each row is its own grid, so every track is a fixed share: a content-sized
 * track would put each row's columns in a different place.
 */
const brandColumns = (hasBefore: boolean): DataTableColumn<BrandRow>[] => [
  {
    key: "brand",
    header: "Brand",
    width: "minmax(0, 1.4fr)",
    cell: (row) => (
      <span className="flex min-w-0 items-center gap-2.5">
        <BrandTile row={row} />
        <span className="text-ggc-body text-ggc-ink font-bold [overflow-wrap:anywhere]">
          {row.name}
        </span>
      </span>
    ),
  },
  {
    key: "sales",
    header: "Sales",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <Lines lines={row.sales.map((line) => `${line.value} ${line.unit}`)} />
    ),
  },
  {
    key: "change",
    header: "Change",
    width: "minmax(0, 0.8fr)",
    cell: () => <BrandChange hasBefore={hasBefore} />,
  },
  {
    key: "share",
    header: "Share of sales",
    width: "minmax(0, 1fr)",
    cell: (row) => <Lines lines={row.sales.map((line) => line.share)} />,
  },
  {
    key: "commission",
    header: "Commission",
    width: "minmax(0, 1fr)",
    cell: (row) => <Lines lines={row.commission} />,
  },
  {
    key: "conversions",
    header: "Conversions",
    width: "84px",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink tabular-nums">
        {row.conversions}
      </span>
    ),
  },
];

export function TopBrands({
  brands,
  sentence,
  hasBefore,
  viewAllHref,
}: {
  brands: readonly BrandRow[];
  /** Which brands are listed: the server picks them by conversions. */
  sentence: string;
  /** The period has one before it (every period but All). */
  hasBefore: boolean;
  viewAllHref?: string;
}) {
  const title = "Top brands by sales";
  return (
    <section
      aria-labelledby="exec-brands-title"
      className="flex min-w-0 flex-col gap-2.5"
    >
      <div className="flex min-h-8 items-center gap-2">
        <div className="flex min-w-0 flex-auto flex-col gap-0.5">
          <h2
            id="exec-brands-title"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
          {brands.length > 0 ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">{sentence}</p>
          ) : null}
        </div>
        {viewAllHref && brands.length > 0 ? (
          <ButtonLink
            href={viewAllHref}
            variant="text"
            trailingIcon="chevronRight"
            aria-label={`View all: ${title}`}
          >
            View all
          </ButtonLink>
        ) : null}
      </div>
      {brands.length > 0 ? (
        <DataTable
          title={title}
          columns={brandColumns(hasBefore)}
          rows={brands}
          rowKey={(row) => row.key}
          minWidth={760}
          density="compact"
          stacked={{
            title: (row) => `Brand ${row.name}`,
            // Two offers can share a shop name ("Unknown offer").
            tieBreak: (row) => row.tieBreak,
            // The Brand cell is the title and a decorative logo.
            titleColumn: "brand",
            // The change is not sent yet, so it waits under More details.
            facts: ["sales", "share", "commission", "conversions"],
          }}
        />
      ) : (
        <StateBlock
          variant="empty"
          title="No brand had sales in this period"
          text="Brands show here once a sale comes in."
        />
      )}
    </section>
  );
}

/** The server's risks, most severe first, each opening its page. */
export function Risks({
  risks,
  lastUpdated,
}: {
  risks: readonly RiskRow[];
  lastUpdated: string | null | undefined;
}) {
  // A time the server does not send, or that is no date, is left out, as the
  // subtitle leaves out its Updated: never "Last checked —.".
  const checked = bangkokStamp(lastUpdated);
  return (
    <section aria-labelledby="exec-risks-title" className={PANEL}>
      <SectionHead
        id="exec-risks-title"
        title="Risks to look at"
        sentence="Checked each time these numbers load."
        side={
          risks.length > 0 ? (
            <StatusPill label={`${risks.length} active`} tone="warning" />
          ) : null
        }
      />
      {risks.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No risks right now"
          text={
            checked === EMPTY_VALUE ? undefined : `Last checked ${checked}.`
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {risks.map((risk) => (
            <li
              key={risk.key}
              className="border-ggc-line flex flex-wrap items-start gap-x-3 gap-y-2 border-t py-3"
            >
              <span className="flex w-36 shrink-0 flex-wrap gap-1.5">
                <StatusPill label={risk.severity} tone={risk.tone} />
                <StatusPill label={risk.area} tone="neutral" />
              </span>
              <span className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
                <span className="text-ggc-body text-ggc-ink font-bold">
                  {risk.title}
                </span>
                <span className="text-ggc-body text-ggc-ink-muted">
                  {risk.body}
                </span>
              </span>
              {risk.link ? (
                <ButtonLink
                  href={risk.link.href}
                  variant="text"
                  trailingIcon="chevronRight"
                  aria-label={`${risk.link.label}: ${risk.title}`}
                >
                  {risk.link.label}
                </ButtonLink>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Board 1C: each section in place, grey blocks where its content goes. */
export function SectionsLoading({ chartTitle }: { chartTitle: string }) {
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-stretch gap-4">
        <section aria-label={chartTitle} className={PANEL}>
          <SectionHead id="exec-chart-loading" title={chartTitle} />
          <StateBlock variant="loading" shape="lines" count={6} />
        </section>
        <section aria-label="By partner" className={PANEL}>
          <SectionHead
            id="exec-partners-loading"
            title="By partner"
            sentence="Where the sales came from."
          />
          <StateBlock variant="loading" shape="lines" count={4} />
        </section>
      </div>
      <section className="flex min-w-0 flex-col gap-2.5">
        <SectionHead id="exec-brands-loading" title="Top brands by sales" />
        <StateBlock variant="loading" shape="rows" count={5} />
      </section>
      <section className={PANEL}>
        <SectionHead
          id="exec-risks-loading"
          title="Risks to look at"
          sentence="Checked each time these numbers load."
        />
        <StateBlock variant="loading" shape="lines" count={4} />
      </section>
    </>
  );
}
