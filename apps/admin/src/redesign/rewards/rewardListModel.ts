/**
 * Page 4's list give (#4373 slices 2a and 2b, `POST /admin/rewards/give`,
 * #3504 S1 and S2): which give the page draws, the checks before Review, the
 * paid date and time, and the words for a list and its rows. A reward that
 * pays now sends no `pay_at`; one that pays later sends the text
 * `@/lib/rewardPayAt` writes, kept with the row's key. A later reward whose
 * time passed with no clear answer is pointed at Pay now instead (#5421).
 *
 * #5421 review round 1: a reward that may have been given is found in Given
 * rewards under More filters with Status set to All statuses, since the
 * default list shows paid rewards only and a later payout still waiting
 * would not be there (L5); a later reward held back while paying later is
 * off says so (L4).
 *
 * #5421 review round 2: every way forward for a reward this page may still
 * send says not to give it again by hand. Its key may hold nothing, so Given
 * rewards shows nothing, yet that key pays once it is sent again (M1). While
 * this page cannot tell whether paying later is on, a later reward is held
 * the same way, and the words say the page cannot tell (L1).
 *
 * #5532 (the #5515 review, round 3): a refused Give and the summary say not
 * to give again by hand a reward an earlier send may have given, and where
 * Given rewards shows it (L1); a reward whose paid time the server refused
 * as past is pointed at Pay now instead whatever this browser's clock says
 * (L2).
 *
 * #5532 round 2 (its fresh review): every message about a reward an earlier
 * send may have given ends with one sentence (`CHECK_IT`, `CHECK_EACH`) that
 * says where Given rewards shows it and ends with the guard (M2); the summary
 * says the same for a reward kept earlier, in words true for a key an earlier
 * send already holds (M1). A reward scheduled to pay later, now or by an
 * earlier send, says where Given rewards shows its state now, and the guard,
 * in a sentence of its own that never says it pays: an earlier send's
 * payout is answered as scheduled even once it was cancelled, not given or
 * failed (round 3, N1).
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
  isRewardListRowHeld,
  isRewardListRowKeptEarlier,
  isRewardListRowUnresolved,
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
/**
 * Where a reward an earlier send may hold shows: Given rewards' default list
 * has paid rewards only, so a later payout still waiting to pay is found
 * with All statuses (#5421 review round 1, L5).
 */
const FIND_IT =
  "look for it in Given rewards under More filters, with Status set to All statuses";
/** A reward Given rewards shows as Scheduled, or as given, still pays or was paid. */
const DO_NOT_GIVE_AGAIN =
  "Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
/**
 * After FIND_IT, for a reward this page may still send (#5421 review round
 * 2, M1): a key that holds nothing shows nothing in Given rewards, yet pays
 * once it is sent again, so "not there" is said to mean not given yet, never
 * that it may be given by hand.
 */
const MAY_STILL_PAY = `If it is not there, it has not been given yet, but the key this browser keeps can still pay it. ${DO_NOT_GIVE_AGAIN}`;
/** The same, for one of several rewards. */
const MAY_STILL_PAY_EACH =
  "If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
/**
 * #5532 round 2 (its fresh review, M2): the one sentence each message about
 * a reward an earlier send may have given ends with, so that every such
 * message says where Given rewards shows it and ends with the guard.
 */
