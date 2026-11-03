/**
 * Page 4, Rewards and compensation (#4373 slice 1): the page's pure rules.
 * Give is today's single route, `POST /withdraw/create-conversion-reward`
 * (superadmin with money approval, head office only, `Idempotency-Key` and
 * `X-Expected-Admin-Id`). The list of several rewards and the paid date and
 * time wait on #3504 S1 and S2 and are drawn greyed. No BE-12 route is
 * called; only its shared constants and money helpers are used.
 */
import {
  ADMIN_V2_REWARD_CAP_MINOR,
  ADMIN_V2_REWARD_CAP_TEXT,
  ADMIN_V2_REWARD_COMPENSATION_MESSAGE,
  ADMIN_V2_REWARD_REFERENCE_MAX_LENGTH,
  adminV2RewardAmountMinor,
  adminV2RewardMinorText,
  bangkokDayKey,
  cutMoneyToMinor,
} from "@gogocash/contracts";
import type {
  AdminV2MemberLookupHit,
  AdminV2RewardsSummary,
  AdminV2RewardsSummaryItem,
} from "@gogocash/contracts";

import type {
  RewardHistoryKind,
  RewardHistoryRow,
} from "@/lib/api/adminModulesApi";
import { isDefiniteRewardGrantRefusal } from "@/lib/rewardGrantCommand";
import type { RewardGrantPayload } from "@/lib/rewardGrantCommand";

import { formatDateTimeLine } from "../format";
import type {
  ChartColor,
  SummaryTotal,
  SummaryType,
} from "../ui/SummaryFrames";

export const REWARD_CURRENCIES = ["THB", "USD"] as const;
export type RewardCurrency = (typeof REWARD_CURRENCIES)[number];
export type RewardKindChoice = "" | RewardHistoryKind;

export const REWARD_KIND_OPTIONS: readonly {
  value: RewardKindChoice;
  label: string;
}[] = [
  { value: "", label: "Choose a type" },
  { value: "giveaway", label: "Giveaway" },
  { value: "prize", label: "Prize" },
  { value: "compensation", label: "Compensation" },
];

/** The board's line under "Member and reward" (`Rewards.dc.html:1596`). */
export const TYPE_HINT =
  "Giveaway: campaigns and live events. Prize: quest ranks and contests. Compensation: making up for a problem we caused.";

/** The board's rule (`Rewards.dc.html:1595`), for a reward that pays now. */
export const GIVE_RULES =
  "A reward goes into the member's wallet now and can then be withdrawn. It can't be undone here. Missing orders are not paid here: claim them with the partner on Missing conversions.";

/** For everyone the route refuses: why there is no Give here. */
export const NO_GIVE_WORDS =
  "Giving a reward needs a head-office Super Admin or the Accountant.";

/**
 * #3114 and #4179: this route refuses a new compensation in both server
 * states, so Review stays off for it and the rule shows first. The first
 * two sentences are the route's own words (`withdraw.service.ts`).
 */
export const COMPENSATION_RULE = `${ADMIN_V2_REWARD_COMPENSATION_MESSAGE} A compensation with no order comes here once the server allows it.`;

export const AMOUNT_RULE = "A number above 0, up to 2 decimals, no commas.";

/**
 * The route names the reward by its reason (`reward_type`, at most 200
 * characters, `withdraw.service.ts` normalizeRewardCommand), so the reason
 * stays within 200 although the reward record keeps 500.
 */
export const REASON_MAX = 200;
export const REFERENCE_MAX = ADMIN_V2_REWARD_REFERENCE_MAX_LENGTH;

const MEMBER_ID_ONLY =
  "Rewards go by member ID. Paste the 24-character member ID from their profile.";
const UNSURE =
  "It may have been given. Tick the box and press Give 1 reward again: the same request is replayed and never pays twice.";

/**
 * Who may give: the route's `@Roles('superadmin')` with `@MoneyApproval()`
 * admits a Super Admin and the built-in Accountant, and `assertMintingIsHq`
 * refuses anyone outside head office ("Minting stays HQ-only."). The same
 * rule as Pay into wallet on Quest winners (`canPayQuestPrize`).
 */
export function mayGiveReward(
  role: string | null | undefined,
  apiRole: string | null | undefined,
  isHq: boolean,
): boolean {
  const approver =
    role === "super_admin" ||
    role === "accountant" ||
    apiRole === "superadmin" ||
    apiRole === "accountant";
  return isHq && approver;
}

/**
 * The amount's problem, or null. Read from the text into whole minor units
 * (integers only) and checked against decision A's cap before review. The
 * server keeps the last word: #3504 S0 refuses the same cap with 400
 * REWARD_OVER_CAP, shown in its own words.
 */
