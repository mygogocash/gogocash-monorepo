import {
  cutMoney2,
  type AdminV2ReferralPayoutsSummary,
  type AdminV2ReferralUnpaidReason,
  type AdminV2ReferralUnpaidRow,
} from "@gogocash/contracts";

import type { CsvColumn } from "@/lib/csvExport";
import {
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";
import type {
  ReferralBonusState,
  ReferralBonusTakenBack,
  ReferralPayoutRow,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";
import type { FiledRange } from "../ui/RangeToggle";
import type { SummaryType } from "../ui/SummaryFrames";

/**
 * Referral payouts, redesign page 13 (#4196): the words, money and periods
 * the page draws. Every figure is the server's; nothing here adds money.
 */

/**
 * The three frames, each a filter of the list below them:
 * - paid: the ledger's paid rows (`state=paid`), "Paid, taken back" included.
 * - not_paid: the ledger's rows waiting for the partner or voided
 *   (`state=not_paid`, `counts.not_paid`), labelled "Waiting or voided" (R101).
 * - owed: the bonuses the nightly payout could not send
 *   (`GET /admin/referral-unpaid`), labelled "Not paid" (board 1B).
 */
const PAYOUT_VIEWS = ["paid", "not_paid", "owed"] as const;
export type PayoutView = (typeof PAYOUT_VIEWS)[number];

export function isPayoutView(value: string): value is PayoutView {
  return PAYOUT_VIEWS.some((view) => view === value);
}

/** Every read on this page sits under this key, so Try again reads them all. */
export const QUERY_ROOT = ["admin", "referral-payouts", "v2"] as const;

/** A page big enough to total a month, bounded so an export cannot hang. */
export const EXPORT_LIMIT = 1000;

/** The market the ledger pays in; the owed list values every bonus in THB. */
export const THB = "THB";

const COUNT = new Intl.NumberFormat("en-US");

/**
 * `1,290.00 THB`: cut to 2 decimals, never rounded (#3106), as the server
 * cuts its totals, so 1.239 prints 1.23. An empty code prints the amount
 * alone ("3.50"). No number prints a dash, never 0.
 */
export function money(amount: number | null | undefined, code: string): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return EMPTY_VALUE;
  }
  return formatMoney(cutMoney2(amount).toFixed(2), code).trimEnd();
}

/** A 403: the server refused, and trying again cannot change its answer. */
export function isRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status =
    (error as { response?: { status?: unknown } }).response?.status ??
    (error as { status?: unknown }).status;
  return status === 403;
}

/**
 * What a refusal says: the server's own words, or, when the 403 carries none
 * (an empty body from the proxy), the app's plain no-permission line. Never
 * "The server did not answer.": it did, and it said no (#5363).
 */
export function refusalWords(error: unknown): string {
  return getApiErrorMessage(error, friendlyStatusMessage(403));
}

function bonuses(count: number): string {
  return count === 1 ? "bonus" : "bonuses";
}

/**
 * The rule under the title, with the live Referral program rate (10% today)
 * and the program's everyday limit. A number it does not have is left out,
 * never filled with a guess. The engine also caps each bonus, and a running
 * bonus period pays on its own limit and cap (referral-bonus-writer.ts); the
 * read sends neither yet (server part on #4195), so the line names both
 * without a number rather than present the everyday limit as the only one.
 */
export function ruleLine(
  rate: number | null,
  maxConversions: number | null,
): string {
  const rateWords =
    rate === null
      ? "the Referral program rate"
      : `the Referral program rate (${rate}% today)`;
  const limitWords =
    maxConversions === null
      ? "on the friend's first approved conversions, up to the program's limit"
      : `on the friend's first ${maxConversions} approved conversions`;
  return `An inviter earns ${rateWords} of a friend's cashback, ${limitWords}, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.`;
}