const CHECK_IT = `To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
/** The same, for several rewards. */
const CHECK_EACH = `To see whether an earlier send gave one, ${FIND_IT}. ${MAY_STILL_PAY_EACH}`;
export const LIST_PENDING = `Rewards in this list were sent from this browser with no clear answer, so they may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. Each stays in the list until its answer is clear: Clear list keeps it and clears the rest. ${CHECK_EACH}`;
/** Every reward that may have been given is held back (#5421 review round 1, L4). */
export const LIST_PENDING_HELD = `Rewards in this list were sent from this browser with no clear answer, so they may have been given. Each stays in the list until its answer is clear: Clear list keeps it and clears the rest. ${CHECK_EACH}`;
/** Paying later is off: a later reward waits, and the others can be given (round 1, L4). */
export const LIST_HELD =
  "Paying later is switched off on the server, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once paying later is back on.";
/**
 * The same hold while this page cannot tell whether paying later is on: the
 * switch read is loading, failed, or names no such switch (round 2, L1).
 */
export const LIST_HELD_UNKNOWN =
  "This page cannot tell whether paying later is on, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once this page reads that paying later is on.";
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
export const LIST_OFF_UNRESOLVED_WORDS = `Giving a list is switched off on the server. These rewards may have been given, and can be sent again only once it is back on. Until then this browser cannot give rewards. ${CHECK_EACH}`;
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
  // #5376: a disabled account (it cannot sign in) takes no credit.
  account_disabled:
    "Not given: the account is disabled, so the member cannot sign in.",
  key_conflict:
    "Not given: this reward's key already names a different reward.",
  // #5862 R-M1, review round 1 L-3: no admin credit to the admin's own member account.
  own_account:
    "Not given: this is your own member account. Ask another admin to give it.",
  failed:
    "Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice.",
};
/** The cause alone, for a reward held back while paying later is off (round 1, L4). */
const NOT_GIVEN_CAUSE: Readonly<Record<AdminV2RewardNotGivenCode, string>> = {
  ...NOT_GIVEN_WORDS,
  wallet_frozen: "Not given: the member's wallet is frozen.",
  failed: "Not given: the server could not write it.",
};
/**
 * #5532 (the #5515 review, round 3, L1): the summary's ending while a reward
 * in the list may still pay, since an earlier send of its key had no clear
 * answer: where Given rewards shows it, and the guard.
 */
const SUMMARY_MAY_STILL_PAY = `For each reward an earlier send may have given, ${FIND_IT}. ${MAY_STILL_PAY}`;
/**
 * #5532 round 2 (its fresh review, M1): the summary's ending while a reward
 * kept earlier is in the list. An earlier send of its key holds it, so it is
 * never sent again and it may be paid already or still waiting to pay: never
 * MAY_STILL_PAY, whose "the key this browser keeps can still pay it" is false
 * for a key that is never sent again.
 */
const SUMMARY_KEPT_EARLIER = `Each reward kept earlier is held by an earlier send of its key and may be paid already or still scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/**
 * #5532 round 2 (AC1): a reward scheduled to pay later, by this send or an
 * earlier one. Given rewards' default list shows paid rewards only, so the
 * words say where it shows. Round 3 (the round-2 review, N1): the server
 * answers an earlier send's later payout as scheduled even once it paid, was
 * cancelled, was not given or failed (`AdminV2RewardRowResult`), and a card
 * can be read after a cancel, so this sentence never says it pays: it points
 * at its state now, and the guard lets a Cancelled, Not given or Failed
 * payout be given by hand, since it never pays by itself. Never the
 * earlier-send sentence: its key is not sent again.
 */
const SCHEDULED_GUARD = `To see its state now, ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/** The same, after a list's done words or its summary. */
const SCHEDULED_GUARD_EACH = `To see each scheduled reward's state now, ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/** A retry answered not given may have paid, so it stays (the #5410 review, LOW-2). */
const EARLIER_SEND = ` An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key. To see whether the earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const NO_ANSWER_YET = "No clear answer yet, so it may have been given.";
const GIVE_AGAIN = `Give the list again: it is sent with the same key and never pays twice. ${CHECK_IT}`;
const PAY_NOW_WAITING = `Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`;
const PAID_NOW_INSTEAD =
  "Given now instead of at its paid time. In the member's wallet now.";
const KEPT_EARLIER = `Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
const KIND_WORD = { giveaway: "Giveaway", prize: "Prize" } as const;

export type ListSwitch = "loading" | "on" | "off";

/**
 * `reward_schedule` as this page knows it (#5421 review round 2, L1):
 * "unknown" while the switch read is loading, after it failed, or when the
 * server names no such switch. Give holds a later reward back unless it is
 * "on", and the words say whether the server switched it off.
 */
export type ScheduleSwitch = "on" | "off" | "unknown";
type HeldBecause = Exclude<ScheduleSwitch, "on">;