export function amountProblem(
  text: string,
  currency: RewardCurrency,
): string | null {
  const minor = adminV2RewardAmountMinor(text.trim());
  if (minor === null) return AMOUNT_RULE;
  if (minor > ADMIN_V2_REWARD_CAP_MINOR[currency]) {
    return `A reward can be at most ${ADMIN_V2_REWARD_CAP_TEXT[currency]} ${currency}.`;
  }
  return null;
}

/** A lookup answer and the box text it answered, in lower case. */
export type MemberCheck = { text: string; member: AdminV2MemberLookupHit };

/**
 * The member Review may act on: found by its member ID, for exactly the
 * text now in the box, with a wallet that is not frozen. Anything else is
 * null, so Review stays off.
 */
export function readyMember(
  check: MemberCheck | null,
  text: string,
): AdminV2MemberLookupHit | null {
  const typed = text.trim().toLowerCase();
  if (!check || check.text !== typed) return null;
  const { member } = check;
  if (member.matchedBy !== "user_id") return null;
  if (member.userId.toLowerCase() !== typed) return null;
  if (member.walletFrozen) return null;
  return member;
}

/** A member found by email or phone: rewards go by member ID only. */
export function memberIdNote(
  check: MemberCheck | null,
  text: string,
): string | null {
  if (!check || check.text !== text.trim().toLowerCase()) return null;
  return check.member.matchedBy === "user_id" ? null : MEMBER_ID_ONLY;
}

type RewardDraft = {
  kind: RewardKindChoice;
  reference: string;
  currency: RewardCurrency;
  amount: string;
  reason: string;
};

/** Why Review stays off for the settings, or null when they can be reviewed. */
export function draftProblem(draft: RewardDraft): string | null {
  if (draft.kind === "") return "Choose a type.";
  if (draft.kind === "compensation") return COMPENSATION_RULE;
  const amount = amountProblem(draft.amount, draft.currency);
  if (amount !== null) return amount;
  const reason = draft.reason.trim();
  if (reason === "") return "Enter a reason.";
  if (reason.length > REASON_MAX) {
    return `A reason is at most ${REASON_MAX} characters.`;
  }
  if (draft.reference.trim().length > REFERENCE_MAX) {
    return `A reference is at most ${REFERENCE_MAX} characters.`;
  }
  return null;
}

/** What Review pinned. Give sends exactly this, never the live form. */
export type RewardReview = {
  id: number;
  memberId: string;
  memberName: string | null;
  kind: "giveaway" | "prize";
  reference: string;
  currency: RewardCurrency;
  amount: string;
  reason: string;
};

/**
 * The body of `POST /withdraw/create-conversion-reward`, as the classic
 * Create Reward form builds it: the reason names the reward
 * (`reward_type`), and type, reason and reference ride along for the reward
 * record (#3483). The amount stays text until here: the route reads a
 * number, and a text with at most 2 decimals becomes the number that prints
 * back as the same text.
 */
export function rewardPayload(review: RewardReview): RewardGrantPayload {
  return {
    reward_type: review.reason,
    reward_amount: Number(review.amount),
    reward_currency: review.currency,
    user: review.memberId,
    reward_kind: review.kind,
    reason: review.reason,
    ...(review.reference ? { reference: review.reference } : {}),
  };
}

const KIND_WORD: Record<RewardReview["kind"], string> = {
  giveaway: "Giveaway",
  prize: "Prize",
};

/** The card's Payout line: "Giveaway · Campaign LINE-1014". */
export function payoutLine(review: RewardReview): string {
  const kind = KIND_WORD[review.kind];
  return review.reference ? `${kind} · ${review.reference}` : kind;
}

/**
 * Statuses a retry keeps its key on: they can answer before the route reads
 * the key (sign-in, the role and money-approval guards, the actor check,
 * head office), so they say nothing about the send that went first.
 */
const RETRY_KEEPS: readonly number[] = [401, 404, 409];

/**
 * Whether a refused send releases its key (#4373 fix round, built on the
 * classic Create Reward rule, `isDefiniteRewardGrantRefusal`):
 * - a first send, whose key this press staged, follows the classic rule,
 *   plus 409 MEMBER_ACCOUNT_MERGED: the reward record path refuses a merge
 *   before it reads the key, so a key never sent before cannot have paid;
 * - a retry of a key already sent keeps it on 401, a 403 without a code,
 *   404 and every 409. A 400 or a 422 refuses the same body the first send
 *   carried, and a coded 403 (a frozen wallet, a closed account) comes after
 *   the route read the key, so those release it.
 */