export type LiveReferralRules = {
  /** The percent of the friend's cashback the engine pays, 0 to 100. */
  rate: number | null;
  /** How many of one friend's approved purchases pay the inviter. */
  maxConversions: number | null;
};

/**
 * The rate and limit the payout engine runs on, as
 * `GET /point/referral-programme` answers them (`getForApp`): the Referral
 * program's own rate, which falls back to the fee record's
 * `referral_bonus_percent` only when the program has none. The fee record
 * alone can be stale: the Rules editor sets the program's rate without it.
 * A value out of the API's own range reads as unknown.
 */
export function liveRules(answer: unknown): LiveReferralRules {
  const body =
    typeof answer === "object" && answer !== null
      ? (answer as {
          referral_bonus_percent?: unknown;
          inviter_max_conversions?: unknown;
        })
      : {};
  const rate = body.referral_bonus_percent;
  const max = body.inviter_max_conversions;
  return {
    rate:
      typeof rate === "number" &&
      Number.isFinite(rate) &&
      rate >= 0 &&
      rate <= 100
        ? rate
        : null,
    maxConversions:
      typeof max === "number" && Number.isInteger(max) && max > 0 ? max : null,
  };
}

const DAY_MS = 86_400_000;
const BANGKOK_OFFSET_MS = 7 * 3_600_000;
const RANGE_DAYS = { "7D": 7, "30D": 30, "90D": 90 } as const;

