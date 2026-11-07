/**
 * What the redesigned Platform dashboard (tab 7, approved 19 Oct 2026) shows,
 * worked out from what the server sends. Pure functions, so every rule on the
 * page is tested without a browser. Boards:
 * docs/design/admin-redesign/canvas/project/Dashboard*.dc.html.
 */
import {
  bangkokDayKey,
  sumMoneyLines,
  type AdminV2AwaitingPayoutDetailsMoney,
} from "@gogocash/contracts";
import type {
  DashboardCurrencyRow,
  DashboardInsightRange,
  DashboardInsightsResponse,
  DashboardKpiBlock,
  DashboardStatisticsBundle,
} from "@/types/api";
import { marketDisplayName, orderedMarketCodes } from "@/lib/marketFilter";
import { isHqCountrySet, type AdminCountrySet } from "@/lib/rbac/geoScope";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";

/** The board's range toggle, the same four windows as the list pages. */
export const DASHBOARD_RANGES = FILED_RANGES;
export type DashboardRangeLabel = FiledRange;

const RANGE_VALUE: Record<DashboardRangeLabel, DashboardInsightRange> = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
  All: "all",
};

const RANGE_DAYS: Partial<Record<DashboardRangeLabel, number>> = {
  "7D": 7,
  "30D": 30,
  "90D": 90,
};

export function toInsightRange(
  label: DashboardRangeLabel,
): DashboardInsightRange {
  return RANGE_VALUE[label];
}

const COUNT = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return COUNT.format(value);
}

function plural(value: number, one: string, many: string): string {
  return `${formatCount(value)} ${value === 1 ? one : many}`;
}

/** The folded line: "5 tasks need your action". */
export function taskCountLabel(count: number): string {
  return count === 1
    ? "1 task needs your action"
    : `${formatCount(count)} tasks need your action`;
}

const MS_DAY = 86_400_000;

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * "15/10/2026": the Bangkok day an instant falls on, the day the API cut, on
 * every viewer's clock (#5540). Unreadable input is the kit's `EMPTY_VALUE`.
 */
function bangkokDate(value: string | null | undefined): string {
  const date = toDate(value);
  return (date && bangkokDayKey(date, { format: "DD/MM/YYYY" })) ?? EMPTY_VALUE;
}

/* ------------------------------------------------------------------ */
/* Needs you today                                                     */
/* ------------------------------------------------------------------ */

export type TaskKind =
  | "withdrawals-over-48h"
  | "withdrawals"
  | "missing-claims"
  | "held"
  | "bank-details";

export type TaskTone = "warning" | "info" | "neutral";

export type DashboardTask = {
  key: TaskKind;
  tone: TaskTone;
  title: string;
  detail: string;
  /** The figure on the right; empty when the server gives no honest one. */
  amount: string;
  action: { label: "Review" | "View"; href: string; primary: boolean };
};

/**
 * The insights blocks the rows read. `awaitingPayoutDetailsByCurrency`
 * (#4965) is null when the server could not total the requests waiting on
 * member bank details, and absent on a server from before it.
 */
type TaskInsights = Pick<
  DashboardInsightsResponse,
  "withdrawByStatus" | "withdrawMetrics" | "withdrawQueue"
> & {
  awaitingPayoutDetailsByCurrency?:
    readonly AdminV2AwaitingPayoutDetailsMoney[] | null;
};

/** Only the fields the rows read, so the server's answers pass as they are. */
export type TaskSources = {
  insights?: TaskInsights | null;
  missingStats?: {
    byStatus?: Record<string, number>;
    oldestPendingAt?: string | null;
  } | null;
  held?: {
    rows: { held_since: string | null }[];
    total: number;
    truncated: boolean;
    payout_by_currency: Record<string, string>;
  } | null;
};

function oldestOf(dates: (string | null)[]): string | null {
  let oldest: { raw: string; at: number } | null = null;
  for (const raw of dates) {
    const date = toDate(raw);
    if (!raw || !date) continue;
    if (!oldest || date.getTime() < oldest.at) {
      oldest = { raw, at: date.getTime() };
    }
  }
  return oldest?.raw ?? null;
}