export function rewardKeyReleased(error: unknown, retry: boolean): boolean {
  const failure = (error && typeof error === "object" ? error : {}) as {
    status?: unknown;
    code?: unknown;
  };
  if (!retry) {
    return (
      isDefiniteRewardGrantRefusal(error) ||
      (failure.status === 409 && failure.code === "MEMBER_ACCOUNT_MERGED")
    );
  }
  if (!isDefiniteRewardGrantRefusal(error)) return false;
  if (RETRY_KEEPS.includes(Number(failure.status))) return false;
  return !(failure.status === 403 && typeof failure.code !== "string");
}

/** A reward this browser sent with no proven answer, read from its stored intent. */
export type PendingReward = {
  memberId: string;
  amount: string;
  currency: string;
  kind: RewardHistoryKind | null;
  reference: string;
  reason: string;
  /** Set only when this page can send the very same intent again (same key). */
  review: Omit<RewardReview, "id"> | null;
};

/**
 * A pending command's stored intent (`rewardGrantCommand.ts`, versions 2
 * and 3), or null when it cannot be read. Only the member ID is kept, never
 * a name, an email or a phone. `review` rebuilds exactly that intent, so
 * Retry that exact reward reuses the stored key.
 */
export function pendingRewardOf(intent: string): PendingReward | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(intent);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  const user = value.user;
  const rewardType = value.reward_type;
  const rewardAmount = value.reward_amount;
  const currency = value.reward_currency;
  const rawKind = value.reward_kind;
  const rawReason = value.reason;
  const rawReference = value.reference;
  if (
    typeof user !== "string" ||
    typeof rewardType !== "string" ||
    typeof rewardAmount !== "number" ||
    !Number.isFinite(rewardAmount) ||
    typeof currency !== "string"
  ) {
    return null;
  }
  const kind: RewardHistoryKind | null =
    rawKind === "giveaway" || rawKind === "prize" || rawKind === "compensation"
      ? rawKind
      : null;
  const amount = String(rewardAmount);
  const reason = typeof rawReason === "string" ? rawReason : rewardType;
  const reference = typeof rawReference === "string" ? rawReference : "";
  const review: PendingReward["review"] =
    (kind === "giveaway" || kind === "prize") &&
    reason === rewardType &&
    (currency === "THB" || currency === "USD") &&
    adminV2RewardAmountMinor(amount) !== null
      ? {
          memberId: user,
          memberName: null,
          kind,
          reference,
          currency,
          amount,
          reason,
        }
      : null;
  return { memberId: user, amount, currency, kind, reference, reason, review };
}

const PENDING_KIND_WORD: Record<RewardHistoryKind, string> = {
  giveaway: "Giveaway",
  prize: "Prize",
  compensation: "Compensation",
};

/** A pending reward's Payout line, "Giveaway · Campaign LINE-1014", or "No type". */
export function pendingPayoutLine(pending: PendingReward): string {
  const kind = pending.kind ? PENDING_KIND_WORD[pending.kind] : "No type";
  return pending.reference ? `${kind} · ${pending.reference}` : kind;
}

/** A read the server refused: its words, never "Could not load" with Try again. */
export function isRefusal(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 403;
}

/** No answer, or one that did not prove the reward: never "nothing was given". */
export function unsureWords(words: string): string {
  return `${words} ${UNSURE}`;
}

/**
 * The newest earlier reward whose whole reference equals the typed one,
 * case and outer spaces ignored, or null.
 */
export function earlierSameReference(
  rows: readonly RewardHistoryRow[],
  reference: string,
): RewardHistoryRow | null {
  const wanted = reference.trim().toLowerCase();
  if (!wanted) return null;
  return (
    rows.find((row) => (row.reference ?? "").trim().toLowerCase() === wanted) ??
    null
  );
}

/** The board's warning (`Rewards.dc.html:1610-1613`); it never blocks Review. */
export function duplicateWords(
  row: RewardHistoryRow,
  reference: string,
  who: string,
): string {
  const when = row.given_at
    ? formatDateTimeLine(row.given_at)
    : "an earlier date";
  return `${who} already got ${reference.trim()} on ${when}. Check before giving it again.`;
}

/** A stored amount in major units as "1,290.00 THB": cut, never rounded. */
export function moneyText(amount: number, currency: string): string {
  const minor = cutMoneyToMinor(amount);
  const digits =
    minor < 0
      ? `-${adminV2RewardMinorText(-minor)}`
      : adminV2RewardMinorText(minor);
  return `${digits} ${currency}`;
}

