/**
 * What the redesigned Executive overview (page 10, approved 24 Oct 2026,
 * #4274) shows, worked out from `GET /admin/dashboard/insights`. Pure
 * functions, so every rule on the page is tested without a browser. Boards:
 * the canvas tab "Home · pages 7, 10, 11", files Exec*.dc.html.
 *
 * Money follows D22 (#3679): each currency on its own line, never added
 * together and never converted. A figure the server does not send shows
 * "Not available yet" (board 1E), never 0.
 */
import type {
  AdminV2DashboardCurrencyMoney,
  AdminV2DashboardRange,
} from "@gogocash/contracts";

import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";
import { toCsv } from "@/lib/csvExport";
import type { DashboardAlert, DashboardStatisticsBundle } from "@/types/api";

import {
  buildKpiFrames,
  currencyUnit,
  dashboardMoney,
  deltaLabel,
  formatCount,
  type DashboardRangeLabel,
  type Delta,
  type KpiLine,
} from "../dashboard/dashboardModel";
import { EMPTY_VALUE, formatMoney } from "../format";
import { periodDaysWords, type PeriodDays } from "../ui/RangeToggle";
import type { StatusTone } from "../ui/statusTones";

type Answer = AdminV2DashboardInsightsAnswer;
type Money = Pick<AdminV2DashboardCurrencyMoney, "currency" | "gmv" | "payout">;

/* ------------------------------------------------------------------ */
/* Periods                                                             */
/* ------------------------------------------------------------------ */

/**
 * The period control: the board's windows plus All (Ready check, 1 Nov
 * 2026), then the kit's Custom range (#4350), see `ExecChoice`.
 */
export const EXEC_PERIODS = [
  "7D",
  "30D",
  "90D",
  "All",
  "This month",
  "Last month",
] as const;
export type ExecPeriod = (typeof EXEC_PERIODS)[number];

/**
 * What the page reads: a window from the toggle, or a custom range, the
 * Bangkok days (`YYYY-MM-DD`, both included) applied in the kit's Custom
 * range, which has already checked them (`checkCustomRange`, #4350).
 */
export type ExecChoice = ExecPeriod | PeriodDays;

function isCustom(period: ExecChoice): period is PeriodDays {
  return typeof period !== "string";
}

const PRESET_RANGE = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
  All: "all",
} as const;

/*
 * Bangkok days. The API cuts every window on Bangkok days (UTC+7, no
 * daylight saving), so the page names them, asks for them and buckets them
 * the same way on every viewer's machine: never the viewer's own clock.
 */
const BANGKOK = "Asia/Bangkok";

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

const BANGKOK_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: BANGKOK,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * "01/11/2026 · 21:00": when the numbers were made, on Bangkok's clock, the
 * clock the window's days are named on, so a viewer elsewhere never reads
 * a window that seems to end after its numbers were made. The kit's
 * `dd/mm/yyyy · hh:mm`, with no "(Bangkok time)" after it: the page header's
 * zone note names the clock once. Unreadable input is the kit's "—".
 */
export function bangkokDateTime(value: string | null | undefined): string {
  const at = Date.parse(value ?? "");
  if (!Number.isFinite(at)) return EMPTY_VALUE;
  const parts = Object.fromEntries(
    BANGKOK_TIME.formatToParts(new Date(at)).map((part) => [
      part.type,
      part.value,
    ]),
  );
  return `${parts.day}/${parts.month}/${parts.year} · ${parts.hour}:${parts.minute}`;
}

/** "2026-10" as a count of months, to step through months. */
function monthIndex(key: string): number {
  return Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
}

function monthKey(index: number): string {
  const year = Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The number of the month's last day: 28 to 31. */
function lastDateOf(index: number): number {
  return new Date(
    Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0),
  ).getUTCDate();
}

/**
 * What the API is asked for. This month and Last month are calendar windows
 * (`custom:<from>:<to>`), which the API reads as Bangkok days with both days
 * included, and compares with the same number of days before. Today is
 * Bangkok's today: at 01:00 on 1 November in Bangkok, This month is November
 * even where the viewer's clock still says 31 October. A custom range is
 * sent as the days it was applied with, which are Bangkok days already.
 */
export function periodRange(
  period: ExecChoice,
  now: Date,
): AdminV2DashboardRange {
  if (isCustom(period)) return `custom:${period.from}:${period.to}`;
  if (period === "This month" || period === "Last month") {
    const today = bangkokDay(now);
    const month = monthIndex(today);
    if (period === "This month") return `custom:${monthKey(month)}-01:${today}`;
    const last = month - 1;
    return `custom:${monthKey(last)}-01:${monthKey(last)}-${lastDateOf(last)}`;
  }
  return PRESET_RANGE[period];
}

/**
 * Whether the period's read asks for GoGoCash's share (`include=share`,
 * #4366). The share is one more database read that prices every counted
 * order, bounded at 3 seconds on the server; on All it runs out of that bound
 * and the read waits the whole 3 s for nothing, so All does not ask, and its
 * commission parts wait on the server. A custom range asks: a range long
 * enough to run out of the bound is answered without the share, and its
 * parts say Not available yet (`commissionParts`).
 */
export function asksForShare(period: ExecChoice): boolean {
  return period !== "All";
}

/** The month chart draws six months, the last one this month so far. */
const MONTHS_SHOWN = 6;

/**
 * The month chart's own read: five whole calendar months and this one so far
 * (board 1A's "Last 6 months", whatever the period), on Bangkok's calendar.
 * The API's month bundle holds only the months inside the window it was
 * asked for, so the page's own 30D read would give two bars, the first a
 * part month.
 */
export function monthsRange(now: Date): AdminV2DashboardRange {
  const today = bangkokDay(now);
  const first = monthKey(monthIndex(today) - (MONTHS_SHOWN - 1));
  return `custom:${first}-01:${today}`;
}

const PERIOD_WORDS: Record<ExecPeriod, string> = {
  "7D": "the last 7 days",
  "30D": "the last 30 days",
  "90D": "the last 90 days",
  All: "all time",
  "This month": "this month",
  "Last month": "last month",
};

/**
 * "the last 30 days", or a custom range's days as the kit's Custom range
 * button names them ("15/09/2026 to 31/10/2026").
 */
