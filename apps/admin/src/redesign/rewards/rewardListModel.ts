/**
 * Page 4's list give (#4373 slices 2a and 2b, `POST /admin/rewards/give`,
 * #3504 S1 and S2): which give the page draws, the checks before Review, the
 * paid date and time, and the words for a list and its rows. A reward that
 * pays now sends no `pay_at`; one that pays later sends the text
 * `@/lib/rewardPayAt` writes, kept with the row's key.
 */
import {
  ADMIN_V2_REWARD_LIST_MAX_ROWS,
  ADMIN_V2_REWARD_PAY_AT_MAX_DAYS,
  ADMIN_V2_REWARD_REASON_MAX_LENGTH,
  adminV2RewardAmountMinor,
  adminV2RewardMinorText,
  adminV2RewardPayAtMs,
} from "@gogocash/contracts";
import type { AdminV2RewardNotGivenCode } from "@gogocash/contracts";

import {
  isRewardListRowDone,
  type RewardListIntent,
  type RewardListRow,
} from "@/lib/rewardListCommand";
import { payAtText } from "@/lib/rewardPayAt";
import type { AdminFeatureKey, AdminFeatureStatus } from "@/types/adminModules";

import { formatDateTimeLine } from "../format";

import {
  COMPENSATION_RULE,
  REFERENCE_MAX,
  REWARD_CURRENCIES,
  amountProblem,
  type RewardCurrency,
  type RewardKindChoice,
} from "./rewardsModel";

/** REWARD_BATCH_ENABLED with the reward record switch (#3504 S1). */
const REWARD_LIST_FEATURE = "reward_list" as AdminFeatureKey;
/** REWARD_SCHEDULE_ENABLED with the reward record switch (#3504 S2). */
const REWARD_SCHEDULE_FEATURE = "reward_schedule" as AdminFeatureKey;
const DAY_MS = 86_400_000;

export const LIST_REASON_MAX = ADMIN_V2_REWARD_REASON_MAX_LENGTH;
export const LIST_FULL = `A list holds at most ${ADMIN_V2_REWARD_LIST_MAX_ROWS} rewards. Give this list first.`;
export const LIST_OFF_WORDS =
  "Giving a list of rewards is switched off on the server. Give or clear the saved list below.";
export const LIST_PENDING =
  "Rewards in this list were sent from this browser with no clear answer, so they may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. Another list waits until each has an answer.";
export const SINGLE_FIRST =
  "A reward sent from this browser has no clear answer yet. Retry it below. The list of several rewards opens here once it has an answer and this page is opened again.";
/** Both held: the single reward first, and why the list waits (the 2a money review, LOW-1). */
export const SINGLE_FIRST_LIST_KEPT =
  "A reward sent from this browser has no clear answer yet. Retry it below. This browser also keeps a list of rewards: it opens here once this reward has an answer.";
/** The kept list, drawn once the single reward before it has its answer. */
export const LIST_AFTER_SINGLE =
  "The reward sent before has its answer: see it in Given rewards. This browser's saved list is below.";
/** The list switch is off while rewards wait for an answer (the 2a money review, LOW-3). */
export const LIST_OFF_UNRESOLVED_WORDS =
  "Giving a list is switched off on the server. These rewards may have been given, and can be sent again only once it is back on. Until then this browser cannot give rewards.";
/** The board's rule (`Rewards.dc.html:1595`), while a reward can pay later. */
export const LIST_SCHEDULE_RULES =
  "Rewards go into the member's wallet on the paid date and time you set, and can then be withdrawn. They can't be undone here. Missing orders are not paid here: claim them with the partner on Missing conversions.";
export const PAID_DATE_HELP = "Leave the date and the time empty to pay now.";
export const PAID_TIME_HELP = "24-hour, in your time zone.";
const PAID_BOTH =
  "Enter both a paid date and a paid time, or leave both empty to pay now.";
const PAID_NO_SUCH_TIME =
  "This date and time does not exist in your time zone. Pick another time.";
const PAID_LATER =
  "Pick a paid time later than now, or leave both empty to pay now.";