/** A typed amount the form checked, as "30.00 THB", from its digits. */
export function typedMoneyText(amount: string, currency: string): string {
  const minor = adminV2RewardAmountMinor(amount.trim()) ?? 0;
  return `${adminV2RewardMinorText(minor)} ${currency}`;
}

/** The outcome, from the server's answer only. */
export function doneWords(
  review: RewardReview,
  adminName: string,
  newlyConfirmed: boolean,
  keptAsRecord: boolean,
): string {
  if (!newlyConfirmed) {
    return "This exact reward is already confirmed. It was not sent again.";
  }
  const kept = keptAsRecord
    ? ""
    : " The server kept it as a conversion named by the reason, without its type or reference.";
  return `Given. 1 reward (${typedMoneyText(review.amount, review.currency)}) is in the member's wallet now. Logged as given by ${adminName || "you"}.${kept}`;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const TYPE_FRAMES: readonly {
  key: RewardHistoryKind;
  label: string;
  color: ChartColor;
}[] = [
  { key: "prize", label: "Prizes", color: "gold" },
  { key: "giveaway", label: "Giveaways", color: "green" },
  { key: "compensation", label: "Compensation", color: "violet" },
];

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

/** A share of a whole, both whole minor units, as "89%": half up, integers only. */
function share(part: number, whole: number): string {
  if (whole <= 0) return "0%";
  return `${Math.trunc((part * 200 + whole) / (whole * 2))}%`;
}

function periodFrame(
  item: AdminV2RewardsSummaryItem,
  period: "month" | "year",
  label: string,
): SummaryTotal {
  const whole = cutMoneyToMinor(
    item.totals[`given_this_${period}` as const].amount,
  );
  const parts = TYPE_FRAMES.map((type) => ({
    label: type.label,
    color: type.color,
    minor: cutMoneyToMinor(
      item.totals[`${type.key}_this_${period}` as const].amount,
    ),
  }));
  const untyped = cutMoneyToMinor(
    item.totals[`untyped_this_${period}` as const].amount,
  );
  const shares = parts.map(
    (part) => `${part.label} ${share(part.minor, whole)}`,
  );
  if (untyped > 0) shares.push(`No type ${share(untyped, whole)}`);
  const grey: ChartColor = "grey";
  return {
    label,
    value: adminV2RewardMinorText(whole),
    unit: "THB",
    sub: `${plural(item.counts[`given_this_${period}` as const], "reward")} · ${plural(item.counts[`members_this_${period}` as const], "member")}`,
    barLabel: shares.join(", "),
    segments: [
      ...parts.map((part) => ({ value: part.minor, color: part.color })),
      ...(untyped > 0 ? [{ value: untyped, color: grey }] : []),
    ],
  };
}

type RewardFrames = {
  totals: SummaryTotal[];
  types: SummaryType[];
  others: string[];
};

/**
 * The frames above Given rewards, from `GET /admin/rewards/summary`
 * (#4177): this Bangkok month and year in THB, the type frames for this
 * month, and one line per other currency given this year. Every amount is
 * the server's cut total in whole minor units; nothing is added here.
 */
export function rewardFrames(summary: AdminV2RewardsSummary): RewardFrames {
  const day = bangkokDayKey(Date.parse(summary.asOf));
  const [year, month] = day ? day.split("-") : ["", ""];
  const monthName = day ? `${MONTHS[Number(month) - 1]} ${year}` : "this month";
  const yearName = day ? year : "this year";
  const others = Object.entries(summary.items)
    .filter(([code, item]) => code !== "THB" && item.counts.given_this_year > 0)
    .map(
      ([code, item]) =>
        `Also given in ${code}: ${moneyText(item.totals.given_this_month.amount, code)} in ${monthName}, ${moneyText(item.totals.given_this_year.amount, code)} in ${yearName}.`,
    );
  const thb = summary.items.THB;
  if (!thb) return { totals: [], types: [], others };
  const monthWhole = cutMoneyToMinor(thb.totals.given_this_month.amount);
  return {
    totals: [
      periodFrame(thb, "month", `Given in ${monthName}`),
      periodFrame(thb, "year", `Given in ${yearName}`),
    ],
    types: TYPE_FRAMES.map((type) => {
      const minor = cutMoneyToMinor(
        thb.totals[`${type.key}_this_month` as const].amount,
      );
      return {
        key: type.key,
        label: type.label,
        color: type.color,
        value: adminV2RewardMinorText(minor),
        unit: "THB",
        sub: `${plural(thb.counts[`${type.key}_this_month` as const], "reward")} this month`,
        pct: share(minor, monthWhole),
        title: `Show only ${type.label.toLowerCase()} in Given rewards`,
        pressedTitle: "Show all types in Given rewards",
      };
    }),
    others,
  };
}