function periodWords(period: ExecChoice): string {
  return isCustom(period) ? periodDaysWords(period) : PERIOD_WORDS[period];
}

/** Board 1C, before the server has named the dates. */
export function loadingSentence(period: ExecChoice): string {
  return `Loading the numbers for ${periodWords(period)}.`;
}

/** "The last 30 days.": the period while there are no numbers to date it. */
export function periodSentence(period: ExecChoice): string {
  const words = periodWords(period);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
}

const MS_DAY = 86_400_000;

/**
 * "15/10/2026": the Bangkok day an instant falls on, the day the API cut,
 * on every viewer's machine. Unreadable input is the kit's "—".
 */
function day(value: string): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return EMPTY_VALUE;
  const [year, month, date] = bangkokDay(new Date(at)).split("-");
  return `${date}/${month}/${year}`;
}

type PeriodDates = { from: string; to: string };

/**
 * The window's first and last Bangkok days, the first without its year when
 * both share it ("16/09", "15/10/2026"). A window of one day (This month on
 * the 1st) has no first day of its own: it is named once.
 */
function spanDays(period: PeriodDates): { first: string | null; last: string } {
  const from = day(period.from);
  const to = day(period.to);
  if (from === to) return { first: null, last: to };
  const sameYear =
    from.length === 10 && to.length === 10 && from.slice(6) === to.slice(6);
  return { first: sameYear ? from.slice(0, 5) : from, last: to };
}

/** "16/09 to 15/10/2026", or "01/11/2026" for a window of one day. */
function span(period: PeriodDates): string {
  const { first, last } = spanDays(period);
  return first ? `${first} to ${last}` : last;
}

/** "between 16/09 and 15/10/2026", or "on 01/11/2026" for one day. */
function spanBetween(period: PeriodDates): string {
  const { first, last } = spanDays(period);
  return first ? `between ${first} and ${last}` : `on ${last}`;
}

/** "01/10/2026 to 31/10/2026", both in full, or "01/11/2026" for one day. */
function fullSpan(period: PeriodDates): string {
  const from = day(period.from);
  const to = day(period.to);
  return from === to ? to : `${from} to ${to}`;
}

function daysIn(period: { from: string; to: string }): number | null {
  const ms = Date.parse(period.to) - Date.parse(period.from);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.max(1, Math.round(ms / MS_DAY));
}

const PICK = "Pick a number to chart it.";

/**
 * 7D, 30D and 90D: whole Bangkok days up to now, compared with the same dates
 * one period earlier up to the same minute (#5540). Their length is not a
 * whole number of days (29 and a half at noon on 30D), so the sentence names
 * the dates, never "the 29 days before".
 */
const LIKE_FOR_LIKE: ReadonlySet<ExecPeriod> = new Set(["7D", "30D", "90D"]);

/**
 * "16/09 to 15/10/2026, against the same dates one period earlier. Pick a
 * number to chart it." This month, Last month and a custom range are whole
 * days, against as many days before.
 */
export function scorecardSentence(
  period: ExecChoice,
  answer: Pick<Answer, "period" | "kpis">,
): string {
  if (period === "All") return `All time, to ${day(answer.period.to)}. ${PICK}`;
  const days = daysIn(answer.period);
  if (!answer.kpis.prior || !days) return `${span(answer.period)}. ${PICK}`;
  const before =
    !isCustom(period) && LIKE_FOR_LIKE.has(period)
      ? "the same dates one period earlier"
      : `the ${days === 1 ? "day" : `${days} days`} before`;
  return `${span(answer.period)}, against ${before}. ${PICK}`;
}

/* ------------------------------------------------------------------ */
/* Scorecard                                                           */
/* ------------------------------------------------------------------ */

export const NOT_YET = "Not available yet";
/**
 * A drawn part whose server is not live yet (the kit's words, guideline
 * section 6), as against a figure the server left out of an answer (1E).
 */
export const WAITING = "Waiting on the server";
const NO_SALES = "No sales";
const RIGHT_NOW = "Right now";
/** Said where a change would be on All, which has no period before. */
const ALL_TIME = "All time";

export type CardKey =
  | "sales"
  | "commission"
  | "conversions"
  | "approved"
  | "members"
  | "newMembers"
  | "liveBrands"
  | "fees";

/** The cards that have a series to chart. */
export type ChartKey = "sales" | "commission" | "conversions" | "newMembers";

/**
 * Board 1A's eight cards in its order. The board's second card was drawn as
 * "Cashback to members" from the classic page's "Cashback issued", which is
 * really the commission the partners pay GoGoCash (Ready check, 1 Nov 2026),
 * so the card says so, and splits it into member cashback and GoGoCash's
 * share (#4366).
 */
export const CARD_LABELS = {
  sales: "Sales through GoGoCash",
  commission: "Commission from partners",
  conversions: "Conversions",
  approved: "Approved by partners",
  members: "Members",
  newMembers: "New members",
  liveBrands: "Live brands",
  fees: "Withdrawal fees kept",
} as const satisfies Record<CardKey, string>;

/**
 * The commission's two parts (#4366) and the field of a period line each is
 * read from. Founder decision, 1 Nov 2026 (gross share): for the orders the
 * commission counts, commission = member cashback + GoGoCash's share.
 */
const COMMISSION_PARTS = [
  { label: "Cashback to members", field: "memberCashback" },
  { label: "GoGoCash's share", field: "gogocashShare" },
] as const;

export type CardLine = KpiLine;

/** One currency's part of the commission, as the server worked it out. */
export type PartLine = {
  key: string;
  /** "67,488.75", cut to 2 decimals; empty when the server left it out. */
  value: string;
  unit: string;
  /**
   * False when the server left this currency's share out (its sums did not
   * add up to the satang): the line says Not available yet, never 0.
   */
  sent: boolean;
};

/** A part of the commission: member cashback or GoGoCash's share. */
export type CommissionPart = {
  label: string;
  /** One line per currency of the period, in the server's order (D22). */
  lines: PartLine[];
  /**
   * Said in place of the lines: Waiting on the server (All, where the page
   * does not ask for the share), Not available yet (the server left the
   * share out of every line) or No sales (nothing to split).
   */
  note: string | null;
};