function joinDetail(...parts: (string | null)[]): string {
  return parts.filter(Boolean).join(" · ");
}

/** "412.60 THB" or "412.60 THB · 10.00 USD", one line per currency the API sent. */
function moneyByCurrency(amounts: Record<string, string>): string {
  return Object.entries(amounts)
    .map(([currency, amount]) => formatMoney(amount, currency.toUpperCase()))
    .filter((line) => !line.startsWith("—"))
    .join(" · ");
}

/**
 * #4965: the server's requests waiting on member bank details, counted
 * across currencies (a count, not money), with one amount per currency
 * (D22): "1,055.00 THB · 99.50 USD". Two lines of one code are added in
 * whole satang, never one kept over the other; an amount is cut, never
 * rounded, and one with no currency on record names no code.
 */
function awaitingTotals(lines: readonly AdminV2AwaitingPayoutDetailsMoney[]): {
  count: number;
  amount: string;
} {
  let count = 0;
  const byCurrency = new Map<string, number[]>();
  for (const line of lines) {
    if (!Number.isFinite(line.count) || !Number.isFinite(line.total)) continue;
    count += line.count;
    const key = currencyKey(line.currency) || UNKNOWN_CURRENCY;
    byCurrency.set(key, [...(byCurrency.get(key) ?? []), line.total]);
  }
  const amount = [...byCurrency.entries()]
    .map(([key, totals]) =>
      formatMoney(sumMoneyLines(totals), currencyUnit(key)),
    )
    .join(" · ");
  return { count, amount };
}

/**
 * #4965: why "Needs you today" has no bank-details row although insights
 * answered, or null when it has its figure. The server sends null when it
 * could not total them, which a later read can change (`failed`, with Try
 * again); a server from before #4965 sends nothing, which no retry changes
 * (`notYet`, no Try again; #5798 review round 1, M1).
 */
export function bankDetailsFailure(
  insights: TaskInsights,
): { kind: "failed" | "notYet"; message: string } | null {
  const figure = insights.awaitingPayoutDetailsByCurrency;
  if (figure === null) {
    return {
      kind: "failed",
      message: "The server could not total them just now.",
    };
  }
  if (figure === undefined) {
    return { kind: "notYet", message: "This server does not total them yet." };
  }
  return null;
}

/**
 * The "Needs you today" rows in the board's order. A row with nothing to do,
 * or whose source is missing, is left out.
 */
