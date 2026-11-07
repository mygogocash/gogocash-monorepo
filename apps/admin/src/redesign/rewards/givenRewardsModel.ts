/**
 * Given rewards list filters (#4178) and a later payout's state (#4373
 * slice 2b, #3504 S2b).
 * Server: `GET /admin/rewards` (`kind`, `given_by`, `from`, `to`, `q`,
 * `status`) and `POST /admin/rewards/scheduled/:id/cancel`.
 */

import {
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS,
} from "@gogocash/contracts";
import type {
  AdminV2RewardHistoryStatus,
  AdminV2RewardRowStatus,
  AdminV2RewardScheduleNotGivenCode,
} from "@gogocash/contracts";

import type {
  RewardHistoryKind,
  RewardHistoryRow,
} from "@/lib/api/adminModulesApi";

import { formatDateTimeLine } from "../format";
import { moneyText } from "./rewardsModel";

export type GivenRewardsKindFilter = "" | RewardHistoryKind;
export type GivenRewardsDateFilter = "" | "7d" | "30d" | "month";

export const GIVEN_REWARDS_KIND_OPTIONS: readonly {
  value: GivenRewardsKindFilter;
  label: string;
}[] = [
  { value: "", label: "All types" },
  { value: "prize", label: "Prizes" },
  { value: "giveaway", label: "Giveaways" },
  { value: "compensation", label: "Compensation" },
] as const;

export const GIVEN_REWARDS_DATE_OPTIONS: readonly {
  value: GivenRewardsDateFilter;
  label: string;
}[] = [
  { value: "", label: "All time" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "month", label: "This month" },
] as const;

/** #4373 slice 2b: the Status filter; Given, today's list, is the default. */
export const GIVEN_REWARDS_STATUS_OPTIONS: readonly {
  value: AdminV2RewardHistoryStatus;
  label: string;
}[] = [
  { value: "given", label: "Given" },
  { value: "scheduled", label: "Scheduled" },
  { value: "cancelled", label: "Cancelled" },
  { value: "not_given", label: "Not given" },
  { value: "failed", label: "Failed" },
  { value: "all", label: "All statuses" },
] as const;

export const GIVEN_REWARDS_PAGE_SIZE = 20;
const GIVEN_REWARDS_SEARCH_MAX = 100;

/** The line for every status but `scheduled`: the server's newest first. */
export const GIVEN_REWARDS_INTRO =
  "Every reward, newest first, with the admin who gave it and why. Kept on the server, not in this browser.";
/** `status=scheduled` comes in the server's order: the next payout first. */
export const SCHEDULED_INTRO =
  "Rewards waiting to be paid later, the next payout first, with the admin who scheduled them and why. Kept on the server, not in this browser.";
/** A cancel's 200 that does not show this payout cancelled. */
export const CANCEL_UNPROVEN =
  "The server's answer did not confirm the cancel. Given rewards was read again: check this reward's state there.";
/**
 * #5377: the session changed to another admin, which closes the cancel
 * dialog. It claims nothing: a cancel may already be on its way.
 */
export const CANCEL_SESSION_CHANGED =
  "The signed-in admin changed, so the cancel dialog closed. Check this reward's state in Given rewards, and press Cancel again if it is still scheduled.";

const KIND_LABEL: Record<RewardHistoryKind, string> = {
  prize: "Prize",
  giveaway: "Giveaway",
  compensation: "Compensation",
};

const SCHEDULE_NOT_GIVEN_WORDS: Readonly<
  Record<AdminV2RewardScheduleNotGivenCode, string>
> = {
  wallet_frozen: "Not paid at its time: the member's wallet was frozen.",
  member_not_found: "Not paid at its time: no member has this member ID.",
  account_closed:
    "Not paid at its time: the account was closed (anonymized, being deleted, or merged into another account).",
  account_disabled:
    "Not paid at its time: the account was disabled, so the member could not sign in.",
  key_conflict: "Not paid at its time: its key already named another reward.",
};

/** A later payout's state as the pill under its amount says it. */
export type RewardStatusTag =
  "Scheduled" | "Cancelled" | "Not given" | "Failed";

export function rewardKindLabel(
  kind: RewardHistoryKind | null | undefined,
): string {
  if (!kind) return "—";
  return KIND_LABEL[kind];
}

/** The first millisecond of a local calendar day, as the instant the API compares. */
function startOfLocalDay(
  year: number,
  monthIndex: number,
  day: number,
): string {
  return new Date(year, monthIndex, day, 0, 0, 0, 0).toISOString();
}

/**
 * The last millisecond of a local calendar day, as the instant the API
 * compares: the next day's start minus 1 ms. Where the clocks go back at
 * midnight (Santiago, Cairo), 23:59:59.999 comes twice and a local date
 * names the first, an hour early (#5377).
 */