export type ScoreCard = {
  key: CardKey;
  label: string;
  /** One line; money has one per currency (D22). Empty: not sent (1E). */
  lines: CardLine[];
  /** Said where a change would be: "No sales", "All time", "Right now". */
  note: string | null;
  /** The commission's parts (#4366); empty on every other card. */
  parts: readonly CommissionPart[];
  /** What picking the card charts; null when it has no series. */
  chart: ChartKey | null;
  /** The trend line's values, oldest first; null when there is no line. */
  trend: number[] | null;
  /**
   * The card has a figure and the server sends its series, but the window is
   * one day (This month on the 1st): one day is a point, not a line. The
   * server is missing nothing, so the placeholder says so in neutral words,
   * never "Waiting on the server".
   */
  trendOneDay: boolean;
};

/**
 * dashboardModel reads its range only to know that All has no period
 * before; a calendar month or a custom range compares like any other window.
 */
const FRAME_RANGE: Record<ExecPeriod, DashboardRangeLabel> = {
  "7D": "7D",
  "30D": "30D",
  "90D": "90D",
  All: "All",
  "This month": "30D",
  "Last month": "30D",
};

function frameRange(period: ExecChoice): DashboardRangeLabel {
  return isCustom(period) ? "30D" : FRAME_RANGE[period];
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const PCT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** The number part of a money figure: "6,240.00". */
function moneyNumber(amount: number): string {
  return formatMoney(amount, "").trimEnd();
}

type SeriesName = "Conversions" | "Sale Amount" | "Estimated Earnings";

function seriesOf(
  bundle: Pick<DashboardStatisticsBundle, "categories" | "series"> | undefined,
  name: SeriesName,
) {
  return bundle?.series.find((s) => s.name === name);
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar day `count` days after a "YYYY-MM-DD" day. */
function addDays(key: string, count: number): string {
  const [year, month, date] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count))
    .toISOString()
    .slice(0, 10);
}

/** The most days a trend line runs over: ten years of All, the latest kept. */
const TREND_DAYS = 3_660;

/** A window of one day: the series is sent, and one day is no line. */
const ONE_DAY = "one day";

/**
 * A card's trend line, oldest first: every Bangkok day from the window's
 * first (All: the first day the server sent, never 1970) to its last, a day
 * the server skipped as 0, so weeks with no activity are not drawn as the
 * step of one day, and one day of activity is a line too. `ONE_DAY` when the
 * window is a single day (the card says so, with nothing to wait on). Null
 * when the server sent no series (`points` null) or no day can be read: the
 * card then draws the line greyed, waiting on the server.
 */
function dailyTrend(
  bounds: { from: string; to: string },
  points: ReadonlyMap<string, number> | null,
  fromFirstSent: boolean,
): number[] | typeof ONE_DAY | null {
  if (!points) return null;
  const sent = [...points.keys()].filter((key) => DAY_KEY.test(key)).sort();
  const from = Date.parse(bounds.from);
  const to = Date.parse(bounds.to);
  const last = Number.isFinite(to)
    ? bangkokDay(new Date(to))
    : sent[sent.length - 1];
  let first =
    fromFirstSent || !Number.isFinite(from)
      ? sent[0]
      : bangkokDay(new Date(from));
  if (!first || !last) return null;
  const floor = addDays(last, -(TREND_DAYS - 1));
  if (first < floor) first = floor;
  // One day is a point, not a line; a first day after the last is no window.
  if (first === last) return ONE_DAY;
  if (first > last) return null;
  const values: number[] = [];
  // Never more than TREND_DAYS steps, whatever day the server names.
  for (
    let key = first;
    key <= last && values.length < TREND_DAYS;
    key = addDays(key, 1)
  ) {
    values.push(points.get(key) ?? 0);
  }
  return values;
}

/**
 * A daily series' figures by day; a figure that is no number is left out.
 * Null when the server sent no such series.
 */
function seriesDays(
  bundle: Pick<DashboardStatisticsBundle, "categories" | "series"> | undefined,
  name: SeriesName,
): Map<string, number> | null {
  const series = seriesOf(bundle, name);
  if (!bundle || !series) return null;
  const days = new Map<string, number>();
  bundle.categories.forEach((category, index) => {
    const value = series.data[index];
    if (isNumber(value)) days.set(String(category), value);
  });
  return days;
}

/**
 * Registrations by day, as the New members chart counts them. Null when the
 * server sent no growth block.
 */
function registrationDays(answer: Answer): Map<string, number> | null {
  const registrations = answer.growth?.registrations;
  if (!Array.isArray(registrations)) return null;
  const days = new Map<string, number>();
  for (const row of registrations) {
    if (!isNumber(row.users) || typeof row.date !== "string") continue;
    const key = row.date.slice(0, 10);
    days.set(key, (days.get(key) ?? 0) + row.users);
  }
  return days;
}

function notYetCard(key: CardKey): ScoreCard {
  return {
    key,
    label: CARD_LABELS[key],
    lines: [],
    note: null,
    parts: [],
    chart: null,
    trend: null,
    trendOneDay: false,
  };
}

function oneLine(
  key: CardKey,
  value: string,
  unit: string,
  delta: Delta | null,
  note: string | null,
): ScoreCard {
  return {
    ...notYetCard(key),
    lines: [{ key, value, unit, delta }],
    note,
  };
}

/**
 * The server sends the rate for the period, but none for the period before
 * and none by day: board 1A's "Up 2.1 points" and trend line are left out
 * until it does (#5705, ux-audit P3-21).
 */
function approvedCard(answer: Answer): ScoreCard {
  const health = answer.conversionHealth;
  const rate = health?.approvedRatePct;
  if (!health || (rate !== null && !isNumber(rate))) {
    return notYetCard("approved");
  }
  if (rate === null) {
    // No conversion to rate: nothing to compare either.
    return oneLine("approved", EMPTY_VALUE, "", null, "No conversions to rate");
  }
  return oneLine("approved", `${PCT.format(rate)}%`, "", null, null);
}

/**
 * The window closed on a day before the numbers were made (Last month). The
 * API counts members as they are now, and the period before up to its end,
 * so neither the count nor its change is the window's own. Days, not
 * instants: a rolling window ends when its numbers are made, and a clock a
 * few milliseconds on must not turn it into a closed one.
 */
