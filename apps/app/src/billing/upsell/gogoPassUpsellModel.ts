import type { GoGoPassClientPlatform } from "@gogocash/contracts";

import type {
  GoGoPassPeriodType,
  GoGoPassSubscriptionStatusResponse,
} from "@mobile/api/billingTypes";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import {
  resolveMeGoGoPassView,
  type MeGoGoPassQueryState,
} from "@mobile/screens/v2/me/meV2Model";
import type { WithdrawFeePreviewResponse } from "@mobile/withdraw/api";

/*
 * GoGoPass upsell moments (brief section 2, slice B4). Pure and React-free.
 *
 * Two moments, each with a non-member row and a member line:
 * - Withdrawal fee: "With GoGoPass this ฿X fee would be ฿0 (2 a month)" for a
 *   prospect, from THIS withdrawal's fee and the server's waiver cap; for a
 *   member, the server's own `/withdraw/preview-fee` waiver as a line item.
 * - Quest award: "This one would have added +N points" for a prospect, from
 *   THIS task's real award (`active_awarded_points`); for a member, the bonus
 *   the server actually put on the ledger.
 *
 * Product truth: every number is either this transaction's fact or the
 * server's benefit policy (`benefits` on the status). A missing, malformed or
 * inconsistent fact hides the row. Money is integer satang; points are never
 * converted to or added to baht. No price and no trial promise, ever.
 */

export type GoGoPassUpsellSurface = "withdraw_fee" | "quest_award";

/** The server's benefit numbers, normalised. Money in integer satang. */
export type GoGoPassUpsellPolicy = {
  readonly questBoostPercent: number;
  readonly waiverCapSatang: number;
  readonly waiversPerMonth: number;
};

export type GoGoPassUpsellAudience =
  | { readonly kind: "hidden" }
  | { readonly kind: "prospect"; readonly policy: GoGoPassUpsellPolicy }
  | {
      readonly kind: "member";
      readonly periodType: GoGoPassPeriodType | null;
      /** Null when the server's numbers are malformed: member lines lose their counts. */
      readonly policy: GoGoPassUpsellPolicy | null;
    };

/**
 * Every English template the moments render, keyed by use. The catalog keys
 * on the English text itself, so B5 adds TH/VI for exactly these strings.
 */
export const GOGOPASS_UPSELL_COPY = {
  dismiss: "Dismiss GoGoPass suggestion",
  questBonus: "+{points} GoGoPass bonus",
  questProspect:
    "Members get +{percent}% on eligible Quests. This one would have added +{points} points.",
  seeGoGoPass: "See GoGoPass",
  waiver: "GoGoPass waiver",
  waiverCounted: "GoGoPass waiver ({used} of {allowance} this month)",
  waiverTrial: "GoGoPass waiver (free trial)",
  withdrawFree: "With GoGoPass this ฿{fee} fee would be ฿0 ({count} a month)",
  withdrawPartial:
    "With GoGoPass this ฿{fee} fee would be ฿{remaining} (฿{waived} off, {count} a month)",
} as const;

// ── Gates ─────────────────────────────────────────────────────────────────

/**
 * Build-time and runtime-environment gate. Both flags must be on
 * (`EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL` is fail-closed) and GoGoPass is hidden
 * in the LINE MINI App until LINE's payment policy is checked (brief section 4).
 * While this is false nothing mounts, so no status or quote request is made.
 */
export function resolveGoGoPassUpsellBuildGate(input: {
  readonly gogopassEnabled: boolean;
  readonly inLineMiniApp: boolean;
  readonly upsellEnabled: boolean;
}): boolean {
  return input.upsellEnabled && input.gogopassEnabled && !input.inLineMiniApp;
}

/**
 * Runtime gate: the ops hide (`feature.gogopass` in app-chrome) must be
 * explicitly `live`. Anything else, including a missing value, hides.
 */
export function resolveGoGoPassUpsellVisible(input: {
  readonly buildGate: boolean;
  readonly chromeGoGoPass: string | undefined;
}): boolean {
  return input.buildGate && input.chromeGoGoPass === "live";
}

// ── Money and points ──────────────────────────────────────────────────────