function endOfLocalDay(year: number, monthIndex: number, day: number): string {
  return new Date(
    new Date(year, monthIndex, day + 1, 0, 0, 0, 0).getTime() - 1,
  ).toISOString();
}

/**
 * Map the Date select to inclusive `from` / `to` instants on local calendar
 * days. The API compares them as instants, so a date-only text would be
 * midnight UTC and drop the rest of the day. This month runs to the end of
 * its last day, so with Status Scheduled a payout due later this month is
 * kept (the 2b-2 money review, LOW-1). Empty gives no date params.
 */
export function dateFilterBounds(
  filter: GivenRewardsDateFilter,
  now: Date = new Date(),
): { from?: string; to?: string } {
  if (!filter) return {};
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (filter === "7d") {
    return { from: startOfLocalDay(y, m, d - 6), to: endOfLocalDay(y, m, d) };
  }
  if (filter === "30d") {
    return { from: startOfLocalDay(y, m, d - 29), to: endOfLocalDay(y, m, d) };
  }
  // This month (local), to the end of its last day.
  return { from: startOfLocalDay(y, m, 1), to: endOfLocalDay(y, m + 1, 0) };
}

/** Trim and cap `q` to the server's 100-character limit. */
export function normalizeRewardSearch(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, GIVEN_REWARDS_SEARCH_MAX);
}

/** A row's state; an API from before #3504 S2b sends none, and its rows are given. */
export function rewardRowStatus(row: RewardHistoryRow): AdminV2RewardRowStatus {
  return row.status ?? "given";
}

/** The row's time: when it was given, else when the later payout is set to pay. */
export function rewardRowTime(row: RewardHistoryRow): string | null {
  return row.given_at ?? row.pay_at ?? null;
}

/** The pill under a later payout's amount (`Rewards.dc.html:1720` draws Scheduled); none for a given row. */
export function rewardStatusTag(row: RewardHistoryRow): RewardStatusTag | null {
  switch (rewardRowStatus(row)) {
    case "scheduled":
      return "Scheduled";
    case "cancelled":
      return "Cancelled";
    case "not_given":
      return "Not given";
    case "failed":
      return "Failed";
    default:
      return null;
  }
}

/** The line under a later payout's reason: who cancelled it and why, or why it was not paid. */
export function rewardStatusNote(row: RewardHistoryRow): string | null {
  const status = rewardRowStatus(row);
  if (status === "cancelled") {
    const by = row.cancelled_by?.trim() || "an admin";
    const when = row.cancelled_at
      ? ` on ${formatDateTimeLine(row.cancelled_at)}`
      : "";
    const why = row.cancel_reason?.trim();
    return `Cancelled by ${by}${when}${why ? `: ${why}` : "."}`;
  }
  if (status === "not_given") {
    return row.not_given_code
      ? SCHEDULE_NOT_GIVEN_WORDS[row.not_given_code]
      : "Not paid at its time.";
  }
  if (status === "failed") {
    return `Not paid after ${ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS} tries. It does not pay by itself.`;
  }
  return null;
}

/** The member a row names: the username, else the member ID. */
export function rewardMemberName(row: RewardHistoryRow): string {
  return row.username?.trim() || row.user_id?.trim() || "the member";
}

function payoutWords(row: RewardHistoryRow): string {
  const when = row.pay_at ? ` on ${formatDateTimeLine(row.pay_at)}` : "";
  return `the payout of ${moneyText(row.amount, row.currency)} to ${rewardMemberName(row)}${when}`;
}

/** The cancel dialog's consequence: what stops, and that no money moves. */
export function cancelConsequence(row: RewardHistoryRow): string {
  return `This stops ${payoutWords(row)}. No money moves, and it can't be undone here.`;
}

/** Done, once the server's answer shows this payout cancelled. */
export function cancelDoneWords(row: RewardHistoryRow): string {
  return `Cancelled by you: ${payoutWords(row)} will not be paid. No money moved.`;
}

/** Why the reason is refused before anything is sent: 1 to 200 characters after trimming. */
export function cancelReasonProblem(reason: string): string | null {
  const text = reason.trim();
  if (text === "" || text.length > ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH) {
    return `A reason is 1 to ${ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH} characters.`;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A cancel's 200 proves it only when it is this payout's row, now cancelled. */
export function cancelProven(answer: unknown, scheduledId: string): boolean {
  return (
    isRecord(answer) &&
    answer.status === "cancelled" &&
    answer.scheduled_id === scheduledId
  );
}

/** 409 `REWARD_ALREADY_PAID` or `REWARD_NOT_SCHEDULED`: the payout is final already. */
export function cancelRefusedAsFinal(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const data = isRecord(error.data) ? error.data : {};
  const code = typeof error.code === "string" ? error.code : data.code;
  return (
    error.status === 409 &&
    (code === "REWARD_ALREADY_PAID" || code === "REWARD_NOT_SCHEDULED")
  );
}