function closedBefore(answer: Answer, period: ExecChoice): boolean {
  if (period === "Last month") return true;
  const to = Date.parse(answer.period.to);
  const made = Date.parse(answer.lastUpdated ?? "");
  if (!Number.isFinite(to) || !Number.isFinite(made)) return false;
  return bangkokDay(new Date(to)) < bangkokDay(new Date(made));
}

/** The server sends no member count by day: the card draws no trend line. */
function membersCard(answer: Answer, period: ExecChoice): ScoreCard {
  const members = answer.kpis.current.gogocashUsers;
  if (!isNumber(members)) return notYetCard("members");
  // Said as Right now, like Live brands: a count today under "01/10 to
  // 31/10" would read as October's, and the server has no count at the
  // window's end to work out the month's change from.
  if (closedBefore(answer, period)) {
    return oneLine("members", formatCount(members), "", null, RIGHT_NOW);
  }
  const prior = period === "All" ? null : answer.kpis.prior;
  return oneLine(
    "members",
    formatCount(members),
    "",
    deltaLabel(members, prior?.gogocashUsers),
    null,
  );
}

type PeriodLine = NonNullable<Answer["currencyBreakdown"]>[number];

/**
 * The line carries the share: member cashback and GoGoCash's share come
 * together or not at all, each a number. A line with one, or with one that
 * is no number, has none (the API left it out, never 0).
 */
function isPriced(line: PeriodLine): boolean {
  return isNumber(line.memberCashback) && isNumber(line.gogocashShare);
}

/**
 * The commission's parts (#4366), from the period's lines: one line per
 * currency, in the server's order, cut to 2 decimals by the kit's
 * `formatMoney` (never rounded, never "-0.00"), never added or converted
 * (D22).
 * - All: the page does not ask for the share (`asksForShare`), so both
 *   parts wait on the server.
 * - No line carries the share (the Fee Structure could not be read, or the
 *   share read ran out of its bound): Not available yet, never 0. A line
 *   alone without it (its sums did not add up) says so in its own currency,
 *   and the others keep their figures.
 * - An API from before #4366 (a21b5ecc0) never gets here: it refuses
 *   `include` with a 400 (`forbidNonWhitelisted`), so every period but All
 *   shows Could not load. That API goes out first, and is never rolled back
 *   alone while the piece is on.
 * - A period with no sales has nothing to split, and says so.
 */
function commissionParts(answer: Answer, period: ExecChoice): CommissionPart[] {
  const lines = answer.currencyBreakdown ?? [];
  let note: string | null = null;
  if (!asksForShare(period)) note = WAITING;
  else if (lines.length === 0 && answer.kpis.current.conversionCount === 0) {
    note = NO_SALES;
  } else if (!lines.some(isPriced)) note = NOT_YET;
  return COMMISSION_PARTS.map(({ label, field }) => ({
    label,
    note,
    lines: note
      ? []
      : lines.map((line) => {
          const amount = line[field];
          const sent = isPriced(line) && isNumber(amount);
          return {
            key: line.currency,
            value: sent ? moneyNumber(amount) : "",
            unit: currencyUnit(line.currency),
            sent,
          };
        }),
  }));
}

export function buildCards(answer: Answer, period: ExecChoice): ScoreCard[] {
  const range = frameRange(period);
  const money = dashboardMoney({
    range,
    market: "",
    kpis: answer.kpis,
    currencyBreakdown: answer.currencyBreakdown,
    priorCurrencyBreakdown: answer.priorCurrencyBreakdown,
  });
  const frames = new Map(
    buildKpiFrames(answer.kpis, range, money).map((f) => [f.key, f.lines]),
  );
  const noSales = answer.kpis.current.conversionCount === 0;
  // With no sale there is nothing to compare: the card says "No sales".
  const sold = (lines: KpiLine[] = []) =>
    noSales ? lines.map((line) => ({ ...line, delta: null })) : lines;
  const counted = (lines: KpiLine[] = []) =>
    lines.map((line) => ({ ...line, unit: "" }));
  const salesNote = noSales ? NO_SALES : null;
  const daily = answer.statistics?.day;
  const trendOf = (
    line: number[] | typeof ONE_DAY | null,
  ): Pick<ScoreCard, "trend" | "trendOneDay"> => ({
    trend: Array.isArray(line) ? line : null,
    trendOneDay: line === ONE_DAY,
  });
  const trend = (points: ReadonlyMap<string, number> | null) =>
    trendOf(dailyTrend(answer.period, points, period === "All"));
  // The daily money series counts THB only (the API's
  // financiallyEligibleAmount). Under a figure with money in another
  // currency it would draw THB's line as the card's (an MYR card over a line
  // of zeros), so that card draws no line (D22), on a day as on a month.
  const moneyTrend = (field: "gmv" | "payout", name: SeriesName) =>
    (answer.currencyBreakdown ?? []).some(
      (line) => currencyKey(line.currency) !== "THB" && line[field] !== 0,
    )
      ? trendOf(null)
      : trend(seriesDays(daily, name));

  const catalog = answer.catalogHealth;
  const fees = answer.withdrawQueue?.feesCollected;
  // The catalogue and the fees have no history on the server yet, so board
  // 1A's change and trend line on them are left out until it has (#5705).

  const cards: ScoreCard[] = [
    {
      ...notYetCard("sales"),
      lines: sold(frames.get("sales")),
      note: salesNote,
      chart: "sales",
      ...moneyTrend("gmv", "Sale Amount"),
    },
    {
      ...notYetCard("commission"),
      lines: sold(frames.get("payout")),
      note: salesNote,
      parts: commissionParts(answer, period),
      chart: "commission",
      ...moneyTrend("payout", "Estimated Earnings"),
    },
    {
      ...notYetCard("conversions"),
      lines: sold(counted(frames.get("conversions"))),
      note: salesNote,
      chart: "conversions",
      ...trend(seriesDays(daily, "Conversions")),
    },
    approvedCard(answer),
    membersCard(answer, period),
    {
      ...notYetCard("newMembers"),
      lines: counted(frames.get("members")),
      chart: "newMembers",
      ...trend(registrationDays(answer)),
    },
    // The catalogue as it is now: the period does not narrow it.
    catalog && isNumber(catalog.liveOffers) && isNumber(catalog.totalOffers)
      ? oneLine(
          "liveBrands",
          formatCount(catalog.liveOffers),
          `of ${formatCount(catalog.totalOffers)}`,
          null,
          RIGHT_NOW,
        )
      : notYetCard("liveBrands"),
    // Fees on every approved THB withdrawal: the API does not narrow them
    // to the period.
    isNumber(fees)
      ? oneLine("fees", moneyNumber(fees), "THB", null, ALL_TIME)
      : notYetCard("fees"),
  ];
  // Board 1A draws a trend line under every figure. Where the server sends
  // no series for it (none yet, or THB only under money in another
  // currency), the card draws no line and says nothing waits (#5705,
  // ux-audit P3-21). A window of one day has its series and no line to
  // draw, and says so. A card with no figure is Not available yet (1E).
  return cards;
}

