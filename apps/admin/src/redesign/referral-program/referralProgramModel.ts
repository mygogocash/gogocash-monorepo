import type { ReactNode } from "react";
import { BANGKOK_UTC_OFFSET_MS, bangkokDayKey } from "@gogocash/contracts";

import type { CsvColumn } from "@/lib/csvExport";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  ReferralInsights,
  ReferralReceipt,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { KeyValueItem } from "../ui/KeyValueList";
import type { FiledRange } from "../ui/RangeToggle";
import type { SummaryTotal } from "../ui/SummaryFrames";

/**
 * Referral program, redesign page 44 (#4233): what the page reads, shows and
 * sends, kept apart from the components so it is tested on its own.
 *
 * Money: every amount arrives as a JSON number the server already cut to whole
 * satang (the insights' bonus_paid, the receipt's totals and lines, the
 * table's earned and pending). This file prints each one with formatMoney and
 * never adds, subtracts or multiplies two of them.
 */

/** The API pins every referral read to Thailand, so every amount here is THB. */
export const CURRENCY = "THB";

/** GET and PATCH, Super Admin only (point.controller.ts). */
export const PROGRAMME_PATH = "/point/admin-referral-programme";

/**
 * The admin read as the API sends it (ReferralProgrammeForAdmin). The page
 * uses `reward`, and `errors` only to know whether any stored card sentence
 * fails today's wording rules.
 */
export type ProgrammeResponse = {
  reward?: Record<string, unknown> | null;
  errors?: unknown;
  /** The record's version, sent back on every save as `expected_updated_at` (#5263). */
  updated_at?: unknown;
};

/** A special bonus period as stored: both dates or none. */
export type BonusPeriod = {
  startsAt: string | null;
  endsAt: string | null;
  maxConversions: number | null;
  maxCap: number | null;
};