/** A held reward that may have been given (#5421 review round 1, L4). */
const HELD_SENT: Readonly<Record<HeldBecause, string>> = {
  off: `Paying later is switched off on the server, so it is held back with its key and not sent: the other rewards can still be given. Once paying later is back on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`,
  unknown: `This page cannot tell whether paying later is on, so it is held back with its key and not sent: the other rewards can still be given. Once this page reads that paying later is on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`,
};
/** A held reward never sent. */
const HELD_NOT_SENT: Readonly<Record<HeldBecause, string>> = {
  off: "Paying later is switched off on the server, so it is held back and not sent. Remove it, or give the list again once paying later is back on.",
  unknown:
    "This page cannot tell whether paying later is on, so it is held back and not sent. Remove it, or give the list again once this page reads that paying later is on.",
};
/** The summary's count of held rewards. */
const HELD_COUNT: Readonly<Record<HeldBecause, string>> = {
  off: "held back while paying later is off",
  unknown: "held back while this page cannot tell whether paying later is on",
};

/** The list switch as `GET /admin/feature-status` reports it; a failed read is off. */
export function rewardListSwitch(input: {
  data?: readonly AdminFeatureStatus[];
  isError: boolean;
}): ListSwitch {
  if (input.data === undefined) return input.isError ? "off" : "loading";
  const row = input.data.find((feature) => feature.key === REWARD_LIST_FEATURE);
  return row?.enabled === true ? "on" : "off";
}

/**
 * `reward_schedule` as the server reports it; still loading, a failed read
 * or a server that names no such switch is "unknown", never "off", as
 * `featureReportedOff` reads a switch (#5421 review round 2, L1).
 */