/* ------------------------------------------------------------------ */
/* The picked number's chart                                           */
/* ------------------------------------------------------------------ */

export type ChartBar = {
  key: string;
  label: string;
  value: number;
  /** The figure over the bar: "1,240,160". */
  text: string;
  /** 0 to 100, against the tallest bar. */
  heightPct: number;
};

export type ChartView = {
  title: string;
  sentence: string;
  bars: ChartBar[];
  /** Figures over the bars only while they fit. */
  showValues: boolean;
  /** Nothing in the period (board 1F). */
  empty: { title: string; text: string } | null;
  /** The server sends no series for it (board 1E). */
  notYet: boolean;
  /** The chart's accessible name. */
  summary: string;
};

/**
 * 7D, This month and Last month are drawn by day; 30D, 90D and All by month
 * (board 1A).
 */
const BY_DAY: ReadonlySet<ExecPeriod> = new Set([
  "7D",
  "This month",
  "Last month",
]);
/**
 * The longest custom range drawn by day: a month, as long as This month
 * and Last month can be. A longer one is drawn by month.
 */
const CUSTOM_DAYS_BY_DAY = 31;
const MAX_DAYS = 62;
const MAX_VALUES_SHOWN = 12;

const CHART_SERIES: Record<Exclude<ChartKey, "newMembers">, SeriesName> = {
  sales: "Sale Amount",
  commission: "Estimated Earnings",
  conversions: "Conversions",
};

const EMPTY_TITLE: Record<ChartKey, string> = {
  sales: "No sales in this period",
  commission: "No sales in this period",
  conversions: "No conversions in this period",
  newMembers: "No new members in this period",
};

/** Every day of the window, a day the server skipped as 0. */
function fillDays(
  period: { from: string; to: string },
  points: Map<string, number>,
): [string, number][] {
  const from = Date.parse(period.from);
  const to = Date.parse(period.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
    return [...points.entries()].sort(([a], [b]) => a.localeCompare(b));
  }
  const days: [string, number][] = [];
  const last = bangkokDay(new Date(to));
  for (let t = from; days.length < MAX_DAYS; t += MS_DAY) {
    const key = bangkokDay(new Date(t));
    days.push([key, points.get(key) ?? 0]);
    if (key >= last) break;
  }
  return days;
}

/**
 * The window's last six months, a month the server skipped as 0, so the
 * bars run on with no month missing (as `fillDays` does for days).
 */
function fillMonths(
  period: { from: string; to: string },
  points: Map<string, number>,
): [string, number][] {
  const from = Date.parse(period.from);
  const to = Date.parse(period.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
    return [...points.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-MONTHS_SHOWN);
  }
  const last = monthIndex(bangkokDay(new Date(to)));
  const first = Math.max(
    monthIndex(bangkokDay(new Date(from))),
    last - (MONTHS_SHOWN - 1),
  );
  const months: [string, number][] = [];
  for (let index = first; index <= last; index += 1) {
    const key = monthKey(index);
    months.push([key, points.get(key) ?? 0]);
  }
  return months;
}

// guard-ok: viewer-zone-date keys are Bangkok months at UTC midnight (monthDate), so UTC names that month
const MONTH_SHORT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  timeZone: "UTC",
});
// guard-ok: viewer-zone-date keys are Bangkok months at UTC midnight (monthDate), so UTC names that month
const MONTH_LONG = new Intl.DateTimeFormat("en-US", {
  month: "long",
  timeZone: "UTC",
});

function monthDate(key: string): Date {
  return new Date(`${key}-01T00:00:00.000Z`);
}

/**
 * The window's last month while it is not whole: the window stops before
 * that month's last day, or the numbers were made before the window ends.
 * The month read always runs to the end of today, so on a month's last day
 * that month is still so far until midnight in Bangkok.
 */
function partialMonth(
  to: string,
  lastUpdated: string | null | undefined,
): string | null {
  const at = Date.parse(to);
  if (!Number.isFinite(at)) return null;
  const end = bangkokDay(new Date(at));
  const made = Date.parse(lastUpdated ?? "");
  const running = Number.isFinite(made) && made < at;
  const cut = Number(end.slice(8, 10)) < lastDateOf(monthIndex(end));
  return running || cut ? end.slice(0, 7) : null;
}

// guard-ok: money-fraction-digits bar labels are whole units, and wholeMoney cuts with Math.trunc before formatting
const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Money over a bar in whole units, cut, never rounded up. */
function wholeMoney(amount: number): string {
  return WHOLE.format(Math.trunc(amount));
}

function hasOtherMoney(answer: Answer): boolean {
  return (answer.currencyBreakdown ?? []).some(
    (line) =>
      line.currency.trim().toUpperCase() !== "THB" &&
      (line.gmv !== 0 || line.payout !== 0),
  );
}

/** A custom range's Bangkok days, both counted: 1 for a range of one day. */
function customLength(days: PeriodDays): number {
  const dayNumber = (key: string) => {
    const [year, month, date] = key.split("-").map(Number);
    return Date.UTC(year, month - 1, date) / MS_DAY;
  };
  return dayNumber(days.to) - dayNumber(days.from) + 1;
}

/** 30D, 90D and All chart by month, as does a custom range over a month. */
export function chartsByMonth(period: ExecChoice): boolean {
  if (isCustom(period)) return customLength(period) > CUSTOM_DAYS_BY_DAY;
  return !BY_DAY.has(period);
}

/**
 * Whether the chart comes from the month chart's own read (`monthsRange`):
 * 30D, 90D and All chart the six months to today from it. A custom range is
 * charted from its own read, by day or by month, because the six months to
 * today need not be its months.
 */