/** `yyyy-mm-dd` of the Bangkok day `ms` falls on. */
function bangkokDay(ms: number): string {
  return new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * The window the ledger and its summary read: 30D is Bangkok's today and the
 * 29 calendar days before it. All sends no dates. The API reads each date as
 * a UTC day (`dayStart` / `dayEnd` in referrals.service.ts), so the window
 * runs from 07:00 Bangkok on the first day to 06:59 Bangkok the morning after
 * the last; it always holds now. The page works it out again whenever a
 * period is picked, so a page left open past midnight moves on.
 */
export function periodOf(
  range: FiledRange,
  nowMs: number,
): { from?: string; to?: string } {
  if (range === "All") return {};
  return {
    from: bangkokDay(nowMs - (RANGE_DAYS[range] - 1) * DAY_MS),
    to: bangkokDay(nowMs),
  };
}

function periodWords(range: FiledRange): string {
  return range === "All" ? "all time" : `last ${RANGE_DAYS[range]} days`;
}

/**
 * The Paid frame's money: the THB total, then each other currency beside it
 * (never added, R102), then the paid bonuses whose currency cannot be read.
 */
function paidMoney(summary: AdminV2ReferralPayoutsSummary): string {
  const thb = summary.totals.paid;
  const others = Object.keys(summary.items)
    .sort()
    .map((code) => {
      const total = summary.items[code].totals.paid;
      return money(total.amount, total.currency);
    });
  const unknown = summary.counts.paid_currency_unknown ?? 0;
  return [
    money(thb.amount, thb.currency),
    ...others,
    ...(unknown > 0 ? [`${COUNT.format(unknown)} in an unknown currency`] : []),
  ].join(" · ");
}

/**
 * Board 1A's frames, from the summary and the owed list's own total. Under a
 * search, Paid and Waiting or voided count the search's rows, while Not paid
 * still counts every member (`GET /admin/referral-unpaid` takes no search), so
 * each frame says which it is.
 */
export function payoutFrames({
  summary,
  owed,
  range,
  search = "",
}: {
  summary: AdminV2ReferralPayoutsSummary;
  owed: { total: number; owedTotal: number };
  range: FiledRange;
  /** The search applied to the ledger and its summary; "" for none. */
  search?: string;
}): SummaryType[] {
  const searched = search.trim() !== "";
  const period = searched
    ? `${periodWords(range)} · matching the search`
    : periodWords(range);
  const owedWords =
    owed.total > 0
      ? `${money(owed.owedTotal, THB)} the system could not pay`
      : "Nothing owed";
  return [
    {
      key: "paid",
      label: "Paid",
      color: "green",
      value: COUNT.format(summary.counts.paid),
      unit: bonuses(summary.counts.paid),
      sub: `${paidMoney(summary)} · ${period}`,
      title: "Show the paid bonuses",
      pressedTitle: "Showing the paid bonuses",
    },
    {
      key: "not_paid",
      label: "Waiting or voided",
      color: "grey",
      value: COUNT.format(summary.counts.not_paid),
      unit: bonuses(summary.counts.not_paid),
      sub: period,
      title: "Show the bonuses waiting for the partner or voided",
      pressedTitle: "Showing the bonuses waiting for the partner or voided",
    },
    {
      key: "owed",
      label: "Not paid",
      color: "red",
      value: COUNT.format(owed.total),
      unit: bonuses(owed.total),
      sub: searched ? `${owedWords} · every member` : owedWords,
      title: "Show the bonuses the system could not pay",
      pressedTitle: "Showing the bonuses the system could not pay",
    },
  ];
}

/** The list's heading and the line under it, per frame. */
export const LIST_TEXT: Record<PayoutView, { title: string; line: string }> = {
  paid: {
    title: "Paid bonuses",
    line: "Newest first. One row is one approved purchase by an invited friend.",
  },
  not_paid: {
    title: "Waiting or voided",
    line: "Newest first. Bonuses still waiting for the partner to pay the friend's purchase, or voided. A voided bonus is never paid.",
  },
  owed: {
    title: "Not paid",
    line: "Bonuses the nightly payout could not send, with the reason in words, largest first. This list is every bonus owed today: the period and the search do not apply to it.",
  },
};

/**
 * Board 1B draws a search over the owed list, but `GET /admin/referral-unpaid`
 * takes none yet (server part on #4195). The kit's search box cannot be
 * greyed, so the page says this beside it on Not paid.
 */
export const OWED_SEARCH_WAITING =
  "Waiting on the server: this list cannot be searched yet. A search applies to Paid and Waiting or voided.";

/** One bonus in its own currency; one that cannot be read is never THB. */
export function bonusAmount(bonus: number, currency: string | null): string {
  if (currency) return money(bonus, currency);
  return `${money(bonus, "")}, currency unknown`;
}

export type PanelMoney = {
  /** Each receipt line's currency code, in the lines' order; "" when it cannot be read. */
  codes: string[];
  /**
   * The one code the receipt's sums are in ("" for zero sums with no code), or
   * null when they would add more than one currency, or one that cannot be
   * read (R102).
   */
  sumsCode: string | null;
  /** Why the sums are not shown, or null when they are. */
  note: string | null;
};

/** Two or more codes in words: "THB and USD", "THB, USD and VND". */
function andList(codes: readonly string[]): string {
  return `${codes.slice(0, -1).join(", ")} and ${codes[codes.length - 1]}`;
}

/**
 * The side panel's money (1C). The receipt sends no currency per purchase
 * (server part on #4195) and its sums add every paid line whatever its
 * currency, while the engine credits each bonus in the friend's conversion
 * currency, so one friend can hold THB and USD bonuses. Each line takes the
 * currency of the friend's own ledger row for the same conversion: `ledger`
 * is the ledger read with the friend's User ID as the search (it matches
 * either side of a payout, so only rows where this member is the friend
 * count). A line with no row, a row whose currency cannot be read, or two
 * rows that disagree, is "" and never THB. The sums show only when every paid
 * line shares one known code. `ledger` null is a read that failed: nothing
 * carries a code and nothing adds up.
 */
export function panelMoney(
  lines: readonly Pick<ReferralReceiptLine, "conversion_id" | "state">[],
  ledger:
    | readonly Pick<
        ReferralPayoutRow,
        "conversionId" | "friendId" | "bonusCurrency"
      >[]
    | null,
  friendId: string,
): PanelMoney {
  if (ledger === null) {
    return {
      codes: lines.map(() => ""),
      sumsCode: null,
      note: "The currency of each purchase could not be read, so the amounts carry no code and are not added up.",
    };
  }
  const byConversion = new Map<string, string>();
  for (const row of ledger) {
    if (row.friendId !== friendId || !row.conversionId) continue;
    const code = row.bonusCurrency ?? "";
    const seen = byConversion.get(row.conversionId);
    byConversion.set(
      row.conversionId,
      seen === undefined || seen === code ? code : "",
    );
  }
  const codes = lines.map((line) => byConversion.get(line.conversion_id) ?? "");
  const paid = codes.filter((_, index) => lines[index].state === "paid");
  if (paid.length === 0) {
    // Nothing paid yet: the sums are zero and add nothing up. They take the
    // purchases' one code when they share one, else none.
    const all = [...new Set(codes)];
    return { codes, sumsCode: all.length === 1 ? all[0] : "", note: null };
  }
  const unknown = paid.filter((code) => code === "").length;
  if (unknown > 0) {
    return {
      codes,
      sumsCode: null,
      note: `The currency of ${unknown} paid ${unknown === 1 ? "purchase" : "purchases"} cannot be read, so the sums are not added up.`,
    };
  }
  const known = [...new Set(paid)].sort();
  if (known.length > 1) {
    return {
      codes,
      sumsCode: null,
      note: `This friend's paid bonuses are in ${andList(known)}, so the sums are not added up.`,
    };
  }
  return { codes, sumsCode: known[0], note: null };
}

/**
 * Where a bonus stands, in the approved words (the classic
 * `referralBonusState.ts`): a waiting or voided bonus never reads as paid, and
 * a paid one the clawback took back says so (R119).
 */
export function bonusWords(
  state: ReferralBonusState,
  takenBack?: ReferralBonusTakenBack,
): string {
  if (state === "paid") {
    if (takenBack === "open") return "Paid, taken back";
    if (takenBack === "final") return "Paid, taken back (final)";
    return "Paid";
  }
  return state === "voided" ? "Voided" : "Waiting for partner";
}

/** Why a bonus was not paid, in words support can read out. */
const REASON_WORDS: Record<
  AdminV2ReferralUnpaidReason,
  { label: string; detail: string; option: string }
> = {
  rounded_away: {
    label: "Under 1.00 THB, so nothing was sent",
    detail:
      "Bonuses were paid in whole baht before 19/09/2026. Not paid back (D7).",
    option: "Under 1.00 THB",
  },
  gave_up: {
    label: "Tried for 8 nights, then stopped",
    detail: "Nothing retries it on its own.",
    option: "Tried for 8 nights",
  },
  stuck: {
    label: "A retry is overdue",
    detail: "No nightly payout has moved it for more than 3 days.",
    option: "Retry overdue",
  },
};

function isReason(value: string): value is AdminV2ReferralUnpaidReason {
  return Object.hasOwn(REASON_WORDS, value);
}

export function reasonWords(reason: string): {
  label: string;
  detail: string;
} {
  if (isReason(reason)) {
    const { label, detail } = REASON_WORDS[reason];
    return { label, detail };
  }
  return {
    label: "No reason was recorded",
    detail: "A person has to look at this one.",
  };
}

/** The Why not paid filter: "" is any reason. */
export const REASON_OPTIONS: readonly FilterBarOption[] = [
  { value: "", label: "Any reason" },
  ...(Object.keys(REASON_WORDS) as AdminV2ReferralUnpaidReason[]).map(
    (reason) => ({ value: reason, label: REASON_WORDS[reason].option }),
  ),
];

/** A reason the filter can send; "" and anything else send none. */
export function reasonParam(
  value: string,
): AdminV2ReferralUnpaidReason | undefined {
  return isReason(value) ? value : undefined;
}

export type EmptyState = {
  title: string;
  text?: string;
  /** Which filter "Clear filters" clears, or null for none. */
  clear: "search" | "reason" | null;
  /** Board 1E's way out: Open Referral program. */
  openProgram: boolean;
};

/** What an empty list says, so "nothing yet" never reads as "nothing matched". */
export function emptyState(
  view: PayoutView,
  {
    range,
    search,
    reason,
  }: { range: FiledRange; search: string; reason: string },
): EmptyState {
  if (view === "owed") {
    return reasonParam(reason)
      ? {
          title: "Nothing is owed for this reason",
          clear: "reason",
          openProgram: false,
        }
      : {
          title: "Nothing is owed",
          text: "Every approved purchase was checked: each inviter was paid or correctly owed nothing.",
          clear: null,
          openProgram: false,
        };
  }
  if (search.trim()) {
    return {
      title: "Nothing matches that search",
      text: "Search by a whole User ID or a conversion ID.",
      clear: "search",
      openProgram: false,
    };
  }
  if (view === "not_paid") {
    return {
      title:
        range === "All"
          ? "No bonus is waiting or voided"
          : `No bonus is waiting or voided in the ${periodWords(range)}`,
      clear: null,
      openProgram: false,
    };
  }
  return range === "All"
    ? {
        title: "No referral bonus has been paid yet",
        text: "A bonus shows here the night after an invited friend's purchase is approved.",
        clear: null,
        openProgram: true,
      }
    : {
        title: `No referral bonus was paid in the ${periodWords(range)}`,
        text: "Pick a longer period, or All.",
        clear: null,
        openProgram: false,
      };
}

/** The classic export's columns, in its order, so finance's sheets still line up. */
export const PAYOUT_CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "paidAt", header: "paid_at" },
  { key: "inviterName", header: "inviter" },
  { key: "inviterId", header: "inviter_id" },
  { key: "friendName", header: "friend" },
  { key: "friendId", header: "friend_id" },
  { key: "conversionId", header: "conversion_id" },
  { key: "bonus", header: "bonus" },
  { key: "state", header: "status" },
  { key: "currency", header: "currency" },
  { key: "takenBack", header: "taken_back" },
];