const PAID_TOO_FAR = `A reward can be paid at most ${ADMIN_V2_REWARD_PAY_AT_MAX_DAYS} days ahead.`;

const NOT_GIVEN_WORDS: Readonly<Record<AdminV2RewardNotGivenCode, string>> = {
  wallet_frozen:
    "Not given: the member's wallet is frozen. Unfreeze it, then give the list again.",
  member_not_found: "Not given: no member has this member ID.",
  account_closed:
    "Not given: the account is closed (anonymized, being deleted, or merged into another account).",
  key_conflict:
    "Not given: this reward's key already names a different reward.",
  failed:
    "Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice.",
};
const EARLIER_SEND =
  " An earlier send had no clear answer: if you remove it, check Given rewards before you give this reward again.";
const KIND_WORD = { giveaway: "Giveaway", prize: "Prize" } as const;

export type ListSwitch = "loading" | "on" | "off";

/** The list switch as `GET /admin/feature-status` reports it; a failed read is off. */
export function rewardListSwitch(input: {
  data?: readonly AdminFeatureStatus[];
  isError: boolean;
}): ListSwitch {
  if (input.data === undefined) return input.isError ? "off" : "loading";
  const row = input.data.find((feature) => feature.key === REWARD_LIST_FEATURE);
  return row?.enabled === true ? "on" : "off";
}

/** Whether the server reports `reward_schedule` on; loading, unknown or failed is off. */
export function rewardScheduleOn(
  data: readonly AdminFeatureStatus[] | undefined,
): boolean {
  const row = data?.find((feature) => feature.key === REWARD_SCHEDULE_FEATURE);
  return row?.enabled === true;
}

/**
 * Which give the page draws: a single reward still waiting for an answer
 * first (slice 1's give shows it and its Retry; the 2a money review, LOW-1);
 * then a list this browser kept, always, so its keys can be sent again; else
 * the list while the server reports it on, and today's single give otherwise.
 */
export function giveMode(input: {
  ready: boolean;
  listSwitch: ListSwitch;
  singlePending: boolean;
  listSaved: boolean;
}): "loading" | "list" | "single" {
  if (!input.ready) return "loading";
  if (input.singlePending) return "single";
  if (input.listSaved) return "list";
  if (input.listSwitch === "loading") return "loading";
  return input.listSwitch === "on" ? "list" : "single";
}

/** Why Review stays off for these settings, or null. */
export function listRowProblem(draft: {
  kind: RewardKindChoice;
  reference: string;
  currency: RewardCurrency;
  amount: string;
  reason: string;
}): string | null {
  if (draft.kind === "") return "Choose a type.";
  if (draft.kind === "compensation") return COMPENSATION_RULE;
  const amount = amountProblem(draft.amount, draft.currency);
  if (amount !== null) return amount;
  const reason = draft.reason.trim();
  if (reason === "") return "Enter a reason.";
  if (reason.length > LIST_REASON_MAX) {
    return `A reason is at most ${LIST_REASON_MAX} characters.`;
  }
  if (draft.reference.trim().length > REFERENCE_MAX) {
    return `A reference is at most ${REFERENCE_MAX} characters.`;
  }
  return null;
}

type PaidWhen = Readonly<{
  /** The Paid date field: `YYYY-MM-DD`, or "". */
  date: string;
  /** The Paid time field: `HH:MM`, or "". */
  time: string;
  /** The viewer's zone (`viewerTimeZone`). */
  timeZone: string;
  /** The browser's clock, ms since 1970. */
  nowMs: number;
}>;

/**
 * The `pay_at` a card pins, or why Review stays off. Both fields empty pays
 * now and sends no `pay_at`. The browser's clock only advises ("later than
 * now", "at most 90 days ahead"); the server's window decides when the list
 * is sent, and its refusal keeps every key.
 */
