import { createHmac } from 'node:crypto';
import type { GoGoPassPeriodType } from '@gogocash/contracts';
import { canonicalGoGoPassPayoutAccount } from './gogopass-payout-identity';
import { isProductionDeployment } from './revenuecat-deployment-environment';

const GOGOPASS_BOOST_PERCENT = 20;

// Pilot policy constants. Only GOGOPASS_PILOT_MEMBER_CAP is consumed outside
// this module; the rest feed the reserve/liability helpers below, so they stay
// module-local rather than becoming unused public surface.
const GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH = 2;
const GOGOPASS_TRIAL_WITHDRAW_WAIVERS = 1;
// 20 THB in satang. Waiver math is integer satang; baht values are derived.
const GOGOPASS_WITHDRAW_WAIVER_CAP_SATANG = 2_000;
// v3: only the account's canonical digits (a Thai mobile in 10-digit form);
// the bank name is no longer an input (see gogopass-payout-identity).
const GOGOPASS_PAYOUT_FINGERPRINT_DOMAIN = 'gogopass-trial-payout-account-v3';
const GOGOPASS_PAYOUT_FINGERPRINT_MIN_KEY_LENGTH = 32;
export const GOGOPASS_PILOT_MEMBER_CAP = 100;
const GOGOPASS_PILOT_ENROLLMENT_LIABILITY_CAP_THB = 54_000;
const GOGOPASS_PILOT_ABSOLUTE_RESERVE_THB = 60_000;

// Two capped withdrawals for 12 months (480 THB) plus a 60 THB planning
// allowance for the uncapped Quest boost. The allowance does not cap points or
// payouts; this is a conservative pilot forecast, not an accounting liability.
const GOGOPASS_PROJECTED_LIABILITY_PER_MEMBER_THB = 540;

export type GoGoPassBenefitEnvironment = 'production' | 'sandbox';

/**
 * Selects the only provider environment whose memberships may spend benefits.
 * Production always fails closed to production even if an unsafe sandbox value
 * reaches the process; createRevenueCatOptions separately refuses that startup.
 */
export function resolveGoGoPassBenefitEnvironment(
  env: Record<string, string | undefined> = process.env,
): GoGoPassBenefitEnvironment {
  const requested = env.REVENUECAT_ACCEPTED_ENVIRONMENT?.trim().toLowerCase();
  if (!isProductionDeployment(env) && requested === 'sandbox') return 'sandbox';
  return 'production';
}

/**
 * `limited`: a free-trial member gets one withdrawal-fee waiver in total (and
 * at most one per payout bank account across accounts) plus the boosts.
 * `full`: trial members get the paid allowance.
 */
export type GoGoPassTrialBenefitPolicy = 'limited' | 'full';

/**
 * `GOGOPASS_TRIAL_BENEFIT_POLICY`. Only an explicit `full` widens trial
 * benefits; unset, blank or unknown values stay `limited` (fail closed).
 */
export function resolveGoGoPassTrialBenefitPolicy(
  env: Record<string, string | undefined> = process.env,
): GoGoPassTrialBenefitPolicy {
  return env.GOGOPASS_TRIAL_BENEFIT_POLICY?.trim().toLowerCase() === 'full'
    ? 'full'
    : 'limited';
}

/** Facts only the caller can look up; required to spend a trial benefit. */
export type GoGoPassTrialBenefitContext = {
  /** Refund-abuse flag (2+ refunds): no trial benefits at all. */
  benefitsBarred: boolean;
  policy: GoGoPassTrialBenefitPolicy;
  /**
   * A trial waiver was already granted to this member or to any account
   * paying out to the same bank-account fingerprint.
   */
  waiverAlreadyClaimed: boolean;
};

/**
 * What the member's current store period earns. `periodType` absent means a
 * paid period: rows projected before trial mapping carried no period and were
 * all paid. A trial without its context earns nothing, so an unwired caller
 * can never hand out trial benefits by accident.
 */
export function resolveGoGoPassPeriodBenefits(input: {
  periodType?: GoGoPassPeriodType;
  trial?: GoGoPassTrialBenefitContext;
}): { boostsActive: boolean; trial: boolean; withdrawWaiverSlots: number } {
  if (input.periodType !== 'trial') {
    return {
      boostsActive: true,
      trial: false,
      withdrawWaiverSlots: GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH,
    };
  }
  const trial = input.trial;
  if (!trial || trial.benefitsBarred !== false) {
    return { boostsActive: false, trial: true, withdrawWaiverSlots: 0 };
  }
  if (trial.policy === 'full') {
    return {
      boostsActive: true,
      trial: true,
      withdrawWaiverSlots: GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH,
    };
  }
  return {
    boostsActive: true,
    trial: true,
    withdrawWaiverSlots:
      trial.waiverAlreadyClaimed === false
        ? GOGOPASS_TRIAL_WITHDRAW_WAIVERS
        : 0,
  };
}

