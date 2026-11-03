/**
 * Page 4's list give (#4373 slice 2a, `POST /admin/rewards/give`, #3504 S1):
 * which give the page draws, the checks before Review, and the words for a
 * list and its rows. Every reward in a 2a list pays now: no `pay_at` is sent
 * until slice 2b draws the paid date and time.
 */
import {
  ADMIN_V2_REWARD_LIST_MAX_ROWS,
  ADMIN_V2_REWARD_REASON_MAX_LENGTH,
  adminV2RewardAmountMinor,
  adminV2RewardMinorText,
} from "@gogocash/contracts";
import type { AdminV2RewardNotGivenCode } from "@gogocash/contracts";

import {
  isRewardListRowDone,
  type RewardListIntent,
  type RewardListRow,
} from "@/lib/rewardListCommand";
import type { AdminFeatureKey, AdminFeatureStatus } from "@/types/adminModules";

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

export const LIST_REASON_MAX = ADMIN_V2_REWARD_REASON_MAX_LENGTH;
export const LIST_FULL = `A list holds at most ${ADMIN_V2_REWARD_LIST_MAX_ROWS} rewards. Give this list first.`;
export const LIST_OFF_WORDS =
  "Giving a list of rewards is switched off on the server. Give or clear the saved list below.";
export const LIST_PENDING =
  "Rewards in this list were sent from this browser with no clear answer, so they may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. Another list waits until each has an answer.";
export const SINGLE_FIRST =
  "A reward sent from this browser has no clear answer yet. Retry it below. The list of several rewards opens here once it has an answer and this page is opened again.";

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
  " An earlier send had no clear answer, so check Given rewards before giving it again.";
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

/**
 * Which give the page draws: a list this browser kept, always; a single
 * reward still waiting for an answer, next (slice 1's give shows it); else
 * the list while the server reports it on, and today's single give otherwise.
 */
export function giveMode(input: {
  ready: boolean;
  listSwitch: ListSwitch;
  singlePending: boolean;
  listSaved: boolean;
}): "loading" | "list" | "single" {
  if (!input.ready) return "loading";
  if (input.listSaved) return "list";
  if (input.singlePending) return "single";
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

/** The tick (`Rewards.dc.html:1677-1678`), for rewards that pay now. */
export function listTickText(count: number): string {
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
    return answer.replayed
      ? "Already kept by an earlier send. Not kept again."
      : "Kept to pay later.";
  }
  const words = NOT_GIVEN_WORDS[answer.code];
  return row.sent && answer.code !== "failed"
    ? `${words}${EARLIER_SEND}`
    : words;
}

/**
 * Done, from the proven answers (`Rewards.dc.html:1697-1702`): a reward the
 * server replayed is said to be given earlier, never given now.
 */
export function listDoneWords(
  rows: readonly RewardListRow[],
  adminName: string,
): string {
  const fresh = rows.filter(
    (row) => row.answer?.outcome === "paid" && !row.answer.replayed,
  );
  const replayed = rows.filter(
    (row) => row.answer?.outcome === "paid" && row.answer.replayed,
  );
  const parts: string[] = [];
  if (fresh.length > 0) {
    const where =
      fresh.length === 1
        ? "is in the member's wallet now."
        : "are in the members' wallets now.";
    const money = totals(fresh.map((row) => row.intent)).join(" and ");
    parts.push(`Given. ${rewardsWord(fresh.length)} (${money}) ${where}`);
  }
  if (replayed.length > 0) {
    const were =
      replayed.length === 1
        ? "1 reward was"
        : `${replayed.length} rewards were`;
    parts.push(`${were} already given by an earlier send and not paid again.`);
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