export function readsSixMonths(period: ExecChoice): boolean {
  return !isCustom(period) && chartsByMonth(period);
}

/** "Conversions by month": the chart's title, also drawn while it loads. */
export function chartTitle(period: ExecChoice, key: ChartKey): string {
  return `${CARD_LABELS[key]} by ${chartsByMonth(period) ? "month" : "day"}`;
}

/** How many Bangkok months a window touches; null when its dates cannot be read. */
function monthsIn(period: PeriodDates): number | null {
  const from = Date.parse(period.from);
  const to = Date.parse(period.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return (
    monthIndex(bangkokDay(new Date(to))) -
    monthIndex(bangkokDay(new Date(from))) +
    1
  );
}

/**
 * The picked number's chart. By day, `answer` is the page's own read; by
 * month, it is the month chart's read (`monthsRange`), so every window draws
 * the same six months (board 1A). A custom range's chart, by day or by
 * month, is its own read (`readsSixMonths`).
 */
export function buildChart(
  answer: Answer,
  period: ExecChoice,
  key: ChartKey,
): ChartView {
  const byDay = !chartsByMonth(period);
  const custom = isCustom(period);
  const title = chartTitle(period, key);
  const isMoney = key === "sales" || key === "commission";

  const points = new Map<string, number>();
  let sent: boolean;
  if (key === "newMembers") {
    const registrations = answer.growth?.registrations;
    sent = Array.isArray(registrations);
    for (const row of registrations ?? []) {
      if (!isNumber(row.users) || typeof row.date !== "string") continue;
      const bucket = byDay ? row.date.slice(0, 10) : row.date.slice(0, 7);
      points.set(bucket, (points.get(bucket) ?? 0) + row.users);
    }
  } else {
    const bundle = byDay ? answer.statistics?.day : answer.statistics?.month;
    const series = seriesOf(bundle, CHART_SERIES[key]);
    sent = Boolean(bundle && series);
    (bundle?.categories ?? []).forEach((category, index) => {
      const value = series?.data[index];
      points.set(String(category), isNumber(value) ? value : 0);
    });
  }

  const entries = byDay
    ? fillDays(answer.period, points)
    : fillMonths(answer.period, points);

  // A custom range's sentence names its days, so each of its months goes by
  // its name: never "so far" on a month the range cut, or has not reached.
  const partial =
    byDay || custom ? null : partialMonth(answer.period.to, answer.lastUpdated);
  const max = Math.max(0, ...entries.map(([, value]) => value));
  const bars: ChartBar[] = entries.map(([bucket, value]) => {
    const label = byDay
      ? `${bucket.slice(8, 10)}/${bucket.slice(5, 7)}`
      : `${MONTH_SHORT.format(monthDate(bucket))}${bucket === partial ? " so far" : ""}`;
    return {
      key: bucket,
      label,
      value,
      text: isMoney ? wholeMoney(value) : formatCount(value),
      heightPct: max > 0 ? Math.max(0, (value / max) * 100) : 0,
    };
  });

  const to = day(answer.period.to);
  // Board 1A: "Last 6 months. October runs to 15/10/2026." A custom range
  // names its own days, and says when it holds more months than are drawn.
  let sentence = `Last ${bars.length} months.`;
  if (byDay || custom) sentence = `${fullSpan(answer.period)}.`;
  const touched = custom && !byDay ? monthsIn(answer.period) : null;
  if (touched !== null && touched > bars.length) {
    sentence += ` The chart shows its last ${bars.length} months.`;
  }
  const lastBar = bars[bars.length - 1];
  if (partial && lastBar?.key === partial) {
    sentence += ` ${MONTH_LONG.format(monthDate(partial))} runs to ${to}.`;
  }
  if (isMoney) {
    sentence += hasOtherMoney(answer)
      ? " Amounts in THB; other currencies are not in this chart."
      : " Amounts in THB.";
  }

  const between = spanBetween(answer.period);
  let empty: ChartView["empty"] = null;
  if (sent && !bars.some((bar) => bar.value !== 0)) {
    // The money chart is THB only: when sales came in another currency, or
    // conversions came with no THB money, it must not say no sale came in.
    const otherMoney = isMoney && hasOtherMoney(answer);
    if (otherMoney || (isMoney && answer.kpis.current.conversionCount > 0)) {
      empty = {
        title: "No THB sales in this period",
        text: otherMoney
          ? `No sale in THB ${between}. Other currencies are not in this chart.`
          : `No sale in THB ${between}.`,
      };
    } else {
      empty = {
        title: EMPTY_TITLE[key],
        text:
          key === "newMembers"
            ? `No one joined ${between}.`
            : `No partner sent a sale ${between}.`,
      };
    }
  }

  return {
    title,
    sentence,
    bars: sent ? bars : [],
    showValues: bars.length <= MAX_VALUES_SHOWN,
    empty,
    notYet: !sent,
    summary: `${title}: ${bars.map((bar) => `${bar.label} ${bar.text}`).join(", ")}.`,
  };
}

/* ------------------------------------------------------------------ */
/* By partner and Top brands                                           */
/* ------------------------------------------------------------------ */

/** One currency's figure, with its share of the same currency's sales. */
export type ShareLine = {
  key: string;
  value: string;
  unit: string;
  share: string;
};

export type PartnerRow = {
  key: string;
  name: string;
  initials: string;
  lines: ShareLine[];
};

export type PartnerList = {
  rows: PartnerRow[];
  /** The page's sales, one line per currency, as the server totals them. */
  total: Omit<ShareLine, "share">[];
};

function currencyKey(currency: string): string {
  return currency.trim().toUpperCase();
}

/**
 * A row's money in each currency. A server from before #4416 sends no
 * `moneyByCurrency`: its `gmv` and `payout` are THB only.
 */
function rowMoney(row: {
  gmv: number;
  payout: number;
  moneyByCurrency?: readonly Money[];
}): readonly Money[] {
  return row.moneyByCurrency?.length
    ? row.moneyByCurrency
    : [{ currency: "THB", gmv: row.gmv, payout: row.payout }];
}

/** The page's sales per currency: the server's lines, else its THB totals. */
function pageMoney(answer: Answer): readonly Money[] {
  if (answer.currencyBreakdown?.length) return answer.currencyBreakdown;
  return [
    {
      currency: "THB",
      gmv: answer.kpis.current.conversionTotalSaleAmount,
      payout: answer.kpis.current.conversionTotalPayout,
    },
  ];
}

function salesShare(
  line: Money,
  totals: ReadonlyMap<string, number>,
  digits: 0 | 1,
): string {
  const total = totals.get(currencyKey(line.currency)) ?? 0;
  if (!(total > 0) || !isNumber(line.gmv)) return "";
  const pct = (line.gmv / total) * 100;
  // A share with sales that rounds to none, or one short of all of them that
  // rounds to all, says so: never "0%" and "100%" for two partners with sales.
  const step = digits === 0 ? 1 : 0.1;
  let text: string;
  if (pct > 0 && pct < step) text = `<${step.toFixed(digits)}%`;
  else if (pct > 100 - step && pct < 100) {
    text = `>${(100 - step).toFixed(digits)}%`;
  } else {
    text = digits === 0 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
  }
  return totals.size > 1 ? `${text} of ${currencyUnit(line.currency)}` : text;
}

/** Each currency's sales, keyed for pairing; only currencies with sales count. */
function salesTotals(answer: Answer): Map<string, number> {
  return new Map(
    pageMoney(answer)
      .filter((line) => isNumber(line.gmv) && line.gmv !== 0)
      .map((line) => [currencyKey(line.currency), line.gmv]),
  );
}

/** Words split on spaces and on a capital inside a word ("AccessTrade"). */
function nameParts(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .filter(Boolean);
}

function partnerInitials(name: string): string {
  const parts = nameParts(name.trim());
  if (parts.length === 0) return "?";
  const letters =
    parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2);
  return letters.toUpperCase();
}