/**
 * Keyed fingerprint of a payout bank account, used to allow one trial waiver
 * per account across GoGoCash accounts. Only the account's canonical digits
 * go in, never the bank name, so every spelling staff could still pay into
 * ('BKK Bank' or 'Bangkok Bank - Silom branch', '123.456.7890' or full-width
 * digits) is one fingerprint. HMAC-SHA256 with a server-only key and a
 * versioned domain; the raw number is never stored or returned. Throws on a
 * short key or an account that yields no digits identity, so the caller
 * fails closed (no trial waiver) instead of fingerprinting part of a number.
 */
export function goGoPassPayoutAccountFingerprint(input: {
  accountNumber: string;
  secret: string;
}): string {
  if (input.secret.length < GOGOPASS_PAYOUT_FINGERPRINT_MIN_KEY_LENGTH) {
    throw new Error(
      `GoGoPass payout fingerprint requires a key of at least ${GOGOPASS_PAYOUT_FINGERPRINT_MIN_KEY_LENGTH} characters.`,
    );
  }
  const account = canonicalGoGoPassPayoutAccount(input.accountNumber);
  if (account === null) {
    throw new Error(
      'GoGoPass payout fingerprint requires a payout account number.',
    );
  }
  return createHmac('sha256', input.secret)
    .update(`${GOGOPASS_PAYOUT_FINGERPRINT_DOMAIN}\n${account}`)
    .digest('hex');
}

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** Boundary conversion of a baht amount to non-negative integer satang. */
function nonNegativeSatang(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, value) * 100);
}

export function applyGoGoPassQuestBoost(basePoints: number, active: boolean) {
  const normalizedBase = nonNegativeInteger(basePoints);
  const bonusPoints = active
    ? Math.floor((normalizedBase * GOGOPASS_BOOST_PERCENT) / 100)
    : 0;

  return {
    basePoints: normalizedBase,
    bonusPoints,
    totalPoints: normalizedBase + bonusPoints,
  };
}

export function resolveGoGoPassQuestBonusLedger(input: {
  baseLedgerKey: string;
  basePoints: number;
  entitledAtAward: boolean;
  ledgerType: 'add' | 'remove';
  originalBonusPoints?: number;
}): {
  bonusLedgerKey: string;
  bonusPoints: number;
  originalBonusLedgerKey?: string;
  type: 'add' | 'remove';
} | null {
  const originalBaseKey = input.baseLedgerKey.replace(/:compensation$/, '');
  const originalBonusLedgerKey = `${originalBaseKey}:gogopass:v1`;
  if (input.ledgerType === 'add') {
    const bonusPoints = applyGoGoPassQuestBoost(
      input.basePoints,
      input.entitledAtAward,
    ).bonusPoints;
    return bonusPoints > 0
      ? {
          bonusLedgerKey: `${input.baseLedgerKey}:gogopass:v1`,
          bonusPoints,
          type: 'add',
        }
      : null;
  }

  const bonusPoints = nonNegativeInteger(input.originalBonusPoints ?? 0);
  return bonusPoints > 0
    ? {
        bonusLedgerKey: `${input.baseLedgerKey}:gogopass:v1`,
        bonusPoints,
        originalBonusLedgerKey,
        type: 'remove',
      }
    : null;
}

export function applyGoGoPassRatingBoost(
  baseScore: number,
  maxScore: number,
  active: boolean,
) {
  const normalizedMax = nonNegativeInteger(maxScore);
  const normalizedBase = Math.min(nonNegativeInteger(baseScore), normalizedMax);
  const uncappedBonus = active
    ? Math.floor((normalizedBase * GOGOPASS_BOOST_PERCENT) / 100)
    : 0;
  const effectiveScore = Math.min(
    normalizedMax,
    normalizedBase + uncappedBonus,
  );

  return {
    baseScore: normalizedBase,
    bonusScore: effectiveScore - normalizedBase,
    effectiveScore,
  };
}

/**
 * One withdrawal-fee waiver decision. Money is integer satang internally; the
 * baht fields are the same values divided by 100 for existing callers.
 * `periodType`/`trial` apply the free-trial policy (see
 * {@link resolveGoGoPassPeriodBenefits}); omitted, the member is paid.
 */
