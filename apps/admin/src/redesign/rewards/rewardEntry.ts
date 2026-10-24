import { isValidRewardMemberId } from "@/lib/rewardGrantCommand";
import type { RewardGrantPayload } from "@/lib/rewardGrantCommand";

/**
 * What Create Reward already sends (`POST /withdraw/create-conversion-reward`).
 * Prize / giveaway / compensation, a reference, a reason and a paid date are
 * not fields on that route (#3483, #3504).
 */
export type RewardEntryInput = {
  rewardName: string;
  amount: string;
  currency: string;
  memberId: string;
};

export type RewardEntryProblems = {
  name?: string;
  amount?: string;
  member?: string;
  currency?: string;
};

export const REWARD_CURRENCIES = ["THB", "USD"] as const;

/**
 * `RequestCreateConversionReward` `@Max(MAX_ADMIN_MONEY_AMOUNT)` in
 * apps/api/src/common/admin-money-amount.ts. Kept here so a typed amount the
 * route will refuse never leaves the form.
 */
export const MAX_REWARD_AMOUNT = 100_000_000;

/** The approved board's amount rule. Two places is inside the route's six. */
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const HEX_PREFIX = /^[a-f0-9]*$/i;

export const REWARD_CHECK_TEXT =
  "I checked this member, the reward name and the amount. It creates an approved conversion now, and this can't be undone here.";

export type MemberIdHint = {
  state: "default" | "invalid";
  help: string;
  helpTone: "muted" | "faint";
};

/** While the ID is being typed. A full 24-character ID is not "found": nothing looks the member up. */
export function memberIdHint(raw: string): MemberIdHint {
  const value = raw.trim();
  if (!value) {
    return {
      state: "default",
      help: "24 characters. The member is checked when you give the reward.",
      helpTone: "muted",
    };
  }
  if (!HEX_PREFIX.test(value)) {
    return {
      state: "invalid",
      help: "Use the 24-character member ID, with no email or phone.",
      helpTone: "muted",
    };
  }
  if (value.length < 24) {
    return {
      state: "default",
      help: `${value.length} of 24 characters`,
      helpTone: "faint",
    };
  }
  if (value.length > 24 || !isValidRewardMemberId(value)) {
    return {
      state: "invalid",
      help: "Enter a valid 24-character member ID.",
      helpTone: "muted",
    };
  }
  return {
    state: "default",
    help: "24 characters. The member is checked when you give the reward.",
    helpTone: "muted",
  };
}

export function rewardEntryProblems(
  input: RewardEntryInput,
): RewardEntryProblems | null {
  const problems: RewardEntryProblems = {};
  if (!input.rewardName.trim()) {
    problems.name = "Enter a reward name.";
  }

  const amount = input.amount.trim();
  if (!AMOUNT.test(amount) || Number(amount) <= 0) {
    problems.amount = "A number above 0, up to 2 decimals, no commas.";
  } else if (Number(amount) > MAX_REWARD_AMOUNT) {
    problems.amount = "At most 100,000,000.";
  }

  const currency = input.currency.trim().toUpperCase();
  if (!REWARD_CURRENCIES.some((code) => code === currency)) {
    problems.currency = "THB or USD.";
  }

  if (!isValidRewardMemberId(input.memberId)) {
    const hint = memberIdHint(input.memberId);
    problems.member =
      hint.state === "invalid"
        ? hint.help
        : "Enter a valid 24-character member ID.";
  }

  return Object.keys(problems).length > 0 ? problems : null;
}

/** The body `createConversionReward` already accepts, or null when the entry is not ready. */
export function normalizedRewardEntry(
  input: RewardEntryInput,
): RewardGrantPayload | null {
  if (rewardEntryProblems(input)) return null;
  const currency = input.currency.trim().toUpperCase();
  if (currency !== "THB" && currency !== "USD") return null;
  return {
    reward_type: input.rewardName.trim(),
    reward_amount: Number(input.amount.trim()),
    reward_currency: currency,
    user: input.memberId.trim().toLowerCase(),
  };
}