/** Boundary conversion of a non-negative baht amount to integer satang. */
export function toGoGoPassSatang(baht: number): number | null {
  if (!Number.isFinite(baht) || baht < 0) return null;
  const satang = Math.round(baht * 100);
  return Number.isSafeInteger(satang) ? satang : null;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function groupThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Integer satang as baht digits for a template that carries its own "฿":
 * whole baht print without decimals ("20"), anything else with two ("20.50").
 * Integer maths only, grouped by hand so every JS engine prints the same.
 */
export function formatSatangAsBaht(satang: number): string {
  if (!isNonNegativeSafeInteger(satang)) return "";
  const baht = Math.floor(satang / 100);
  const rest = satang % 100;
  const whole = groupThousands(baht);
  return rest === 0 ? whole : `${whole}.${String(rest).padStart(2, "0")}`;
}

export function formatGoGoPassUpsellPoints(points: number): string {
  return isNonNegativeSafeInteger(points) ? groupThousands(points) : "";
}

// ── Audience ──────────────────────────────────────────────────────────────

function resolvePolicy(
  benefits: GoGoPassSubscriptionStatusResponse["benefits"],
): GoGoPassUpsellPolicy | null {
  if (!benefits) return null;
  const waiverCapSatang = toGoGoPassSatang(benefits.withdrawFeeWaiverCapThb);
  const { questBoostPercent, withdrawFeeWaiversPerMonth } = benefits;
  if (
    !isPositiveSafeInteger(waiverCapSatang) ||
    !isPositiveSafeInteger(withdrawFeeWaiversPerMonth) ||
    !isNonNegativeSafeInteger(questBoostPercent) ||
    questBoostPercent > 100
  ) {
    return null;
  }
  return { questBoostPercent, waiverCapSatang, waiversPerMonth: withdrawFeeWaiversPerMonth };
}

/**
 * Who the moments speak to, from GET /customer-billing/gogopass.
 * - member: active with benefits live right now (`benefits.active`); a member
 *   on account hold or stale verification sees nothing.
 * - prospect: exactly when the Me card would show its promo or win-back, so
 *   the admission rule has one source (`resolveMeGoGoPassView`): the server
 *   admits a purchase (or only needs terms re-accepted). `not_in_region`,
 *   `sales_closed` and every other block hide the moments.
 */
export function resolveGoGoPassUpsellAudience(input: {
  readonly data: GoGoPassSubscriptionStatusResponse | null;
  readonly now: number;
  readonly platform: GoGoPassClientPlatform | null;
  readonly state: MeGoGoPassQueryState;
  readonly visible: boolean;
}): GoGoPassUpsellAudience {
  if (!input.visible || input.state !== "ready") return { kind: "hidden" };
  const status = input.data;
  if (!status || !status.enabled) return { kind: "hidden" };
  if (status.isActive === true) {
    if (status.benefits?.active !== true) return { kind: "hidden" };
    return {
      kind: "member",
      periodType: status.periodType ?? null,
      policy: resolvePolicy(status.benefits),
    };
  }
  const view = resolveMeGoGoPassView(input);
  if (view.kind !== "promo" && view.kind !== "winback") return { kind: "hidden" };
  const policy = resolvePolicy(status.benefits);
  return policy ? { kind: "prospect", policy } : { kind: "hidden" };
}

// ── Withdrawal fee: prospect row ──────────────────────────────────────────

export type GoGoPassWithdrawUpsell =
  | { readonly kind: "hidden" }
  | {
      readonly kind: "prospect";
      readonly feeSatang: number;
      /** What the fee would be with GoGoPass; 0 when the cap covers it. */
      readonly remainingSatang: number;
      /** min(fee, cap): never more than the member would really have got. */
      readonly waivedSatang: number;
      readonly waiversPerMonth: number;
    };

/**
 * The non-member row for THIS withdrawal: a Thai-baht bank payout with a real
 * fee, no coupon (coupons and GoGoPass never stack) and an admitted prospect.
 */
export function resolveGoGoPassWithdrawUpsell(input: {
  readonly audience: GoGoPassUpsellAudience;
  readonly baseFeeSatang: number | null;
  readonly couponApplied: boolean;
  readonly currency: string;
  readonly method: string;
}): GoGoPassWithdrawUpsell {
  const { audience } = input;
  if (
    audience.kind !== "prospect" ||
    input.couponApplied ||
    input.currency !== "THB" ||
    input.method !== "bank_transfer" ||
    !isPositiveSafeInteger(input.baseFeeSatang)
  ) {
    return { kind: "hidden" };
  }
  const feeSatang = input.baseFeeSatang;
  const waivedSatang = Math.min(feeSatang, audience.policy.waiverCapSatang);
  return {
    kind: "prospect",
    feeSatang,
    remainingSatang: feeSatang - waivedSatang,
    waivedSatang,
    waiversPerMonth: audience.policy.waiversPerMonth,
  };
}

export function goGoPassWithdrawUpsellMessage(
  upsell: Extract<GoGoPassWithdrawUpsell, { kind: "prospect" }>,
): { readonly template: string; readonly values: Readonly<Record<string, string>> } {
  const values = {
    count: String(upsell.waiversPerMonth),
    fee: formatSatangAsBaht(upsell.feeSatang),
  };
  if (upsell.remainingSatang === 0) {
    return { template: GOGOPASS_UPSELL_COPY.withdrawFree, values };
  }
  return {
    template: GOGOPASS_UPSELL_COPY.withdrawPartial,
    values: {
      ...values,
      remaining: formatSatangAsBaht(upsell.remainingSatang),
      waived: formatSatangAsBaht(upsell.waivedSatang),
    },
  };
}

// ── Withdrawal fee: member line item ──────────────────────────────────────

/** A validated `/withdraw/preview-fee` answer that applied a GoGoPass waiver. */
export type GoGoPassWithdrawWaiverQuote = {
  /** The THB amount the quote was computed for; a different amount is stale. */
  readonly amountSatang: number;
  readonly discountSatang: number;
  readonly preview: WithdrawFeePreviewResponse;
  /** Server: waivers still available in this benefit month after this one. */
  readonly remainingAfterClaim: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function satangField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" ? toGoGoPassSatang(value) : null;
}

/**
 * Accept only a self-consistent GoGoPass waiver quote for the amount asked:
 * THB, no coupon, `discount` equal to the waiver's discount,
 * `final_fee = base_fee - discount` and `you_will_receive = amount - final_fee`,
 * all compared in integer satang. Anything else is not shown.
 */
export function parseGoGoPassWithdrawWaiverQuote(
  payload: unknown,
  expected: { readonly amountSatang: number },
): GoGoPassWithdrawWaiverQuote | null {
  if (!isRecord(payload) || !isRecord(payload.gogopass_waiver)) return null;
  if (payload.currency !== "THB" || payload.coupon !== undefined) return null;
  const waiver = payload.gogopass_waiver;
  const baseFee = satangField(payload, "base_fee");
  const discount = satangField(payload, "discount");
  const finalFee = satangField(payload, "final_fee");
  const receive = satangField(payload, "you_will_receive");
  const available = satangField(payload, "available_balance");
  const minWithdraw = satangField(payload, "min_withdraw");
  const remainingCashback = satangField(payload, "remaining_cashback");
  const waiverDiscount = satangField(waiver, "discount");
  if (
    baseFee === null ||
    discount === null ||
    finalFee === null ||
    receive === null ||
    available === null ||
    minWithdraw === null ||
    remainingCashback === null ||
    !isPositiveSafeInteger(waiverDiscount) ||
    !isPositiveSafeInteger(waiver.slot) ||
    !isNonNegativeSafeInteger(waiver.remainingAfterClaim) ||
    !isPositiveSafeInteger(expected.amountSatang)
  ) {
    return null;
  }
  if (
    discount !== waiverDiscount ||
    discount > baseFee ||
    finalFee !== baseFee - discount ||
    receive !== expected.amountSatang - finalFee
  ) {
    return null;
  }
  return {
    amountSatang: expected.amountSatang,
    discountSatang: discount,
    preview: {
      available_balance: available / 100,
      base_fee: baseFee / 100,
      currency: "THB",
      discount: discount / 100,
      final_fee: finalFee / 100,
      min_withdraw: minWithdraw / 100,
      remaining_cashback: remainingCashback / 100,
      you_will_receive: receive / 100,
    },
    remainingAfterClaim: waiver.remainingAfterClaim,
  };
}

export type GoGoPassWithdrawWaiverLine = {
  /** The monthly allowance, when the count adds up; otherwise null. */
  readonly allowance: number | null;
  readonly discountSatang: number;
  readonly trial: boolean;
  /** This waiver's place in the month ("1 of 2"), when the count adds up. */
  readonly used: number | null;
};

/**
 * The member's "GoGoPass waiver −฿X (1 of 2 this month)" line. The count is
 * `allowance - remainingAfterClaim` from the server and is dropped whenever it
 * does not add up. A trial waiver follows the trial policy, so it carries no
 * monthly count.
 */
export function resolveGoGoPassWithdrawWaiverLine(input: {
  readonly audience: GoGoPassUpsellAudience;
  readonly quote: GoGoPassWithdrawWaiverQuote | null;
}): GoGoPassWithdrawWaiverLine | null {
  const { audience, quote } = input;
  if (audience.kind !== "member" || !quote) return null;
  if (audience.periodType === "trial") {
    return { allowance: null, discountSatang: quote.discountSatang, trial: true, used: null };
  }
  const allowance = audience.policy?.waiversPerMonth ?? null;
  const used = allowance === null ? null : allowance - quote.remainingAfterClaim;
  const counted = allowance !== null && used !== null && used >= 1 && used <= allowance;
  return {
    allowance: counted ? allowance : null,
    discountSatang: quote.discountSatang,
    trial: false,
    used: counted ? used : null,
  };
}

export function goGoPassWaiverLabel(line: GoGoPassWithdrawWaiverLine): {
  readonly template: string;
  readonly values: Readonly<Record<string, string>>;
} {
  if (line.trial) return { template: GOGOPASS_UPSELL_COPY.waiverTrial, values: {} };
  if (line.used !== null && line.allowance !== null) {
    return {
      template: GOGOPASS_UPSELL_COPY.waiverCounted,
      values: { allowance: String(line.allowance), used: String(line.used) },
    };
  }
  return { template: GOGOPASS_UPSELL_COPY.waiver, values: {} };
}

// ── Quest award ───────────────────────────────────────────────────────────

export type GoGoPassQuestMomentRow = Pick<
  QuestTaskRow,
  "key" | "pointsValue" | "state" | "taskType"
> & { readonly activeAwardedPoints?: number };

export type GoGoPassQuestProspect = {
  readonly boostPercent: number;
  readonly bonusPoints: number;
  /** The task row the upsell sits under ("this one"). */
  readonly taskKey: string;
};

export type GoGoPassQuestMoment = {
  /** Task key → the GoGoPass bonus the server awarded on it. */
  readonly bonusByKey: ReadonlyMap<string, number>;
  readonly prospect: GoGoPassQuestProspect | null;
};

export const EMPTY_GOGOPASS_QUEST_MOMENT: GoGoPassQuestMoment = {
  bonusByKey: new Map(),
  prospect: null,
};

/*
 * Boostable awards: completed task_v2 tasks that pay points. A brand-purchase
 * task awards no points (`awards_points` is false server-side) and a referral
 * task never reads "completed", so neither qualifies.
 */
function boostableAward(
  row: GoGoPassQuestMomentRow,
): { base: number; awarded: number } | null {
  if (row.state !== "completed") return null;
  if (row.taskType !== "spend_target" && row.taskType !== "partner_action") return null;
  if (!isPositiveSafeInteger(row.pointsValue)) return null;
  if (!isNonNegativeSafeInteger(row.activeAwardedPoints)) return null;
  return { base: row.pointsValue, awarded: row.activeAwardedPoints };
}

function boostOf(base: number, percent: number): number {
  return Math.floor((base * percent) / 100);
}

/**
 * - A bonus line for every completed task whose server award exceeds its base
 *   by exactly floor(base × boost%): proof the GoGoPass bonus is on the ledger
 *   (a lapsed member keeps seeing what they earned).
 * - For a prospect, the first completed award that is active and unboosted
 *   (`awarded === base`) with a non-zero boost: "this one would have added +N".
 */
export function resolveGoGoPassQuestMoment(input: {
  readonly audience: GoGoPassUpsellAudience;
  readonly rows: readonly GoGoPassQuestMomentRow[];
}): GoGoPassQuestMoment {
  const { audience } = input;
  const policy = audience.kind === "hidden" ? null : audience.policy;
  if (!policy || policy.questBoostPercent <= 0) return EMPTY_GOGOPASS_QUEST_MOMENT;
  const percent = policy.questBoostPercent;
  const bonusByKey = new Map<string, number>();
  let prospect: GoGoPassQuestProspect | null = null;
  for (const row of input.rows) {
    const award = boostableAward(row);
    if (!award) continue;
    const boost = boostOf(award.base, percent);
    if (boost > 0 && award.awarded === award.base + boost) {
      bonusByKey.set(row.key, boost);
    } else if (
      audience.kind === "prospect" &&
      prospect === null &&
      boost > 0 &&
      award.awarded === award.base
    ) {
      prospect = { boostPercent: percent, bonusPoints: boost, taskKey: row.key };
    }
  }
  return { bonusByKey, prospect };
}