export function buildTasks(sources: TaskSources): DashboardTask[] {
  const tasks: DashboardTask[] = [];
  const { insights, missingStats, held } = sources;

  if (insights) {
    const pending = insights.withdrawByStatus.pending;
    const oldestAt =
      insights.withdrawQueue?.oldestPendingAt ?? pending.oldestAt ?? null;
    const oldest = oldestAt ? formatDateTimeLine(oldestAt) : null;
    const over48h = insights.withdrawMetrics.pendingOver48hCount;
    if (over48h > 0) {
      tasks.push({
        key: "withdrawals-over-48h",
        tone: "warning",
        title:
          over48h === 1
            ? "Withdrawal waiting more than 48 hours"
            : "Withdrawals waiting more than 48 hours",
        detail: joinDetail(
          plural(over48h, "request", "requests"),
          oldest ? `oldest asked ${oldest}` : null,
        ),
        amount: "",
        action: {
          label: "Review",
          href: "/withdraw?status=pending",
          primary: true,
        },
      });
    }
    if (pending.count > 0) {
      const toSend = insights.withdrawQueue?.pendingNet ?? pending.total;
      tasks.push({
        key: "withdrawals",
        tone: "warning",
        title: "Withdrawals waiting for review",
        detail: joinDetail(
          plural(pending.count, "request", "requests"),
          oldest ? `oldest waiting since ${oldest}` : null,
        ),
        amount: `${formatMoney(toSend)} to send`,
        action: {
          label: "Review",
          href: "/withdraw?status=pending",
          primary: true,
        },
      });
    }
  }

  const toSend = missingStats?.byStatus?.pending ?? 0;
  if (missingStats && toSend > 0) {
    const filed = missingStats.oldestPendingAt
      ? formatDateTimeLine(missingStats.oldestPendingAt)
      : null;
    tasks.push({
      key: "missing-claims",
      tone: "info",
      title: "Missing conversion claims not sent to the partner",
      detail: joinDetail(
        plural(toSend, "claim", "claims"),
        filed ? `oldest filed ${filed}` : null,
      ),
      amount: `${formatCount(toSend)} to send`,
      action: { label: "Review", href: "/missing-orders", primary: true },
    });
  }

  if (held && held.total > 0) {
    // A list the server cut short may not hold the oldest one.
    const since = held.truncated
      ? null
      : oldestOf(held.rows.map((row) => row.held_since));
    tasks.push({
      key: "held",
      tone: "neutral",
      title: "Held conversions waiting for a decision",
      detail: joinDetail(
        plural(held.total, "conversion", "conversions"),
        since ? `held since ${formatDateTimeLine(since)}` : null,
      ),
      amount: moneyByCurrency(held.payout_by_currency),
      action: { label: "Review", href: "/conversion/held", primary: true },
    });
  }

  // #4965: from the server's figure only. Without it there is no honest
  // count, so the row is left out and the page says why (`bankDetailsFailure`).
  const awaiting = insights?.awaitingPayoutDetailsByCurrency;
  const waiting = awaiting ? awaitingTotals(awaiting) : null;
  if (waiting && waiting.count > 0) {
    tasks.push({
      key: "bank-details",
      tone: "info",
      title: "Waiting on member bank details",
      detail: plural(waiting.count, "request", "requests"),
      amount: waiting.amount,
      action: {
        label: "View",
        href: "/withdraw?status=awaiting_payout_details",
        primary: false,
      },
    });
  }

  return tasks;
}

/* ------------------------------------------------------------------ */
/* How the platform did                                                */
/* ------------------------------------------------------------------ */

export type Delta = { text: string; direction: "up" | "down" | "flat" };

/**
 * "Up 16.5%" against the period before; null when there is nothing to
 * compare, or either figure is not a number (never "NaN%").
 */
export function deltaLabel(
  current: number,
  prior: number | null | undefined,
): Delta | null {
  if (typeof prior !== "number" || !Number.isFinite(prior) || prior === 0) {
    return null;
  }
  if (!Number.isFinite(current)) return null;
  const pct = ((current - prior) / prior) * 100;
  const rounded = Math.round(Math.abs(pct) * 10) / 10;
  if (rounded === 0) return { text: "No change", direction: "flat" };
  return pct > 0
    ? { text: `Up ${rounded.toFixed(1)}%`, direction: "up" }
    : { text: `Down ${rounded.toFixed(1)}%`, direction: "down" };
}

/** One currency's money, in that currency, as the server sends it. */
export type CurrencyMoney = Pick<
  DashboardCurrencyRow,
  "currency" | "gmv" | "payout"
>;

/**
 * The money "How the platform did" shows. D22 (decided 25 Oct 2026, #3679):
 * each currency in its own money, one line per currency, and amounts in
 * different currencies are never added together. `prior` is the period
 * before, paired with `lines` by currency (never by position); null when
 * there is nothing to compare with. `lines` is empty when this period has
 * no money, except that every country and Thailand get a 0.00 THB line when
 * the period before had none either. The whole is null when the server
 * gives no honest figure, and the page says "Not available".
 */
export type DashboardMoney = {
  lines: readonly CurrencyMoney[];
  prior: readonly CurrencyMoney[] | null;
} | null;

const THB = "THB";