export function listPayAt(when: PaidWhen): {
  payAt: string | null;
  problem: string | null;
} {
  const date = when.date.trim();
  const time = when.time.trim();
  if (date === "" && time === "") return { payAt: null, problem: null };
  if (date === "" || time === "") return { payAt: null, problem: PAID_BOTH };
  const payAt = payAtText(date, time, when.timeZone);
  const payAtMs = payAt === null ? null : adminV2RewardPayAtMs(payAt);
  if (payAt === null || payAtMs === null) {
    return { payAt: null, problem: PAID_NO_SUCH_TIME };
  }
  if (payAtMs <= when.nowMs) return { payAt: null, problem: PAID_LATER };
  if (payAtMs > when.nowMs + ADMIN_V2_REWARD_PAY_AT_MAX_DAYS * DAY_MS) {
    return { payAt: null, problem: PAID_TOO_FAR };
  }
  return { payAt, problem: null };
}

/** A card's Paid date for a later payout, in the viewer's zone; null pays now. */
export function paidDateText(intent: RewardListIntent): string | null {
  if (intent.pay_at === null) return null;
  const payAtMs = adminV2RewardPayAtMs(intent.pay_at);
  return payAtMs === null ? intent.pay_at : formatDateTimeLine(payAtMs);
}

/** The board's words for a member already in the list (`Rewards.dc.html:1468`). */
export function takenWords(name: string): string {
  return `${name} is already in the list below.`;
}

/** The board's hint (`Rewards.dc.html:1679`). */
export function listHint(name: string): string {
  return `${name} is filled in but not in the list yet. Review reward to add them.`;
}

/** A card's Payout line: "Giveaway · Campaign LINE-1014". */
export function listPayoutLine(intent: RewardListIntent): string {
  const kind = KIND_WORD[intent.reward_kind];
  return intent.reference ? `${kind} · ${intent.reference}` : kind;
}

function rewardsWord(count: number): string {
  return count === 1 ? "1 reward" : `${count} rewards`;
}

/**
 * Each currency's total, added in whole minor units (integers, exact) and
 * never across currencies: ["60.00 THB", "0.29 USD"].
 */
function totals(intents: readonly RewardListIntent[]): string[] {
  const minor: Record<RewardCurrency, number> = { THB: 0, USD: 0 };
  for (const intent of intents) {
    minor[intent.currency] += adminV2RewardAmountMinor(intent.amount) ?? 0;
  }
  return REWARD_CURRENCIES.filter((code) => minor[code] > 0).map(
    (code) => `${adminV2RewardMinorText(minor[code])} ${code}`,
  );
}

/** The board's chip: "2 rewards · 60.00 THB". */
export function listChip(intents: readonly RewardListIntent[]): string {
  return [rewardsWord(intents.length), ...totals(intents)].join(" · ");
}

export function listGiveLabel(count: number): string {
  return `Give ${rewardsWord(count)}`;
}

/**
 * The tick (`Rewards.dc.html:1677-1678`): for rewards that pay now, or, when
 * any pays later, with the paid dates.
 */
export function listTickText(count: number, later = false): string {
  if (later) {
    if (count === 1) {
      return "I checked the member, the type, the amount, the reason and the paid date. It goes into the member's wallet on the paid date, and this can't be undone here.";
    }
    const who = count === 2 ? "both members" : `all ${count} members`;
    return `I checked ${who}, types, amounts, reasons and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.`;
  }
  if (count === 1) {
    return "I checked the member, the type, the amount and the reason. It goes into the member's wallet now, and this can't be undone here.";
  }
  const who = count === 2 ? "both members" : `all ${count} members`;
  return `I checked ${who}, types, amounts and reasons. Each reward goes into its member's wallet now, and this can't be undone here.`;
}

/** A card's answer, from the server's proven answer for that row only. */
export function rowOutcomeWords(row: RewardListRow): string | null {
  const { answer } = row;
  if (answer === null) {
    return row.sent
      ? "No clear answer yet, so it may have been given. Give the list again: it is sent with the same key and never pays twice."
      : null;
  }
  if (answer.outcome === "paid") {
    return answer.replayed
      ? "Already given by an earlier send. Not paid again."
      : "Given. In the member's wallet now.";
  }
  if (answer.outcome === "scheduled") {
    const when = formatDateTimeLine(answer.pay_at);
    return answer.replayed
      ? `Already scheduled by an earlier send, for ${when}. Not scheduled again.`
      : `Scheduled for ${when}. It goes into the member's wallet then.`;
  }
  const words = NOT_GIVEN_WORDS[answer.code];
  return row.sent && answer.code !== "failed"
    ? `${words}${EARLIER_SEND}`
    : words;
}