export function rewardScheduleSwitch(
  data: readonly AdminFeatureStatus[] | undefined,
): ScheduleSwitch {
  const row = data?.find((feature) => feature.key === REWARD_SCHEDULE_FEATURE);
  if (row === undefined) return "unknown";
  return row.enabled ? "on" : "off";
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
 * The way forward for a card Pay now instead can send at `nowMs`, or because
 * the server refused its paid time as past (`serverPast`, #5532) (#5421, the
 * 2b-1 review, LOW-3): its paid time, in the viewer's zone; null otherwise.
 * With no clock, only the server's refusal shows the time passed.
 */
function payNowWay(
  row: RewardListRow,
  nowMs: number | undefined,
  serverPast: boolean,
) {
  if (
    row.payNow ||
    !canPayRewardListRowNow(row, nowMs ?? Number.NEGATIVE_INFINITY, serverPast)
  ) {
    return null;
  }
  return `Its paid time, ${paidDateText(row.intent)}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice. ${CHECK_IT}`;
}

/**
 * A held reward's words (#5421 review round 1, L4): its cause, if any, and
 * that it waits with its key while the other rewards can be given, because
 * the server switched paying later off or this page cannot tell (round 2,
 * L1). Pay now instead, once it can send it, is the way forward.
 */
function heldWords(
  row: RewardListRow,
  payNow: string | null,
  because: HeldBecause,
): string {
  const { answer } = row;
  const cause =
    answer?.outcome === "not_given" ? NOT_GIVEN_CAUSE[answer.code] : null;
  if (!row.sent) {
    const notSent = HELD_NOT_SENT[because];
    return cause === null ? notSent : `${cause} ${notSent}`;
  }
  const may =
    cause === null
      ? NO_ANSWER_YET
      : `${cause} An earlier send had no clear answer, so it may have been given.`;
  return `${may} ${payNow ?? HELD_SENT[because]}`;
}

/**
 * A card's answer, from the server's proven answer for that row only. With
 * the browser's clock, or the server's refusal of its paid time as past
 * (`serverPast`, #5532), a later reward Pay now instead can send says so;
 * unless `schedule` is "on", a later reward Give holds back says why
 * (`isRewardListRowHeld`).
 */
export function rowOutcomeWords(
  row: RewardListRow,
  nowMs?: number,
  schedule: ScheduleSwitch = "on",
  serverPast = false,
): string | null {
  const { answer } = row;
  const payNow = payNowWay(row, nowMs, serverPast);
  if (schedule !== "on" && isRewardListRowHeld(row, true)) {
    return heldWords(row, payNow, schedule);
  }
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
      ? `Already scheduled by an earlier send, for ${when}. Not scheduled again. ${SCHEDULED_GUARD}`
      : `Scheduled for ${when}. It goes into the member's wallet then. ${SCHEDULED_GUARD}`;
  }
  if (isRewardListRowKeptEarlier(row)) return KEPT_EARLIER;
  const words = NOT_GIVEN_WORDS[answer.code];
  if (payNow !== null) return `${words} ${payNow}`;
  // A first send not given kept nothing under its key. A retry may have
  // paid by its earlier send, so it is never given by hand (round 2, M1).
  if (!row.sent) return words;
  return answer.code === "failed"
    ? `${words} ${CHECK_IT}`
    : `${words}${EARLIER_SEND}`;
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
 * Kept earlier, in done (#5421 review round 1, L5): held by an earlier send
 * and not paid now, it may still be waiting to pay, so the words say where
 * Given rewards shows it and not to give it again by hand.
 */
function keptEarlierWords(count: number): string {
  return count === 1
    ? `1 reward was kept earlier by an earlier send and not paid now. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`
    : `${count} rewards were kept earlier by earlier sends and not paid now. They may still be scheduled, waiting to pay: look for them in Given rewards under More filters, with Status set to All statuses. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.`;
}

/**
 * Done, from the proven answers (`Rewards.dc.html:1691-1702`): a reward this
 * send paid now or scheduled is given; one the server replayed is said to be
 * given or scheduled earlier, never again; one kept earlier (#5421) is said
 * to be held by an earlier send, not paid now, after "Logged as given",
 * which names only the rewards given or scheduled. A reward scheduled now or
 * by an earlier send may still wait to pay, or may since have paid or
 * stopped, so the words say where Given rewards shows its state now, and the
 * guard (#5532 round 2; round 3, N1).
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
  if (parts.length > 0) parts.push(`Logged as given by ${adminName || "you"}.`);
  if (freshLater.length + replayedLater.length > 0) {
    parts.push(SCHEDULED_GUARD_EACH);
  }
  const keptEarlier = rows.filter(isRewardListRowKeptEarlier).length;
  if (keptEarlier > 0) parts.push(keptEarlierWords(keptEarlier));
  return parts.join(" ");
}

/**
 * After an answer where some rewards are not done: given now, scheduled and
 * kept earlier are counted apart (the 2b-1 review, INFO-2); a count of none
 * is left out. A reward never sent is not sent yet, not one with no clear
 * answer (#5421 review round 1, L1), and one Give holds back while
 * `schedule` is not "on" is counted as held back (L4), in words that say
 * whether the server switched paying later off (round 2, L1). A reward not
 * given this time that an earlier send may have given is counted on its
 * own, and while any reward may still pay, the words end with where Given
 * rewards shows it and not to give it again by hand (#5532, the #5515
 * review, round 3, L1). While a reward kept earlier is in the list, they
 * also end with where Given rewards shows it, and the guard (#5532 round 2,
 * M1), and so they do while a reward is scheduled (#5532 round 2, AC1).
 */
export function listSummaryWords(
  rows: readonly RewardListRow[],
  schedule: ScheduleSwitch = "on",
): string {
  const held = (row: RewardListRow) =>
    isRewardListRowHeld(row, schedule !== "on");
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
          !isRewardListRowKeptEarlier(row) &&
          !isRewardListRowUnresolved(row) &&
          !held(row),
      ),
      "not given",
    ],
    [
      count(
        (row) =>
          row.answer?.outcome === "not_given" &&
          isRewardListRowUnresolved(row) &&
          !held(row),
      ),
      "not given this time but maybe given by an earlier send",
    ],
    [
      count((row) => row.sent && row.answer === null && !held(row)),
      "with no clear answer yet",
    ],
    [
      count((row) => !row.sent && row.answer === null && !held(row)),
      "not sent yet",
    ],
    [count(held), schedule === "on" ? "" : HELD_COUNT[schedule]],
  ];
  const counted = parts
    .filter(([total]) => total > 0)
    .map(([total, words]) => `${total} ${words}`);
  const endings = [
    rows.some(isRewardListRowUnresolved) ? SUMMARY_MAY_STILL_PAY : "",
    rows.some(isRewardListRowKeptEarlier) ? SUMMARY_KEPT_EARLIER : "",
    rows.some((row) => row.answer?.outcome === "scheduled")
      ? SCHEDULED_GUARD_EACH
      : "",
  ].filter((words) => words !== "");
  return [
    `${counted.join(", ")}. Each reward's answer is on its card below.`,
    ...endings,
  ].join(" ");
}