/** Ledger rows as the classic export writes them: an unreadable currency is "unknown". */
export function payoutCsvRows(
  rows: readonly ReferralPayoutRow[],
): Record<string, unknown>[] {
  return rows.map((row) => ({
    ...row,
    currency: row.bonusCurrency ?? "unknown",
  }));
}

/** The owed list's export: one row per owed bonus, the reason as its code. */
export const OWED_CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "inviter", header: "inviter" },
  { key: "inviter_id", header: "inviter_id" },
  { key: "friend", header: "friend" },
  { key: "friend_id", header: "friend_id" },
  { key: "conversion_id", header: "conversion_id" },
  { key: "owed", header: "owed" },
  { key: "currency", header: "currency" },
  { key: "reason", header: "reason" },
];

export function owedCsvRows(
  rows: readonly AdminV2ReferralUnpaidRow[],
): Record<string, string | number>[] {
  return rows.map((row) => ({
    inviter: row.inviter.username,
    inviter_id: row.inviter._id,
    friend: row.friend.username,
    friend_id: row.friend._id,
    conversion_id: row.conversion_id ?? "",
    owed: row.owed ?? "",
    currency: THB,
    reason: row.reason,
  }));
}

/** The owed list's own total, over every page and for the reason picked. */
export function owedLine(total: number, owedTotal: number): string {
  return `${COUNT.format(total)} ${bonuses(total)} · ${money(owedTotal, THB)} owed`;
}