/** A later payout's slot: its time as the server kept it, in the viewer's zone. */
function slotOf(row: RewardListRow): string {
  return row.answer?.outcome === "scheduled"
    ? formatDateTimeLine(row.answer.pay_at)
    : "";
}

/** The board's ending for rewards given now and later (`Rewards.dc.html:1697-1701`). */
function doneTail(nowCount: number, later: readonly RewardListRow[]): string {
  const one = nowCount + later.length === 1;
  if (later.length === 0) {
    return one
      ? "is in the member's wallet now."
      : "are in the members' wallets now.";
  }
  const slots = [...new Set(later.map(slotOf))];
  if (nowCount === 0 && slots.length === 1) {
    return one
      ? `is scheduled for ${slots[0]} and goes into the wallet then.`
      : `are scheduled for ${slots[0]} and go into the wallets then.`;
  }
  if (nowCount === 0) {
    return "are scheduled and go into the wallets on their paid dates.";
  }
  return `· ${nowCount} in the wallet now, ${later.length} on ${later.length === 1 ? "its" : "their"} paid date.`;
}

function wereWord(count: number): string {
  return count === 1 ? "1 reward was" : `${count} rewards were`;
}

/**
 * Done, from the proven answers (`Rewards.dc.html:1691-1702`): a reward this
 * send paid now or scheduled is given; one the server replayed is said to be
 * given or scheduled earlier, never again.
 */
export function listDoneWords(
  rows: readonly RewardListRow[],
  adminName: string,
): string {
  const freshNow = rows.filter(
    (row) => row.answer?.outcome === "paid" && !row.answer.replayed,
  );
  const freshLater = rows.filter(
    (row) => row.answer?.outcome === "scheduled" && !row.answer.replayed,
  );
  const replayedNow = rows.filter(
    (row) => row.answer?.outcome === "paid" && row.answer.replayed,
  );
  const replayedLater = rows.filter(
    (row) => row.answer?.outcome === "scheduled" && row.answer.replayed,
  );
  const fresh = [...freshNow, ...freshLater];
  const parts: string[] = [];
  if (fresh.length > 0) {
    const money = totals(fresh.map((row) => row.intent)).join(" and ");
    parts.push(
      `Given. ${rewardsWord(fresh.length)} (${money}) ${doneTail(freshNow.length, freshLater)}`,
    );
  }
  if (replayedNow.length > 0) {
    parts.push(
      `${wereWord(replayedNow.length)} already given by an earlier send and not paid again.`,
    );
  }
  if (replayedLater.length > 0) {
    parts.push(
      `${wereWord(replayedLater.length)} already scheduled by an earlier send and not scheduled again.`,
    );
  }
  parts.push(`Logged as given by ${adminName || "you"}.`);
  return parts.join(" ");
}

/** After an answer where some rewards were not given. */
export function listSummaryWords(rows: readonly RewardListRow[]): string {
  const given = rows.filter(isRewardListRowDone).length;
  const notGiven = rows.filter(
    (row) => row.answer?.outcome === "not_given",
  ).length;
  return `${given} given, ${notGiven} not given. Each reward's answer is on its card below.`;
}

/** A refusal of the whole list: the server's words, and that every key stays. */
export function listRefusedWords(words: string): string {
  return `${words} Every reward keeps its key. Fix the cause or remove rewards, then give the list again.`;
}

/** No answer, or one that did not prove every reward. */
export function listUnsureWords(words: string): string {
  return `${words} Some rewards may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice.`;
}

/** The first record the answer paid, for Given rewards to mark. */
export function firstPaidRecordId(
  rows: readonly RewardListRow[],
): string | null {
  for (const row of rows) {
    if (row.answer?.outcome === "paid") return row.answer.record_id;
  }
  return null;
}