/** "a", "a and b", "a, b and c". */
function namesText(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One reward a refused send carried, or one Pay now instead can send. */
export type ListRefusalRow = Readonly<{ id: string; name: string }>;

/** What the page knows of a refused list (#5421 review round 1, L2). */
export type ListRefusal = Readonly<{
  /** The refusal's status and code (`rewardListRefusalOf`). */
  status: number | null;
  code: string | null;
  /** Each reward the send carried, in order: the server's "Row N" is the Nth. */
  sent: readonly ListRefusalRow[];
  /** Each saved reward Pay now instead can send at the press. */
  stuck: readonly ListRefusalRow[];
  /** Whether any reward left in the list can be removed. */
  removable: boolean;
  /**
   * #5532: each reward an earlier send may have given
   * (`isRewardListRowUnresolved`): this press gave nothing, yet its key can
   * still pay it, so the words say not to give it again by hand.
   */
  unsure: readonly ListRefusalRow[];
}>;

const NO_REFUSAL: ListRefusal = {
  status: null,
  code: null,
  sent: [],
  stuck: [],
  removable: true,
  unsure: [],
};

/**
 * "Row 2: " or "Rows 1, 3 and 4: ", as `adminV2RewardRowsMessage` writes it:
 * the numbers count only the rows sent, so they can point at the wrong card.
 */
const ROW_PREFIX = /^Rows? (\d+(?:, \d+)*(?: and \d+)?): /;
/** The server's problem for a row whose paid time passed. */
const PAST_TIME = "pay_at must be now or later. ";
/** Refusals that would refuse Pay now instead too: the same route and guards. */
const PAY_NOW_REFUSED_TOO: readonly number[] = [401, 403, 404, 409, 429];
const FIX_OR_REMOVE =
  "Fix the cause or remove rewards, then give the list again.";
const FIX_ONLY = "Fix the cause, then give the list again.";
const SCHEDULE_OFF_WAY =
  "While paying later is off, a reward that pays later is held back in the list with its key, and the other rewards can still be given: give the list again.";

/**
 * Each stuck reward's way forward: Pay now instead, and what Given rewards
 * shows for it, ending with the guard (#5421 review round 2, M1).
 */
function stuckWords(stuck: readonly ListRefusalRow[]): string {
  const names = namesText(stuck.map((row) => row.name));
  return stuck.length === 1
    ? `The paid time for ${names} has passed: press Pay now instead on its card. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`
    : `The paid times for ${names} have passed: press Pay now instead on each card. To see whether an earlier send gave one, ${FIND_IT}. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.`;
}

/**
 * #5532 (the #5515 review, round 3, L1): a refused Give gave nothing, but a
 * reward an earlier send may have given can still be paid by its key, so the
 * server's "Nothing was given" is said to be about this press alone, with
 * where Given rewards shows it and the guard.
 */
function unsureWords(unsure: readonly ListRefusalRow[]): string {
  const names = namesText(unsure.map((row) => row.name));
  return unsure.length === 1
    ? `This press gave nothing, but the reward for ${names} may have been given by an earlier send that had no clear answer. To see whether it was given, ${FIND_IT}. ${MAY_STILL_PAY}`
    : `This press gave nothing, but the rewards for ${names} may have been given by earlier sends that had no clear answer. To see whether one was given, ${FIND_IT}. ${MAY_STILL_PAY_EACH}`;
}

/** The words, then those for each reward an earlier send may have given. */
function withUnsure(text: string, unsure: readonly ListRefusalRow[]): string {
  return unsure.length === 0 ? text : `${text} ${unsureWords(unsure)}`;
}

/**
 * A refusal of the whole list: the server's words, with each "Row N" it
 * names as the member, and that every key stays (#5421 review round 1, L2).
 * A row's past paid time, when each row named is one Pay now instead can
 * send, points at Pay now instead alone (the 2b-1 review, LOW-3). Any other
 * refusal keeps its way forward ("or remove rewards" only while one can be)
 * and names the rewards Pay now instead can send, unless the refusal would
 * stop Pay now instead too. The server's "Nothing was given" is about this
 * press alone: while the list keeps a reward an earlier send may have given,
 * the words end with where Given rewards shows it and not to give it again
 * by hand (#5532, the #5515 review, round 3, L1).
 */
export function listRefusedWords(
  words: string,
  refusal: ListRefusal = NO_REFUSAL,
): string {
  const prefix = ROW_PREFIX.exec(words);
  const named = (prefix?.[1].split(/, | and /) ?? []).map(
    (number): ListRefusalRow | undefined => refusal.sent[Number(number) - 1],
  );
  const rows = named.every((row): row is ListRefusalRow => row !== undefined)
    ? named
    : [];
  const rest = prefix ? words.slice(prefix[0].length) : words;
  const past = rows.length > 0 && rest.startsWith(PAST_TIME);
  const stuckIds = new Set(refusal.stuck.map((row) => row.id));
  // A reward the stuck words name already has its own guard (#5532).
  const unstuck = refusal.unsure.filter((row) => !stuckIds.has(row.id));
  if (past && rows.every((row) => stuckIds.has(row.id))) {
    return withUnsure(
      `${rest.slice(PAST_TIME.length)} Every reward keeps its key. ${stuckWords(refusal.stuck)}`,
      unstuck,
    );
  }
  const names = namesText(rows.map((row) => row.name));
  let text = words;
  if (past) {
    text =
      rows.length === 1
        ? `${rest.slice(PAST_TIME.length)} The paid time for ${names} has passed.`
        : `${rest.slice(PAST_TIME.length)} The paid times for ${names} have passed.`;
  } else if (rows.length > 0) {
    text = `${names}: ${rest}`;
  }
  const way =
    refusal.code === "REWARD_SCHEDULE_DISABLED"
      ? SCHEDULE_OFF_WAY
      : refusal.removable
        ? FIX_OR_REMOVE
        : FIX_ONLY;
  const payNowRefused =
    refusal.code === "REWARD_BATCH_DISABLED" ||
    (refusal.status !== null && PAY_NOW_REFUSED_TOO.includes(refusal.status));
  const payNow =
    refusal.stuck.length > 0 && !payNowRefused
      ? ` ${stuckWords(refusal.stuck)}`
      : "";
  return withUnsure(
    `${text} Every reward keeps its key. ${way}${payNow}`,
    payNow === "" ? refusal.unsure : unstuck,
  );
}

/**
 * Clear list kept each reward that may have been given by an earlier send
 * and cleared the rest (#5421 review round 1, L4).
 */
export function listClearedWords(kept: number): string {
  return kept === 1
    ? `The other rewards were cleared. 1 reward that may have been given by an earlier send stays in the list with its key. ${CHECK_IT}`
    : `The other rewards were cleared. ${kept} rewards that may have been given by an earlier send stay in the list with their keys. ${CHECK_EACH}`;
}

/** No answer, or one that did not prove every reward. */
export function listUnsureWords(words: string): string {
  return `${words} Some rewards may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. ${CHECK_EACH}`;
}

/**
 * Pay now instead refused before any write (#5421): nothing changed. This
 * press paid nothing, but an earlier send of the key may have, and a key
 * that holds nothing still pays once sent (#5421 review round 2, M1).
 */
export function payNowRefusedWords(words: string): string {
  return `${words} This press paid nothing, and the reward keeps its key. Press Pay now instead again once the cause is fixed. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
}

/** Pay now instead with no answer, or one that did not prove it (#5421). */
export function payNowUnsureWords(words: string): string {
  return `${words} It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`;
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