/** The THB-only KPI totals as one THB line (they equal the server's THB line). */
function thbTotals(
  snapshot: DashboardKpiBlock["current"] | null | undefined,
): CurrencyMoney[] | null {
  if (!snapshot) return null;
  return [
    {
      currency: THB,
      gmv: snapshot.conversionTotalSaleAmount,
      payout: snapshot.conversionTotalPayout,
    },
  ];
}

/** Every country together, and Thailand: the views whose money is THB. */
function readsThb(market: string): boolean {
  return market === "" || market === "TH";
}

/**
 * A line with money in it. The KPI totals make a THB line of 0.00 even
 * where there was no THB money, and that says nothing about a currency.
 */
function hasMoney(line: CurrencyMoney): boolean {
  return line.gmv !== 0 || line.payout !== 0;
}

export function dashboardMoney(input: {
  range: DashboardRangeLabel;
  market: string;
  kpis: DashboardKpiBlock;
  currencyBreakdown?: readonly CurrencyMoney[];
  /**
   * Absent on a server from before #4416 (it reaches production with the
   * next promote): then THB is compared with the KPI totals before, and no
   * other currency is compared.
   */
  priorCurrencyBreakdown?: readonly CurrencyMoney[] | null;
}): DashboardMoney {
  const { range, market, kpis, currencyBreakdown, priorCurrencyBreakdown } =
    input;
  const priorThb = range === "All" ? null : thbTotals(kpis.prior);
  let lines: readonly CurrencyMoney[];
  let prior: readonly CurrencyMoney[] | null;
  if (currencyBreakdown) {
    lines = currencyBreakdown;
    if (range === "All") prior = null;
    else if (priorCurrencyBreakdown === undefined) prior = priorThb;
    else prior = priorCurrencyBreakdown;
  } else {
    // A server without the breakdown sends THB totals only. A country other
    // than Thailand with conversions and no THB money is the case #3679
    // describes: its money is in another currency, never 0.00 THB.
    const { current } = kpis;
    const noThb =
      current.conversionTotalSaleAmount === 0 &&
      current.conversionTotalPayout === 0;
    if (!readsThb(market) && noThb) {
      if (current.conversionCount > 0) return null;
      lines = [];
    } else {
      lines = thbTotals(current) ?? [];
    }
    prior = priorThb;
  }
  // Nothing converted now or before: a real 0.00 in THB where THB is the
  // money. Any other country names no currency (`moneyLines`).
  if (lines.length === 0 && !(prior ?? []).some(hasMoney) && readsThb(market)) {
    lines = [{ currency: THB, gmv: 0, payout: 0 }];
  }
  return { lines, prior };
}

/** The server's code for conversions stored without a currency. */
const UNKNOWN_CURRENCY = "UNKNOWN";

/** The unit printed after an amount: the server's currency code, as sent. */
export function currencyUnit(currency: string): string {
  return currency === UNKNOWN_CURRENCY ? "currency unknown" : currency;
}

/** The key two lines of one currency share, whatever their spacing or case. */
function currencyKey(currency: string): string {
  return currency.trim().toUpperCase();
}

export const NOT_AVAILABLE = "Not available";

export type KpiLine = {
  key: string;
  value: string;
  unit: string;
  delta: Delta | null;
};

export type KpiFrame = {
  key: "conversions" | "sales" | "payout" | "members";
  label: string;
  /**
   * One line; money has one per currency (D22). Empty when the figure is not
   * available.
   */
  lines: KpiLine[];
};

/** The number part of `formatMoney`, for a frame that prints the unit beside it. */
function moneyNumber(amount: number): string {
  return formatMoney(amount, "").trimEnd();
}

/** A money frame with no money now or before, in a view that is not THB. */
const NO_MONEY: KpiLine = {
  key: "none",
  value: "None",
  unit: "in this range",
  delta: null,
};

/**
 * One line per currency this period has, then one per currency only the
 * period before had: 0.00 in that currency, against what it had. Each is
 * compared with the same currency before, paired by `currencyKey`.
 */