/**
 * The rate on one friend's bonuses: the rate each was paid at, from its own
 * line, or the live rate before any bonus exists. Never a fixed number.
 */
export function rateWords(
  percents: readonly number[],
  live: number | null,
): string {
  if (percents.length === 0) {
    return live === null ? EMPTY_VALUE : `${live}% of the friend's cashback`;
  }
  const several = new Set(percents).size > 1;
  return several
    ? `${percentList(percents)} of the friend's cashback, the rate when each was paid`
    : `${percentList(percents)} of the friend's cashback`;
}

/** Each distinct rate once, lowest first: "10%", "10%, 15%"; a dash for none. */
export function percentList(percents: readonly number[]): string {
  if (percents.length === 0) return EMPTY_VALUE;
  return [...new Set(percents)]
    .sort((a, b) => a - b)
    .map((percent) => `${percent}%`)
    .join(", ");
}

/** "3 of 10 used": the friend's bonuses counted against the program's limit. */
export function slotsWords(slots: number, maxConversions: number): string {
  return maxConversions > 0
    ? `${slots} of ${maxConversions} used`
    : `${slots} used, no limit`;
}

/**
 * Under "3 of 10 used": the receipt sends the everyday limit, and a running
 * bonus period pays on its own (server part on #4195). None with no limit.
 */
