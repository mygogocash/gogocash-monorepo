/**
 * Page 4's list give (#4373 slices 2a and 2b, `POST /admin/rewards/give`,
 * #3504 S1 and S2): which give the page draws, the checks before Review, the
 * paid date and time, and the words for a list and its rows. A reward that
 * pays now sends no `pay_at`; one that pays later sends the text
 * `@/lib/rewardPayAt` writes, kept with the row's key. A later reward whose
 * time passed with no clear answer is pointed at Pay now instead (#5421).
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
  canPayRewardListRowNow,
  isRewardListRowKeptEarlier,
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
/**
 * The kept list, drawn once the single reward before it stopped waiting with
 * nothing saved: its Retry was refused and released (the 2b-1 review, round
 * 2). Fixed words, so the single give stays as it is (#5421, decision 5).
 */
export const SINGLE_REFUSED =
  "The reward sent before was refused and not given. Check Given rewards before you give it again. This browser's saved list is below.";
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
/** A retry answered not given may have paid, so it stays (the #5410 review, LOW-2). */
const EARLIER_SEND =
  " An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key, or check Given rewards.";
const NO_ANSWER_YET = "No clear answer yet, so it may have been given.";
const GIVE_AGAIN =
  "Give the list again: it is sent with the same key and never pays twice.";
const PAY_NOW_WAITING =
  "Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice.";
const PAID_NOW_INSTEAD =
  "Given now instead of at its paid time. In the member's wallet now.";
const KEPT_EARLIER =
  "Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. Check Given rewards for it.";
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

/**
 * The way forward for a card Pay now instead can send at `nowMs` (#5421, the
 * 2b-1 review, LOW-3): its paid time, in the viewer's zone; null otherwise.
 */
function payNowWay(row: RewardListRow, nowMs: number | undefined) {
  if (
    nowMs === undefined ||
    row.payNow ||
    !canPayRewardListRowNow(row, nowMs)
  ) {
    return null;
  }
  return `Its paid time, ${paidDateText(row.intent)}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice.`;
}

/**
 * A card's answer, from the server's proven answer for that row only. With
 * the browser's clock, a later reward Pay now instead can send says so.
 */
export function rowOutcomeWords(
  row: RewardListRow,
  nowMs?: number,
): string | null {
  const { answer } = row;
  const payNow = payNowWay(row, nowMs);
  if (answer === null) {
    if (!row.sent) return null;
    if (row.payNow) return PAY_NOW_WAITING;
    return `${NO_ANSWER_YET} ${payNow ?? GIVE_AGAIN}`;
  }
  if (answer.outcome === "paid") {
    if (answer.replayed) {
      return "Already given by an earlier send. Not paid again.";
    }
    return row.payNow ? PAID_NOW_INSTEAD : "Given. In the member's wallet now.";
  }
  if (answer.outcome === "scheduled") {
    const when = formatDateTimeLine(answer.pay_at);
    return answer.replayed
      ? `Already scheduled by an earlier send, for ${when}. Not scheduled again.`
      : `Scheduled for ${when}. It goes into the member's wallet then.`;
  }
  if (isRewardListRowKeptEarlier(row)) return KEPT_EARLIER;
  const words = NOT_GIVEN_WORDS[answer.code];
  if (payNow !== null) return `${words} ${payNow}`;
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
 * given or scheduled earlier, never again; one kept earlier (#5421) is said
 * to be held by an earlier send, not paid now.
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
  const keptEarlier = rows.filter(isRewardListRowKeptEarlier);
  if (keptEarlier.length > 0) {
    parts.push(
      `${wereWord(keptEarlier.length)} kept earlier by an earlier send and not paid now: check Given rewards.`,
    );
  }
  parts.push(`Logged as given by ${adminName || "you"}.`);
  return parts.join(" ");
}

/**
 * After an answer where some rewards are not done: given now, scheduled and
 * kept earlier are counted apart (the 2b-1 review, INFO-2); a count of none
 * is left out.
 */
export function listSummaryWords(rows: readonly RewardListRow[]): string {
  const count = (test: (row: RewardListRow) => boolean) =>
    rows.filter(test).length;
  const parts: Array<[number, string]> = [
    [count((row) => row.answer?.outcome === "paid"), "given now"],
    [count((row) => row.answer?.outcome === "scheduled"), "scheduled"],
    [count(isRewardListRowKeptEarlier), "kept earlier"],
    [
      count(
        (row) =>
          row.answer?.outcome === "not_given" &&
          !isRewardListRowKeptEarlier(row),
      ),
      "not given",
    ],
    [count((row) => row.answer === null), "with no clear answer yet"],
  ];
  const counted = parts
    .filter(([total]) => total > 0)
    .map(([total, words]) => `${total} ${words}`);
  return `${counted.join(", ")}. Each reward's answer is on its card below.`;
}

/** "a", "a and b", "a, b and c". */
function namesText(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The server's 400 for a row's past paid time, "Row N: pay_at must be now or
 * later. ": its row number counts only the rows sent, so it can point at the
 * wrong card (`adminV2RewardRowMessage`).
 */
const PAST_ROW =
  /^Rows? \d+(?:(?:, | and )\d+)*: pay_at must be now or later\. /;

/**
 * A refusal of the whole list: the server's words, and that every key
 * stays. `stuck` names each saved reward Pay now instead can send (#5421,
 * the 2b-1 review, LOW-3): the words name them instead of the server's row
 * number and point at Pay now instead or Given rewards.
 */
export function listRefusedWords(
  words: string,
  stuck: readonly string[] = [],
): string {
  if (stuck.length === 0) {
    return `${words} Every reward keeps its key. Fix the cause or remove rewards, then give the list again.`;
  }
  const way =
    stuck.length === 1
      ? `The paid time for ${namesText(stuck)} has passed: press Pay now instead on its card, or check Given rewards.`
      : `The paid times for ${namesText(stuck)} have passed: press Pay now instead on each card, or check Given rewards.`;
  return `${words.replace(PAST_ROW, "")} ${way} Every reward keeps its key.`;
}

/** No answer, or one that did not prove every reward. */
export function listUnsureWords(words: string): string {
  return `${words} Some rewards may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice.`;
}

/** Pay now instead refused before any write (#5421): nothing changed. */
export function payNowRefusedWords(words: string): string {
  return `${words} Nothing was paid, and the reward keeps its key. Press Pay now instead again once the cause is fixed, or check Given rewards.`;
}

/** Pay now instead with no answer, or one that did not prove it (#5421). */
export function payNowUnsureWords(words: string): string {
  return `${words} It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice.`;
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