function moneyLines(money: DashboardMoney, field: "gmv" | "payout"): KpiLine[] {
  if (money === null) return [];
  const prior = money.prior ?? [];
  const before = new Map(
    prior.map((line) => [currencyKey(line.currency), line]),
  );
  const now = new Set(money.lines.map((line) => currencyKey(line.currency)));
  const gone = prior
    .filter((line) => !now.has(currencyKey(line.currency)) && hasMoney(line))
    .map((line) => ({ currency: line.currency, gmv: 0, payout: 0 }));
  const lines = [...money.lines, ...gone];
  if (lines.length === 0) return [NO_MONEY];
  return lines.map((line) => ({
    key: line.currency,
    value: moneyNumber(line[field]),
    unit: currencyUnit(line.currency),
    delta: deltaLabel(
      line[field],
      before.get(currencyKey(line.currency))?.[field],
    ),
  }));
}

export function buildKpiFrames(
  kpis: DashboardKpiBlock,
  range: DashboardRangeLabel,
  money: DashboardMoney,
): KpiFrame[] {
  const { current } = kpis;
  const prior = range === "All" ? null : kpis.prior;
  // All has no period before, whatever came with it.
  const shown = range === "All" && money ? { ...money, prior: null } : money;
  return [
    {
      key: "conversions",
      label: "Conversions",
      lines: [
        {
          key: "conversions",
          value: formatCount(current.conversionCount),
          unit: current.conversionCount === 1 ? "conversion" : "conversions",
          delta: deltaLabel(current.conversionCount, prior?.conversionCount),
        },
      ],
    },
    {
      key: "sales",
      label: "Sales through GoGoCash",
      lines: moneyLines(shown, "gmv"),
    },
    {
      key: "payout",
      label: "Total payout",
      lines: moneyLines(shown, "payout"),
    },
    {
      key: "members",
      label: "New members",
      lines: [
        {
          key: "members",
          value: formatCount(kpis.newUsersInPeriod),
          unit: kpis.newUsersInPeriod === 1 ? "member" : "members",
          delta:
            range === "All"
              ? null
              : deltaLabel(kpis.newUsersInPeriod, kpis.priorNewUsersInPeriod),
        },
      ],
    },
  ];
}

/**
 * "Last 30 days, 16/09/2026 to 15/10/2026, against the same dates one period
 * earlier." The API counts 7D, 30D and 90D on whole Bangkok days, today
 * included, and compares them like for like (#5540), so the window is named
 * by its Bangkok days.
 */
export function rangeSentence(
  range: DashboardRangeLabel,
  period: { from: string; to: string },
): string {
  const to = bangkokDate(period.to);
  const days = RANGE_DAYS[range];
  if (!days) return `All time, to ${to}.`;
  return `Last ${days} days, ${bangkokDate(period.from)} to ${to}, against the same dates one period earlier.`;
}

/** The page subtitle: what the page is for, and when the numbers were made. */
export function pageSubtitle(
  range: DashboardRangeLabel,
  lastUpdated: string | null | undefined,
): string {
  const days = RANGE_DAYS[range];
  const how = days
    ? `then how the last ${days} days went.`
    : "then how the platform did overall.";
  const updated = toDate(lastUpdated)
    ? ` Updated ${formatDateTimeLine(lastUpdated ?? null)}.`
    : "";
  return `What needs you today, ${how}${updated}`;
}

/* ------------------------------------------------------------------ */
/* Conversions per day                                                 */
/* ------------------------------------------------------------------ */

const BANGKOK = "Asia/Bangkok";
/** Longer windows (All) keep the days the server sent, unfilled. */
const MAX_FILLED_DAYS = 120;