export function slotsNote(maxConversions: number): string | null {
  return maxConversions > 0
    ? "The everyday limit. A bonus period runs on its own."
    : null;
}

/** Under one purchase in the panel: where its bonus stands, and when it was paid. */
export function lineNote(
  line: Pick<ReferralReceiptLine, "state" | "takenBack" | "paid_at">,
): string {
  const words = bonusWords(line.state, line.takenBack);
  return line.paid_at
    ? `${words} · ${formatDateTimeLine(line.paid_at)}`
    : words;
}

export type ExportScope = {
  view: PayoutView;
  range: FiledRange;
  /** The Why not paid filter as picked; "" is any reason. */
  reason: string;
  /** The search the ledger export sends; "" for none. The owed list takes none. */
  search: string;
};

/** Which rows an export holds: the frame, and its period and search, or its reason. */
function exportWhat({ view, range, reason, search }: ExportScope): string {
  if (view === "owed") {
    const picked = reasonParam(reason);
    return `bonuses not paid, ${picked ? REASON_WORDS[picked].option : "any reason"}`;
  }
  const what = view === "paid" ? "paid bonuses" : "bonuses waiting or voided";
  const term = search.trim();
  return term
    ? `${what}, ${periodWords(range)}, matching ${term}`
    : `${what}, ${periodWords(range)}`;
}

/**
 * What an export says: which frame, period and search it holds, and when it
 * stopped at the 1,000-row ceiling.
 */
export function exportedWords(
  count: number,
  total: number,
  scope: ExportScope,
): string {
  const what = exportWhat(scope);
  if (total > count) {
    const rest =
      scope.view === "owed"
        ? "Pick one reason at a time for the rest."
        : "Pick a shorter period for the rest.";
    return `Exported the first ${COUNT.format(count)} of ${COUNT.format(total)} rows of ${what}. ${rest}`;
  }
  return `Exported ${COUNT.format(count)} ${count === 1 ? "row" : "rows"} of ${what}.`;
}

/**
 * The export's file name, per frame, period and search, so a Paid export and
 * a Waiting or voided one never overwrite each other, and one search's rows
 * never read as the whole period. The search goes in as letters, digits and
 * dashes only. The owed list has no period and no search (it is every bonus
 * owed today); its name carries the reason picked.
 */
export function exportFileName({
  view,
  period,
  reason,
  search,
}: {
  view: PayoutView;
  period: { from?: string; to?: string };
  reason: string;
  search: string;
}): string {
  if (view === "owed") {
    const picked = reasonParam(reason);
    return picked ? `referral-unpaid-${picked}.csv` : "referral-unpaid.csv";
  }
  const frame = view === "paid" ? "paid" : "waiting-or-voided";
  const when =
    period.from && period.to ? `${period.from}-to-${period.to}` : "all-time";
  const term = search.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return term
    ? `referral-payouts-${frame}-${when}-search-${term}.csv`
    : `referral-payouts-${frame}-${when}.csv`;
}