export function buildPartners(answer: Answer): PartnerList {
  const totals = salesTotals(answer);
  return {
    rows: answer.networkBreakdown.map((network) => ({
      key: network.networkId,
      name: network.networkName,
      initials: partnerInitials(network.networkName),
      lines: rowMoney(network).map((line) => {
        const share = salesShare(line, totals, 0);
        return {
          key: line.currency,
          value: moneyNumber(line.gmv),
          unit: currencyUnit(line.currency),
          share: share
            ? `${share}${totals.size > 1 ? " sales" : " of sales"}`
            : "",
        };
      }),
    })),
    total: pageMoney(answer).map((line) => ({
      key: line.currency,
      value: moneyNumber(line.gmv),
      unit: currencyUnit(line.currency),
    })),
  };
}

export type BrandRow = {
  key: string;
  name: string;
  initial: string;
  /** The catalogue's https logo, else null and the initial is drawn. */
  logoUrl: string | null;
  /** Sales per currency, each with its share of that currency's sales. */
  sales: ShareLine[];
  /** "30,580.00 THB", one per currency. */
  commission: string[];
  conversions: string;
  /**
   * Words that tell two brands with one name apart on the stacked cards
   * (#5707 S12): the partner and the offer, never shown otherwise.
   */
  tieBreak: string;
};

/** The board draws five brands; "View all" opens the rest. */
const BRAND_ROWS = 5;

function safeLogoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function thbSales(row: Parameters<typeof rowMoney>[0]): number {
  const thb = rowMoney(row).find(
    (line) => currencyKey(line.currency) === "THB",
  );
  return thb && isNumber(thb.gmv) ? thb.gmv : 0;
}

/**
 * What the brand table lists, said under its title and in the export. The
 * server picks its brands by conversions (eight at most), not by sales, so a
 * brand with high sales and few conversions can be missing: the page says
 * so rather than claim a ranking by sales it cannot make.
 */
export function brandsSentence(sent: number): string {
  const brands = sent > 1 ? `the ${formatCount(sent)} brands` : "the brands";
  return `Ranked by THB sales, among ${brands} with the most conversions.`;
}

/**
 * The server sends its eight brands with the most conversions; the board
 * ranks them by sales, so they are put in order of their THB sales (each
 * currency's money is never compared with another's) and the top five kept.
 * `brandsSentence` says this on the page.
 */
export function buildBrands(answer: Answer): BrandRow[] {
  const totals = salesTotals(answer);
  return [...answer.topOffers]
    .sort((a, b) => thbSales(b) - thbSales(a) || b.conversions - a.conversions)
    .slice(0, BRAND_ROWS)
    .map((offer) => {
      const name = offer.offerName.trim();
      const money = rowMoney(offer);
      return {
        key: `${offer.networkId}:${offer.providerAccount}:${offer.offerId}`,
        name,
        initial: (nameParts(name)[0]?.[0] ?? "?").toUpperCase(),
        logoUrl: safeLogoUrl(offer.logoUrl),
        sales: money.map((line) => {
          const share = salesShare(line, totals, 1);
          return {
            key: line.currency,
            value: moneyNumber(line.gmv),
            unit: currencyUnit(line.currency),
            share: share && totals.size > 1 ? `${share} sales` : share,
          };
        }),
        commission: money.map((line) =>
          formatMoney(line.payout, currencyUnit(line.currency)),
        ),
        conversions: formatCount(offer.conversions),
        tieBreak: `${offer.networkId} offer ${offer.offerId}`,
      };
    });
}

/* ------------------------------------------------------------------ */
/* Risks to look at                                                    */
/* ------------------------------------------------------------------ */

export type RiskRow = {
  key: string;
  severity: "High" | "Medium" | "Low";
  tone: StatusTone;
  area: string;
  title: string;
  body: string;
  link: { href: string; label: string } | null;
};

const SEVERITY: Record<
  DashboardAlert["severity"],
  { label: RiskRow["severity"]; tone: StatusTone }
> = {
  high: { label: "High", tone: "danger" },
  medium: { label: "Medium", tone: "warning" },
  low: { label: "Low", tone: "neutral" },
};

/** The admin page a risk opens, its area tag and its menu name. */
const RISK_PAGES = [
  { path: "/withdraw", area: "Money", name: "Withdraw requests" },
  { path: "/conversion", area: "Conversions", name: "Conversion lists" },
  { path: "/brands", area: "Brands", name: "Brands" },
  { path: "/quest", area: "Quests", name: "Quest list" },
] as const;