/** The reward the engine runs on. null: the server sent nothing readable. */
export type Programme = {
  percent: number | null;
  maxCap: number | null;
  maxConversions: number | null;
  windowDays: number | null;
  bonusEnabled: boolean | null;
  paused: boolean | null;
  /** When the programme first paid; null before it ever has; undefined when the server did not say. */
  startedAt: string | null | undefined;
  period: BonusPeriod;
  /**
   * True when stored card wording fails today's wording rules. The server
   * judges every rules save on the stored wording, so such a save is refused
   * until the wording is fixed on Referral offer; a pause or resume saved
   * alone still goes through (#5241 review M1).
   */
  wordingRefused: boolean;
  /**
   * The version the server read at, sent back as `expected_updated_at` so a
   * save made after another admin's is refused, not written over it (#5263).
   * null: the server sent none, and the save is then not checked.
   */
  updatedAt: string | null;
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function instant(value: unknown): string | null {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

/** The server's answer as the page reads it. Nothing is filled in: a missing value stays null. */
export function toProgramme(
  response: ProgrammeResponse | null | undefined,
): Programme {
  const reward: Record<string, unknown> =
    response?.reward && typeof response.reward === "object"
      ? response.reward
      : {};
  const errors = response?.errors;
  return {
    percent: finite(reward.inviter_reward_percent),
    maxCap: finite(reward.inviter_max_cap),
    maxConversions: finite(reward.inviter_max_conversions),
    windowDays: finite(reward.friend_purchase_window_days),
    bonusEnabled: flag(reward.referral_bonus_enabled),
    paused: flag(reward.referral_bonus_paused),
    startedAt:
      "inviter_bonus_started_at" in reward
        ? instant(reward.inviter_bonus_started_at)
        : undefined,
    period: {
      startsAt: instant(reward.bonus_period_starts_at),
      endsAt: instant(reward.bonus_period_ends_at),
      maxConversions: finite(reward.bonus_period_max_conversions),
      maxCap: finite(reward.bonus_period_max_cap),
    },
    wordingRefused: Array.isArray(errors) && errors.length > 0,
    updatedAt: instant(response?.updated_at),
  };
}

export type RuleLine = { label: string; value: string };

function days(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** The server cuts each bonus to the cap, and 0 means no cap (referral-reward-settings.ts). */
function capWords(cap: number): string {
  return cap === 0 ? "No cap" : `${formatMoney(cap, CURRENCY)} on each bonus`;
}

function startWords(startedAt: string | null | undefined): string {
  if (startedAt === undefined) return EMPTY_VALUE;
  if (startedAt === null) {
    return "Not started yet, set by the system the first time the bonus is switched on";
  }
  return `${formatDateTimeLine(startedAt)}, set by the system`;
}

/**
 * The facts 1B keeps as facts: friends per inviter and the start date cannot
 * change. With `known` false the start date is a dash: the editor's last read
 * failed or a read is running (#5281 review M1).
 */
export function fixedLines(p: Programme, known = true): RuleLine[] {
  return [
    { label: "Friends per inviter", value: "Unlimited" },
    {
      label: "Start date",
      value: known ? startWords(p.startedAt) : EMPTY_VALUE,
    },
  ];
}

/** Board 1A, one fact per line, in the board's order. The card draws Payouts itself. */
export function ruleLines(p: Programme): RuleLine[] {
  return [
    {
      label: "Share of the friend's cashback",
      value: p.percent === null ? EMPTY_VALUE : `${p.percent}%`,
    },
    {
      label: "Conversions that earn",
      value:
        p.maxConversions === null
          ? EMPTY_VALUE
          : `First ${p.maxConversions} approved per friend`,
    },
    {
      label: "Bought within",
      value:
        p.windowDays === null
          ? EMPTY_VALUE
          : `${days(p.windowDays)} of signing up`,
    },
    {
      label: "Most per friend",
      value: p.maxCap === null ? EMPTY_VALUE : capWords(p.maxCap),
    },
    {
      label: "Bonus for new sign-ups",
      value:
        p.bonusEnabled === null ? EMPTY_VALUE : p.bonusEnabled ? "On" : "Off",
    },
    ...fixedLines(p),
  ];
}

export type RulesDraft = {
  percent: string;
  maxConversions: string;
  windowDays: string;
  maxCap: string;
  bonus: "on" | "off";
};

type RulesBox = "percent" | "maxConversions" | "windowDays" | "maxCap";

export type RulesErrors = Partial<Record<RulesBox, string>>;

/** The rules as SaveReferralProgrammeDto takes them (save-referral-programme.dto.ts). */
export type RulesPayload = {
  inviter_reward_percent?: number;
  inviter_max_conversions?: number;
  friend_purchase_window_days?: number;
  inviter_max_cap?: number;
  referral_bonus_enabled?: boolean;
};

/** 1D and Resume: the one switch, on its own. */
export type PausePayload = { referral_bonus_paused: boolean };

/** Each box's rule, in the words its help line shows (validateInviterRewardSettings). */
export const RULE_HELP: Record<RulesBox, string> = {
  percent: "More than 0, up to 100, with at most 2 decimals.",
  maxConversions: "A whole number, 1 or more.",
  windowDays: "A whole number of days, 1 or more.",
  maxCap: "0 or more, with at most 2 decimals. 0 means no cap.",
};

const PERCENT_TEXT = /^\d{1,3}(?:\.\d{1,2})?$/;
const WHOLE_TEXT = /^\d{1,6}$/;
const MONEY_TEXT = /^\d{1,9}(?:\.\d{1,2})?$/;

const BOXES: readonly RulesBox[] = [
  "percent",
  "maxConversions",
  "windowDays",
  "maxCap",
];

function savedValue(box: RulesBox, p: Programme): number | null {
  if (box === "percent") return p.percent;
  if (box === "maxConversions") return p.maxConversions;
  if (box === "windowDays") return p.windowDays;
  return p.maxCap;
}

/** The saved rules as text boxes, or null when one of them did not load (Edit stays off). */
export function draftFrom(p: Programme): RulesDraft | null {
  if (
    p.percent === null ||
    p.maxConversions === null ||
    p.windowDays === null ||
    p.maxCap === null ||
    p.bonusEnabled === null
  ) {
    return null;
  }
  return {
    percent: String(p.percent),
    maxConversions: String(p.maxConversions),
    windowDays: String(p.windowDays),
    maxCap: String(p.maxCap),
    bonus: p.bonusEnabled ? "on" : "off",
  };
}

function touched(text: string, saved: number | null): boolean {
  return text.trim() !== String(saved);
}

function boxValid(box: RulesBox, text: string): boolean {
  const value = text.trim();
  if (box === "percent") {
    return (
      PERCENT_TEXT.test(value) && Number(value) > 0 && Number(value) <= 100
    );
  }
  if (box === "maxCap") return MONEY_TEXT.test(value);
  return WHOLE_TEXT.test(value) && Number(value) >= 1;
}

/**
 * Every changed box the server would refuse, judged by the server's own rule
 * before anything is sent. A box left as saved is not judged: it is not sent.
 */
export function rulesErrors(d: RulesDraft, p: Programme): RulesErrors {
  const errors: RulesErrors = {};
  for (const box of BOXES) {
    if (touched(d[box], savedValue(box, p)) && !boxValid(box, d[box])) {
      errors[box] = RULE_HELP[box];
    }
  }
  return errors;
}

/**
 * Only the boxes that changed, as the numbers and switch the DTO takes. Never
 * the pause: that is 1D's own save, and a stale draft must not undo it. null
 * when a changed box is wrong or nothing changed.
 */
export function rulesPayload(d: RulesDraft, p: Programme): RulesPayload | null {
  if (Object.keys(rulesErrors(d, p)).length > 0) return null;
  const payload: RulesPayload = {};
  if (touched(d.percent, p.percent)) {
    payload.inviter_reward_percent = Number(d.percent.trim());
  }
  if (touched(d.maxConversions, p.maxConversions)) {
    payload.inviter_max_conversions = Number(d.maxConversions.trim());
  }
  if (touched(d.windowDays, p.windowDays)) {
    payload.friend_purchase_window_days = Number(d.windowDays.trim());
  }
  if (touched(d.maxCap, p.maxCap)) {
    payload.inviter_max_cap = Number(d.maxCap.trim());
  }
  if ((d.bonus === "on") !== p.bonusEnabled) {
    payload.referral_bonus_enabled = d.bonus === "on";
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

/** The engine treats half a period as none (validateBonusPeriodPatch): both dates, or "None planned". */
export function hasPeriod(period: BonusPeriod): boolean {
  return period.startsAt !== null && period.endsAt !== null;
}

export function periodStatus(
  period: BonusPeriod,
  nowMs: number,
): "Scheduled" | "Running" | "Ended" | null {
  if (period.startsAt === null || period.endsAt === null) return null;
  if (nowMs < Date.parse(period.startsAt)) return "Scheduled";
  if (nowMs > Date.parse(period.endsAt)) return "Ended";
  return "Running";
}

/**
 * A period boundary as `dd/mm/yyyy · hh:mm` in Bangkok time (#5239). A
 * period covers whole Bangkok days, so this line is pinned to Bangkok rather
 * than the viewer's clock: a start of 1 Nov, stored as 17:00 on 31 Oct UTC,
 * reads 01/11/2026 · 00:00 on every machine.
 */
export function periodBoundaryLine(value: string | null): string {
  if (value === null) return EMPTY_VALUE;
  const ms = Date.parse(value);
  const day = bangkokDayKey(ms, { format: "DD/MM/YYYY" });
  if (day === null) return EMPTY_VALUE;
  const wallClock = new Date(ms + BANGKOK_UTC_OFFSET_MS);
  const hh = String(wallClock.getUTCHours()).padStart(2, "0");
  const mm = String(wallClock.getUTCMinutes()).padStart(2, "0");
  return `${day} · ${hh}:${mm}`;
}

/** A planned period's lines. The server has no rate of its own for a period: the usual rate applies. */
export function periodLines(
  period: BonusPeriod,
  percent: number | null,
): RuleLine[] {
  const conversions =
    period.maxConversions === null
      ? "The usual limit"
      : period.maxConversions === 0
        ? "No limit"
        : `First ${period.maxConversions} approved per friend`;
  return [
    {
      label: "When",
      value: `${periodBoundaryLine(period.startsAt)} to ${periodBoundaryLine(period.endsAt)}`,
    },
    { label: "Conversions that count", value: conversions },
    {
      label: "Most per friend",
      value: period.maxCap === null ? "The usual cap" : capWords(period.maxCap),
    },
    {
      label: "Rate",
      value:
        percent === null ? "The usual rate" : `The usual rate, ${percent}%`,
    },
  ];
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

/** The number part of formatMoney, for a frame that prints the currency beside it. */
function moneyNumber(amount: number): string {
  return formatMoney(amount, "").trimEnd();
}

/** What Bonus paid leaves out, one line each. Bonus paid itself stays gross (founder, R119). */
export function bonusPaidNotes(i: ReferralInsights): string[] {
  const notes: string[] = [];
  if (i.bonusPaidTakenBack !== undefined && i.bonusPaidTakenBack > 0) {
    notes.push(`${count(i.bonusPaidTakenBack)} taken back`);
  }
  for (const other of i.bonusPaidOtherCurrencies) {
    const money = `Also ${formatMoney(other.amount, other.currency)}`;
    notes.push(
      other.takenBackCount
        ? `${money} · ${count(other.takenBackCount)} taken back`
        : money,
    );
  }
  if (i.bonusPaidCurrencyUnknown > 0) {
    notes.push(
      `${count(i.bonusPaidCurrencyUnknown)} ${
        i.bonusPaidCurrencyUnknown === 1 ? "bonus" : "bonuses"
      } in an unknown currency`,
    );
  }
  return notes;
}

/** Board 1A's four frames. `bonusFoot` is the notes under Bonus paid, drawn by the page. */
export function frameTotals(
  i: ReferralInsights,
  bonusFoot?: ReactNode,
): SummaryTotal[] {
  return [
    {
      label: "Inviters",
      value: count(i.inviters),
      unit: i.inviters === 1 ? "member" : "members",
    },
    {
      label: "Friends joined",
      value: count(i.friendsJoined),
      unit: i.friendsJoined === 1 ? "friend" : "friends",
    },
    {
      label: "Friends who shopped",
      value: count(i.friendsShopped),
      unit: i.friendsShopped === 1 ? "friend" : "friends",
      sub:
        i.joinToShopPercent === null
          ? undefined
          : `${i.joinToShopPercent}% of those who joined`,
    },
    {
      label: "Bonus paid",
      value: moneyNumber(i.bonusPaid),
      unit: i.currency || CURRENCY,
      foot: bonusFoot,
    },
  ];
}

/** The kit's 7D / 30D / 90D / All, as the insights read spells them (ReferralInsightsQueryDto). */
export function rangeParam(range: FiledRange): string {
  return range.toLowerCase();
}

/**
 * A member's username line (D3, #3667). None when the account has no
 * username: the user ID line under it then stands alone, never a placeholder.
 */
function nameItems(label: string, name: string): KeyValueItem[] {
  const shown = name.trim();
  return shown ? [{ label, value: shown }] : [];
}

function idItem(label: string, id: string, copyLabel: string): KeyValueItem {
  return id
    ? { label, value: id, mono: true, copy: { text: id, label: copyLabel } }
    : { label, value: EMPTY_VALUE };
}

/** The approved 18B words (referralBonusState.ts): a waiting or voided bonus never reads as paid. */
function bonusWords(line: ReferralReceiptLine): string {
  if (line.state === "paid") {
    if (line.takenBack === "open") return "Paid, taken back";
    if (line.takenBack === "final") return "Paid, taken back (final)";
    return "Paid";
  }
  return line.state === "voided" ? "Voided" : "Waiting for partner";
}

/** Board 1E's facts. Every figure is the server's own; none is worked out here. */
export function referralFacts(r: ReferralReceipt): KeyValueItem[] {
  return [
    ...nameItems("Friend", r.friend.name),
    idItem("Friend user ID", r.friend.id, "Copy friend user ID"),
    ...nameItems("Inviter", r.inviter.name),
    idItem("Inviter user ID", r.inviter.id, "Copy inviter user ID"),
    { label: "Friend joined", value: formatDateTimeLine(r.friend.createdAt) },
    { label: "Conversions", value: `${r.totals.slots} of ${r.maxConversions}` },
    { label: "Inviter earned", value: formatMoney(r.totals.earned, CURRENCY) },
    {
      label: "Friend received",
      value: formatMoney(r.totals.friendReceived, CURRENCY),
    },
  ];
}

/** One bonus behind board 1E. */
export function bonusFacts(line: ReferralReceiptLine): KeyValueItem[] {
  return [
    idItem(
      "Conversion ID",
      line.conversion_id,
      `Copy conversion ID ${line.conversion_id}`,
    ),
    { label: "Bonus", value: formatMoney(line.bonus, CURRENCY) },
    { label: "State", value: bonusWords(line) },
    {
      label: "Paid",
      value: line.paid_at ? formatDateTimeLine(line.paid_at) : "Not paid yet",
    },
    {
      label: "Friend received",
      value:
        line.friend_received === null
          ? EMPTY_VALUE
          : formatMoney(line.friend_received, CURRENCY),
    },
    { label: "Share", value: `${line.percent}%` },
  ];
}

/** The server's words, as they came. */
export function serverWords(error: unknown): string {
  return getApiErrorMessage(error, "The server did not answer.");
}

/** The classic export's columns, in its order, so the sheets finance keeps still line up (ReferralManagement.tsx). */
export const REFERRAL_CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "inviterName", header: "inviter" },
  { key: "inviterId", header: "inviterId" },
  { key: "friendName", header: "friend" },
  { key: "friendId", header: "friendId" },
  { key: "createdAt", header: "createdAt" },
  { key: "conversions", header: "conversions" },
  { key: "earned", header: `earned_${CURRENCY}` },
  { key: "pending", header: `pending_${CURRENCY}` },
];

/*
 * #5244: board 1C's save, and how a save with no answer reports itself.
 */

/** A Pause, Resume, rules or bonus period save with no answer by then is not confirmed (#5244). */
export const SAVE_TIMEOUT_MS = 30_000;

/** The save had no answer in time. The request may still reach the server and save. */
export class SaveNotConfirmedError extends Error {
  /** The save's number (useSaveProgramme); its late answer carries the same one (#5281). */
  readonly save: number | null;

  constructor(save: number | null = null) {
    super(
      `The server did not answer within ${SAVE_TIMEOUT_MS / 1000} seconds.`,
    );
    this.name = "SaveNotConfirmedError";
    this.save = save;
  }
}

/** The number of the save a deadline ended; null for any other error, such as a 5xx (#5281). */
export function saveOf(error: unknown): number | null {
  return error instanceof SaveNotConfirmedError ? error.save : null;
}

/**
 * Only a 4xx answer proves nothing was saved: on this route every refusal (the
 * global pipe, RolesGuard, the hold-alone rule, the rule checks) comes before
 * the write (referral-programme.service.ts save). No answer, a 5xx or the
 * deadline may follow a committed write.
 */
export function saveRefused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** A save that is not confirmed, in words: never "not saved" (#5244). */
export function unconfirmedWords(action: string, error: unknown): string {
  return `${action} is not confirmed. ${sentence(serverWords(error))} It may still have been saved. The cards below show the server's latest answer.`;
}

/** Board 1C as SaveReferralProgrammeDto takes it (#5239). A null clears that field. */
export type PeriodPayload = {
  bonus_period_starts_at?: string | null;
  bonus_period_ends_at?: string | null;
  bonus_period_max_conversions?: number | null;
  bonus_period_max_cap?: number | null;
};

/** Every save the page sends. The pause only ever goes on its own. */
export type SavePayload = RulesPayload | PausePayload | PeriodPayload;

/** Clear: the four fields as null, and nothing else (#5244). */
export const CLEAR_PERIOD_PAYLOAD: PeriodPayload = {
  bonus_period_starts_at: null,
  bonus_period_ends_at: null,
  bonus_period_max_conversions: null,
  bonus_period_max_cap: null,
};

/** The conversions that count: the everyday number (null), no limit (0), or a number. */
type PeriodLimit = "usual" | "none" | "number";

/** Board 1C's boxes. Days are Bangkok days (YYYY-MM-DD) or "". An empty cap is the usual cap. */
export type PeriodDraft = {
  starts: string;
  ends: string;
  limit: PeriodLimit;
  count: string;
  cap: string;
};

type PeriodBox = "starts" | "ends" | "count" | "cap";

/** Each box's help line, and the words of each refusal (the API's own where it has them). */
export const PERIOD_HELP = {
  starts: "The first day. It starts at 00:00, Bangkok time.",
  ends: "The last day, which counts. It ends at 23:59, Bangkok time.",
  bothDates:
    "A special bonus period needs both dates. One on its own does nothing at all.",
  realDate: "Choose a date that exists.",
  endBeforeStart: "The period cannot end before it starts.",
  limit:
    "How many approved conversions of each friend earn while the period runs.",
  count: "A whole number from 1 to 1000. For no limit, choose No limit.",
  cap: "0 or more, up to 100,000,000, with at most 2 decimals. 0 means no cap. Leave it empty for the usual cap.",
} as const;

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const COUNT_TEXT = /^\d{1,4}$/;
const CAP_TEXT = /^\d+(?:\.\d{1,2})?$/;
/** MAX_ADMIN_MONEY_AMOUNT (apps/api/src/common/admin-money-amount.ts), as digits. */
const CAP_CEILING = "100000000";

function isDay(text: string): boolean {
  if (!DAY_TEXT.test(text)) return false;
  const [year, month, day] = text.split("-").map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
}

/** At most 100000000, judged on the digits, never through floating point. */
function capWithinCeiling(text: string): boolean {
  const [whole, fraction = ""] = text.split(".");
  const digits = whole.replace(/^0+(?=\d)/, "");
  if (digits.length !== CAP_CEILING.length) {
    return digits.length < CAP_CEILING.length;
  }
  if (digits !== CAP_CEILING) return digits < CAP_CEILING;
  return /^0*$/.test(fraction);
}

function bangkokDayOf(value: string | null): string {
  if (value === null) return "";
  return bangkokDayKey(Date.parse(value)) ?? "";
}

/**
 * The stored period as 1C's boxes. Each date is read back as its Bangkok day,
 * so the API's +07:00 answer shows the day that was typed, on any machine.
 */
export function periodDraftFrom(period: BonusPeriod | null): PeriodDraft {
  const conversions = period?.maxConversions ?? null;
  const cap = period?.maxCap ?? null;
  return {
    starts: bangkokDayOf(period?.startsAt ?? null),
    ends: bangkokDayOf(period?.endsAt ?? null),
    limit:
      conversions === null ? "usual" : conversions === 0 ? "none" : "number",
    count: conversions !== null && conversions > 0 ? String(conversions) : "",
    cap: cap === null ? "" : String(cap),
  };
}

function countOf(d: PeriodDraft): number | null {
  if (d.limit === "usual") return null;
  if (d.limit === "none") return 0;
  return Number(d.count.trim());
}

/**
 * Whether any box differs from the period the form was opened on. A new
 * choice of conversions counts as a change even before its box is filled, so
 * an empty number box is marked (and never sent as 0).
 */
export function periodChanged(d: PeriodDraft, base: PeriodDraft): boolean {
  return (
    d.starts.trim() !== base.starts ||
    d.ends.trim() !== base.ends ||
    d.limit !== base.limit ||
    (d.limit === "number" && d.count.trim() !== base.count) ||
    d.cap.trim() !== base.cap
  );
}

/**
 * Every box the server would refuse (save-referral-programme.dto.ts and
 * validateBonusPeriodPatch), judged before anything is sent.
 */
export function periodErrors(
  d: PeriodDraft,
): Partial<Record<PeriodBox, string>> {
  const errors: Partial<Record<PeriodBox, string>> = {};
  const starts = d.starts.trim();
  const ends = d.ends.trim();
  if (starts === "") errors.starts = PERIOD_HELP.bothDates;
  else if (!isDay(starts)) errors.starts = PERIOD_HELP.realDate;
  if (ends === "") errors.ends = PERIOD_HELP.bothDates;
  else if (!isDay(ends)) errors.ends = PERIOD_HELP.realDate;
  // Equal days are one whole day. YYYY-MM-DD text sorts as the days do.
  if (!errors.starts && !errors.ends && ends < starts) {
    errors.ends = PERIOD_HELP.endBeforeStart;
  }
  if (d.limit === "number") {
    const count = d.count.trim();
    if (!COUNT_TEXT.test(count) || Number(count) < 1 || Number(count) > 1000) {
      errors.count = PERIOD_HELP.count;
    }
  }
  const cap = d.cap.trim();
  if (cap !== "" && !(CAP_TEXT.test(cap) && capWithinCeiling(cap))) {
    errors.cap = PERIOD_HELP.cap;
  }
  return errors;
}

/**
 * 1C's body: only what changed against the period the form was opened on.
 * The two days go together as date-only strings (the API stores a start at
 * 00:00 and an end at 23:59:59.999 Bangkok time), so the saved pair is the
 * whole days the form shows. Never the pause: the API refuses a save that
 * carries it with anything else (#5239). null when nothing changed or a box
 * is wrong.
 */
export function periodPayload(
  d: PeriodDraft,
  base: PeriodDraft,
): PeriodPayload | null {
  if (!periodChanged(d, base)) return null;
  if (Object.keys(periodErrors(d)).length > 0) return null;
  const payload: PeriodPayload = {};
  const starts = d.starts.trim();
  const ends = d.ends.trim();
  if (starts !== base.starts || ends !== base.ends) {
    payload.bonus_period_starts_at = starts;
    payload.bonus_period_ends_at = ends;
  }
  const count = countOf(d);
  if (count !== countOf(base)) payload.bonus_period_max_conversions = count;
  const cap = d.cap.trim();
  // The number is made from the checked text only here: String(Number(cap))
  // gives the same digits back for every value the check accepts.
  if (cap !== base.cap) {
    payload.bonus_period_max_cap = cap === "" ? null : Number(cap);
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

/** Whether the server holds any period field: Clear is offered only then. */
export function hasStoredPeriod(period: BonusPeriod): boolean {
  return (
    period.startsAt !== null ||
    period.endsAt !== null ||
    period.maxConversions !== null ||
    period.maxCap !== null
  );
}

/** The start the server will store for a day, in the page's Bangkok format. */
export function periodStartsHelp(day: string): string {
  const text = day.trim();
  return isDay(text)
    ? `From ${periodBoundaryLine(`${text}T00:00:00.000+07:00`)}, Bangkok time.`
    : PERIOD_HELP.starts;
}

/** The end the server will store for a day: the last millisecond of that Bangkok day. */
export function periodEndsHelp(day: string): string {
  const text = day.trim();
  return isDay(text)
    ? `Until ${periodBoundaryLine(`${text}T23:59:59.999+07:00`)}, Bangkok time. The last day counts.`
    : PERIOD_HELP.ends;
}

/** A stalled save that answered after its deadline (#5244 review R3). */
export function lateWords(action: string): string {
  return `${action} was not confirmed, and has now answered. The cards show the server's latest answer.`;
}

/** The name of a line's Dismiss button: "Dismiss the note on pausing payouts". */
export function dismissLabel(action: string): string {
  return `Dismiss the note on ${action.charAt(0).toLowerCase()}${action.slice(1)}`;
}