/** The calendar day in Bangkok as "YYYY-MM-DD", the server's bucket key. */
function bangkokDay(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: BANGKOK,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export type DailyPoint = { date: string; count: number };

/** One point per day of the window; a day the server skipped had none. */
export function buildDailyConversions(input: {
  period: { from: string; to: string };
  day: Pick<DashboardStatisticsBundle, "categories" | "series"> | undefined;
}): { points: DailyPoint[]; average: number } {
  const series = input.day?.series.find((s) => s.name === "Conversions");
  const byDate = new Map<string, number>();
  (input.day?.categories ?? []).forEach((date, i) => {
    const n = series?.data[i];
    byDate.set(date, typeof n === "number" && Number.isFinite(n) ? n : 0);
  });

  const from = toDate(input.period.from);
  const to = toDate(input.period.to);
  let points: DailyPoint[];
  if (
    from &&
    to &&
    to.getTime() >= from.getTime() &&
    (to.getTime() - from.getTime()) / MS_DAY <= MAX_FILLED_DAYS
  ) {
    points = [];
    const last = bangkokDay(to);
    for (let t = from.getTime(); ; t += MS_DAY) {
      const date = bangkokDay(new Date(t));
      points.push({ date, count: byDate.get(date) ?? 0 });
      if (date >= last) break;
    }
  } else {
    points = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count }));
  }

  const total = points.reduce((sum, p) => sum + p.count, 0);
  return {
    points,
    average: points.length ? Math.round(total / points.length) : 0,
  };
}

/** The smallest 1, 2 or 5 step whose three steps reach the highest value. */
function niceStep(max: number): number {
  const raw = Math.max(max, 1) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10;
  return Math.max(1, step * magnitude);
}

export type LineChart = {
  /** SVG points in a 0–300 by 0–200 box, drawn with preserveAspectRatio="none". */
  line: string;
  area: string;
  /** Bottom to top: 0, then three equal steps. */
  yTicks: number[];
  xTicks: { label: string; left: string; align: "start" | "middle" | "end" }[];
  last: { left: string; top: string; label: string } | null;
};

export const CHART_W = 300;
export const CHART_H = 200;

function dayMonth(date: string): string {
  const [, month, day] = date.split("-");
  return `${day}/${month}`;
}

function dayMonthYear(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

export function buildLineChart(points: DailyPoint[]): LineChart {
  if (points.length === 0) {
    return { line: "", area: "", yTicks: [0], xTicks: [], last: null };
  }
  const step = niceStep(Math.max(...points.map((p) => p.count)));
  const top = step * 3;
  const span = Math.max(points.length - 1, 1);
  const xy = points.map((p, i) => [
    (i / span) * CHART_W,
    CHART_H - (p.count / top) * CHART_H,
  ]);
  const coords = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
  const [lastX, lastY] = xy[xy.length - 1];
  const lastPoint = points[points.length - 1];

  const tickIndexes = [
    ...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * span))),
  ].filter((i) => i < points.length);
  return {
    line: coords.join(" "),
    area: `M${xy[0][0].toFixed(1)},${CHART_H} L${coords.join(" L")} L${lastX.toFixed(1)},${CHART_H} Z`,
    yTicks: [0, step, step * 2, top],
    xTicks: tickIndexes.map((i, k) => ({
      label: dayMonth(points[i].date),
      left: `${((i / span) * 100).toFixed(2)}%`,
      align:
        k === 0 ? "start" : k === tickIndexes.length - 1 ? "end" : "middle",
    })),
    last: {
      left: `${((lastX / CHART_W) * 100).toFixed(2)}%`,
      top: `${((lastY / CHART_H) * 100).toFixed(2)}%`,
      label: `${dayMonthYear(lastPoint.date)}: ${plural(lastPoint.count, "conversion", "conversions")}`,
    },
  };
}

export function chartSummary(points: DailyPoint[]): string {
  if (points.length === 0) return "Conversions per day: none in this range.";
  const counts = points.map((p) => p.count);
  return `Conversions per day, between ${formatCount(Math.min(...counts))} and ${formatCount(Math.max(...counts))} a day.`;
}

/* ------------------------------------------------------------------ */
/* Top brands and By partner                                           */
/* ------------------------------------------------------------------ */

/**
 * The tile before each name. A brand shows its own logo when the catalogue has
 * one (#3677), else its first letter in the board's colour order. Partners have
 * no logo files and the guide never redraws a partner's logo, so they always
 * keep two plain letters.
 */