const CATEGORY_AREA: Record<NonNullable<DashboardAlert["category"]>, string> = {
  commercial: "Conversions",
  withdrawals: "Money",
  catalog: "Brands",
  "data-quality": "Data",
};

/** The API's `(1,234.5 total)`: `toLocaleString()`, no currency. */
const SERVER_TOTAL = /\((\d{1,3}(?:,\d{3})*(?:\.\d+)?) total\)/;

/**
 * A risk's words, as the server sends them, except the pending withdrawals'
 * total, which the API prints with `toLocaleString()`: no currency and as
 * few decimals as it has. Withdrawals are THB on the server, so it is put in
 * the guide's money format (`1,234.50 THB`), cut to two decimals.
 */
function riskBody(alert: DashboardAlert): string {
  if (alert.category !== "withdrawals") return alert.body;
  return alert.body.replace(SERVER_TOTAL, (_, amount: string) => {
    const exact = amount.replace(/,/g, "").replace(/(\.\d{2})\d+$/, "$1");
    return `(${formatMoney(exact, "THB")} total)`;
  });
}

/**
 * The server's risks, in its order (most severe first), in its own words
 * (`riskBody`). A risk links only to an admin page the admin may open, never
 * off the admin.
 */
export function buildRisks(
  alerts: readonly DashboardAlert[],
  mayOpen: (path: string) => boolean,
): RiskRow[] {
  return alerts.map((alert) => {
    const href = typeof alert.href === "string" ? alert.href : "";
    const internal = href.startsWith("/") && !href.startsWith("//");
    const path = internal ? href.split(/[?#]/)[0] : "";
    const page = RISK_PAGES.find(
      (p) => path === p.path || path.startsWith(`${p.path}/`),
    );
    const severity = SEVERITY[alert.severity] ?? SEVERITY.low;
    return {
      key: alert.id,
      severity: severity.label,
      tone: severity.tone,
      // A category this page does not know is Other, never an empty tag.
      area:
        page?.area ??
        (alert.category ? CATEGORY_AREA[alert.category] : undefined) ??
        "Other",
      title: alert.title,
      body: riskBody(alert),
      link:
        page && mayOpen(page.path)
          ? { href, label: `Open ${page.name}` }
          : null,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

/**
 * "executive-overview-16-09-2026-to-15-10-2026.csv" (board 1G), or
 * "executive-overview-01-11-2026.csv" for a window of one day. All starts
 * at the server's 01/01/1970, which is no date anyone picked, so it is named
 * "all-time", as the page says "All time". A custom range is named by the
 * days the server read, like any other window.
 */
export function exportFileName(range: ExecChoice, period: PeriodDates): string {
  const dashed = (value: string) => day(value).replace(/\//g, "-");
  const to = dashed(period.to);
  const from = range === "All" ? "all-time" : dashed(period.from);
  return from === to
    ? `executive-overview-${to}.csv`
    : `executive-overview-${from}-to-${to}.csv`;
}

/** The report's Period line: the dates, or "All time, to 02/11/2026". */
function periodLine(range: ExecChoice, period: PeriodDates): string {
  return range === "All" ? `All time, to ${day(period.to)}` : fullSpan(period);
}

const CSV_COLUMNS = [
  { key: "section", header: "Section" },
  { key: "item", header: "Item" },
  { key: "value", header: "Value" },
  { key: "unit", header: "Unit" },
  { key: "note", header: "Change or note" },
] as const;

type CsvRow = Record<(typeof CSV_COLUMNS)[number]["key"], string>;

/** A figure as a spreadsheet reads it: no thousands commas. */
function plain(value: string): string {
  return value.replace(/,/g, "");
}

/**
 * The page's report (board 1G): the scorecard, By partner and Top brands,
 * as shown: one line per currency, a figure the server does not send as
 * "Not available yet", never 0, and a commission part the server has no
 * figure for yet as "Waiting on the server". A change the server cannot
 * give is left out, as the page leaves it out (#5807 review round 1, L5).
 * The chart's bars and the risks are not in it.
 */
export function buildExportCsv(input: {
  range: ExecChoice;
  period: { from: string; to: string };
  cards: readonly ScoreCard[];
  partners: PartnerList;
  brands: readonly BrandRow[];
  /** Which brands the table lists (`brandsSentence`), as the page says. */
  brandsSentence: string;
}): string {
  const rows: CsvRow[] = [
    {
      section: "Period",
      item: periodLine(input.range, input.period),
      value: "",
      unit: "",
      note: "",
    },
  ];
  const add = (
    section: string,
    item: string,
    value: string,
    unit = "",
    note = "",
  ) => rows.push({ section, item, value, unit, note });

  for (const card of input.cards) {
    if (card.lines.length === 0) add("Scorecard", card.label, NOT_YET);
    for (const line of card.lines) {
      const said = line.delta?.text ?? card.note;
      add(
        "Scorecard",
        card.label,
        line.value === EMPTY_VALUE ? "" : plain(line.value),
        line.unit,
        said ?? "",
      );
    }
    for (const part of card.parts) {
      // No sales is said beside an empty figure, as the cards say it; a
      // part that waits or is not available says so in place of the figure.
      if (part.note === NO_SALES)
        add("Scorecard", part.label, "", "", NO_SALES);
      else if (part.note) add("Scorecard", part.label, part.note);
      for (const line of part.lines) {
        add(
          "Scorecard",
          part.label,
          line.sent ? plain(line.value) : NOT_YET,
          line.unit,
        );
      }
    }
  }
  for (const row of input.partners.rows) {
    for (const line of row.lines) {
      add("By partner", row.name, plain(line.value), line.unit, line.share);
    }
  }
  for (const line of input.partners.total) {
    add("By partner", "Total", plain(line.value), line.unit);
  }
  const brands = "Top brands by sales";
  if (input.brands.length > 0) add(brands, input.brandsSentence, "");
  for (const brand of input.brands) {
    for (const line of brand.sales) {
      add(
        brands,
        `${brand.name}: sales`,
        plain(line.value),
        line.unit,
        line.share,
      );
    }
    for (const line of brand.commission) {
      const [value, ...unit] = line.split(" ");
      add(brands, `${brand.name}: commission`, plain(value), unit.join(" "));
    }
    add(brands, `${brand.name}: conversions`, plain(brand.conversions));
  }
  return toCsv(rows, CSV_COLUMNS);
}
