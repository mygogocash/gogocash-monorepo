import { cutMoney2 } from '@gogocash/contracts';

import { isProductionDeployment } from './revenuecat-deployment-environment';

const GOGOPASS_BOOST_PERCENT = 20;

// Pilot policy constants. Only GOGOPASS_PILOT_MEMBER_CAP is consumed outside
// this module; the rest feed the reserve/liability helpers below, so they stay
// module-local rather than becoming unused public surface.
const GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH = 2;
const GOGOPASS_WITHDRAW_WAIVER_CAP_THB = 20;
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

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/**
 * A THB fee amount, never negative, cut to 2 decimals, never rounded (#3106
 * owner call 1). Fee Structure saves allow 2 decimals, so this only moves a
 * legacy fee stored with more, and only toward the member.
 */
function nonNegativeMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return cutMoney2(Math.max(0, value));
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

export function resolveGoGoPassWithdrawWaiver(input: {
  active: boolean;
  baseFee: number;
  currency: string;
  occupiedSlots: readonly number[];
}):
  | { eligible: true; discount: number; finalFee: number; slot: number }
  | { eligible: false; discount: 0; finalFee: number } {
  const baseFee = nonNegativeMoney(input.baseFee);
  const occupiedSlots = new Set(input.occupiedSlots);
  const slotsAreValid =
    occupiedSlots.size === input.occupiedSlots.length &&
    [...occupiedSlots].every(
      (slot) =>
        Number.isInteger(slot) &&
        slot >= 1 &&
        slot <= GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH,
    );
  const slot = slotsAreValid
    ? Array.from(
        { length: GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH },
        (_, index) => index + 1,
      ).find((candidate) => !occupiedSlots.has(candidate))
    : undefined;
  if (
    !input.active ||
    input.currency.trim().toUpperCase() !== 'THB' ||
    slot === undefined ||
    baseFee <= 0
  ) {
    return { eligible: false, discount: 0, finalFee: baseFee };
  }

  const discount = nonNegativeMoney(
    Math.min(baseFee, GOGOPASS_WITHDRAW_WAIVER_CAP_THB),
  );
  return {
    eligible: true,
    discount,
    finalFee: nonNegativeMoney(baseFee - discount),
    slot,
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