export type LogoTone = "warm" | "blue" | "violet" | "plus" | "gold" | "plain";

const BRAND_TONES: LogoTone[] = ["warm", "blue", "violet", "plus", "gold"];

export type ShareRow = {
  key: string;
  name: string;
  conversions: string;
  share: string;
  sharePct: number;
  /** "30,580.00 THB", one per currency (D22); empty when not available. */
  payout: string[];
  logo: { initials: string; tone: LogoTone; url: string | null };
  /**
   * Words that tell this row from another with the same name on the stacked
   * cards (#5707 S12): the offer or the partner, never shown otherwise.
   */
  tieBreak?: string;
};

/**
 * A row's payout in each of its currencies. A server from before #4416 sends
 * no `moneyByCurrency`, only a THB-only `payout`: that is the row's whole
 * payout only when the view's money is all THB, so otherwise it is not shown.
 */
function rowPayout(
  row: { payout: number; moneyByCurrency?: readonly CurrencyMoney[] },
  money: DashboardMoney,
): string[] {
  if (money === null) return [];
  if (row.moneyByCurrency?.length) {
    return row.moneyByCurrency.map((line) =>
      formatMoney(line.payout, currencyUnit(line.currency)),
    );
  }
  const allThb = money.lines.every(
    (line) => currencyKey(line.currency) === THB,
  );
  return allThb ? [formatMoney(row.payout)] : [];
}

/** Words split on spaces and on a capital inside a word ("AccessTrade"). */
function nameParts(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .filter(Boolean);
}

function logoInitials(name: string, kind: "brand" | "partner"): string {
  const parts = nameParts(name.trim());
  if (parts.length === 0) return "?";
  if (kind === "brand") return parts[0][0].toUpperCase();
  const letters =
    parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2);
  return letters.toUpperCase();
}

/** Only an absolute https URL is drawn; anything else keeps the letter tile. */
function safeLogoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Each table shows the top five rows, as drawn; "View all" opens the rest. */
const TABLE_ROWS = 5;

export function buildShareRows(
  rows: readonly {
    key: string;
    name: string;
    conversions: number;
    payout: number;
    moneyByCurrency?: readonly CurrencyMoney[];
    logoUrl?: string | null;
    tieBreak?: string;
  }[],
  totalConversions: number,
  kind: "brand" | "partner",
  money: DashboardMoney,
): ShareRow[] {
  return rows.slice(0, TABLE_ROWS).map((row, rank) => {
    const sharePct =
      totalConversions > 0
        ? Math.round((row.conversions / totalConversions) * 100)
        : 0;
    return {
      key: row.key,
      name: row.name,
      conversions: formatCount(row.conversions),
      share: `${sharePct}%`,
      sharePct: Math.min(100, Math.max(0, sharePct)),
      payout: rowPayout(row, money),
      logo: {
        initials: logoInitials(row.name, kind),
        tone:
          kind === "brand" ? BRAND_TONES[rank % BRAND_TONES.length] : "plain",
        url: kind === "brand" ? safeLogoUrl(row.logoUrl) : null,
      },
      tieBreak: row.tieBreak,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Country picker                                                      */
/* ------------------------------------------------------------------ */

export type CountryOption = { code: string; name: string };

/**
 * The countries the picker lists: the seeded registry for an admin who sees
 * every market (the board's eight), else only the admin's own, so the API is
 * never asked for one it refuses. "" (all of them) comes first in the view.
 */
export function countryOptions(
  countrySet: AdminCountrySet,
  seeded: readonly { iso2: string; name: string }[],
): CountryOption[] {
  if (isHqCountrySet(countrySet)) {
    return seeded.map((country) => ({
      code: country.iso2,
      name: country.name,
    }));
  }
  const names = new Map(seeded.map((c) => [c.iso2, c.name] as const));
  return orderedMarketCodes(countrySet).map((code) => ({
    code,
    name: names.get(code) ?? marketDisplayName(code),
  }));
}