export function resolveGoGoPassWithdrawWaiver(input: {
  active: boolean;
  baseFee: number;
  currency: string;
  occupiedSlots: readonly number[];
  periodType?: GoGoPassPeriodType;
  trial?: GoGoPassTrialBenefitContext;
}):
  | {
      discount: number;
      discountSatang: number;
      eligible: true;
      finalFee: number;
      finalFeeSatang: number;
      /** Waivers still available in this benefit month after this one. */
      remainingAfterClaim: number;
      slot: number;
      /** Granted during a free trial (stamp it on the redemption). */
      trial: boolean;
    }
  | { eligible: false; discount: 0; finalFee: number } {
  const baseFeeSatang = nonNegativeSatang(input.baseFee);
  const baseFee = baseFeeSatang / 100;
  const allowance = resolveGoGoPassPeriodBenefits({
    periodType: input.periodType,
    trial: input.trial,
  });
  const occupiedSlots = new Set(input.occupiedSlots);
  const slotsAreValid =
    occupiedSlots.size === input.occupiedSlots.length &&
    [...occupiedSlots].every(
      (slot) =>
        Number.isInteger(slot) &&
        slot >= 1 &&
        slot <= GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH,
    );
  const allowedSlots = Array.from(
    { length: allowance.withdrawWaiverSlots },
    (_, index) => index + 1,
  );
  const freeSlots = slotsAreValid
    ? allowedSlots.filter((candidate) => !occupiedSlots.has(candidate))
    : [];
  const slot = freeSlots[0];
  if (
    !input.active ||
    input.currency.trim().toUpperCase() !== 'THB' ||
    slot === undefined ||
    baseFeeSatang <= 0
  ) {
    return { eligible: false, discount: 0, finalFee: baseFee };
  }

  const discountSatang = Math.min(
    baseFeeSatang,
    GOGOPASS_WITHDRAW_WAIVER_CAP_SATANG,
  );
  const finalFeeSatang = baseFeeSatang - discountSatang;
  return {
    discount: discountSatang / 100,
    discountSatang,
    eligible: true,
    finalFee: finalFeeSatang / 100,
    finalFeeSatang,
    remainingAfterClaim: freeSlots.length - 1,
    slot,
    trial: allowance.trial,
  };
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function addUtcMonthsClamped(anchor: Date, months: number): Date {
  const absoluteMonth =
    anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + months;
  const year = Math.floor(absoluteMonth / 12);
  const month = absoluteMonth - year * 12;
  const day = Math.min(anchor.getUTCDate(), daysInUtcMonth(year, month));

  return new Date(
    Date.UTC(
      year,
      month,
      day,
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      anchor.getUTCSeconds(),
      anchor.getUTCMilliseconds(),
    ),
  );
}

/**
 * The instant benefit months are anchored to (`original_purchase_at`). A
 * continuing membership keeps its recorded anchor through a plan switch, so
 * monthly to annual, a renewal-time downgrade or a legacy to v2 move never
 * resets the waiver slots of the month in progress (a Play product change can
 * report a new original purchase date). A new span, or a recorded anchor that
 * is malformed or later than the span start, takes the provider's original
 * purchase date, falling back to the span start.
 */
export function resolveGoGoPassBenefitAnchor(input: {
  continuesMembership: boolean;
  existingAnchor?: Date | null;
  providerOriginalPurchaseAt?: Date;
  spanStartsAt: Date;
}): Date {
  const existing = input.existingAnchor;
  if (
    input.continuesMembership &&
    existing instanceof Date &&
    !Number.isNaN(existing.getTime()) &&
    existing.getTime() <= input.spanStartsAt.getTime()
  ) {
    return existing;
  }
  const provider = input.providerOriginalPurchaseAt;
  return provider instanceof Date && !Number.isNaN(provider.getTime())
    ? provider
    : input.spanStartsAt;
}

/** Monthly anniversary window, anchored to the original paid purchase time. */
export function resolveGoGoPassBenefitMonth(
  originalPurchaseAt: Date,
  at: Date,
): { startsAt: Date; endsAt: Date } {
  if (
    Number.isNaN(originalPurchaseAt.getTime()) ||
    Number.isNaN(at.getTime()) ||
    at.getTime() < originalPurchaseAt.getTime()
  ) {
    throw new Error(
      'A valid purchase anchor at or before the lookup time is required.',
    );
  }

  let elapsedMonths =
    (at.getUTCFullYear() - originalPurchaseAt.getUTCFullYear()) * 12 +
    at.getUTCMonth() -
    originalPurchaseAt.getUTCMonth();
  let startsAt = addUtcMonthsClamped(originalPurchaseAt, elapsedMonths);
  if (startsAt.getTime() > at.getTime()) {
    elapsedMonths -= 1;
    startsAt = addUtcMonthsClamped(originalPurchaseAt, elapsedMonths);
  }

  return {
    startsAt,
    endsAt: addUtcMonthsClamped(originalPurchaseAt, elapsedMonths + 1),
  };
}

export function resolveGoGoPassPilotGuardrail(activeMembers: number) {
  const normalizedMembers = nonNegativeInteger(activeMembers);
  const projectedLiabilityThb =
    normalizedMembers * GOGOPASS_PROJECTED_LIABILITY_PER_MEMBER_THB;
  const enrollmentOpen =
    normalizedMembers < GOGOPASS_PILOT_MEMBER_CAP &&
    projectedLiabilityThb < GOGOPASS_PILOT_ENROLLMENT_LIABILITY_CAP_THB;

  return {
    activeMembers: normalizedMembers,
    enrollmentOpen,
    maxMembers: GOGOPASS_PILOT_MEMBER_CAP,
    projectedLiabilityThb,
    enrollmentLiabilityCapThb: GOGOPASS_PILOT_ENROLLMENT_LIABILITY_CAP_THB,
    absoluteReserveThb: GOGOPASS_PILOT_ABSOLUTE_RESERVE_THB,
    ...(enrollmentOpen ? {} : { reason: 'pilot_capacity_reached' as const }),
  };
}
