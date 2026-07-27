import { Model, Types } from 'mongoose';
import type { Point } from './schemas/point.schema';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import {
  REFERRAL_BONUS_DEFAULT_PERCENT,
  isReferralBonusEnabled,
} from './referral-bonus';
import {
  awardReferralBonusForConversion,
  type ReferralBonusInput,
  type ReferralBonusResult,
} from './referral-bonus-writer';

/**
 * Look up the referrer for a given referred friend.
 *
 * The referral edge is recorded at signup by `auth.service.updatePoint` as a
 * Point row with `user_id = referrer`, `referral_id = referee`,
 * `action = 'referral'`. So the referrer of `refereeUserId` is the `user_id` of
 * that row. Returns null when the friend was never referred.
 */
export async function resolveReferrerId(
  pointModel: Pick<Model<Point>, 'findOne'>,
  refereeUserId: string,
): Promise<string | null> {
  const row = await pointModel
    .findOne({
      referral_id: new Types.ObjectId(refereeUserId),
      action: 'referral',
      type: 'add',
    })
    .lean();
  const referrer = (row as { user_id?: unknown } | null)?.user_id;
  return referrer ? String(referrer) : null;
}

/**
 * Single source of truth for the referral bonus percentage:
 * FeeRate.referral_bonus_percent on the fee singleton. Falls back to the schema
 * default when the singleton or field is absent (fresh DB / pre-migration).
 */
export async function resolveReferralBonusPercent(
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>,
): Promise<number> {
  const row = await feeRateModel.findOne().lean();
  const value = (row as { referral_bonus_percent?: unknown } | null)
    ?.referral_bonus_percent;
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : REFERRAL_BONUS_DEFAULT_PERCENT;
}

interface PointWriter {
  addPointsToUser(
    userId: string,
    points: number,
    conversionId: number,
    action?: string,
    idempotencyKey?: string,
  ): Promise<unknown>;
}

/**
 * Optional notification for the REFERRER (a different member from the referee,
 * with their own inbox and their own opt-out). Fires only on a paid bonus, and
 * carries the bonus payout key as the occurrence identity so the notification
 * layer's idempotency fence matches the money ledger's.
 */
export type ReferralBonusNotifyHook = (input: {
  userId: string;
  points: number;
  idempotencyKey: string;
}) => Promise<unknown>;

/**
 * Optional analytics callback for a freshly paid referral bonus. Injected so
 * this module stays free of AnalyticsService — compose at the Nest call site.
 */
export type ReferralBonusAnalyticsHook = (input: {
  referrerId: string;
  bonus: number;
  idempotencyKey: string;
}) => Promise<unknown> | void;

/**
 * Compose the injected models into the `referralBonus` hook consumed by
 * `awardReconciledPurchaseConversion`. Reading the kill-switch per-invocation
 * lets the flag flip without a redeploy.
 */
export function buildReferralBonusHook(deps: {
  pointModel: Pick<Model<Point>, 'findOne'>;
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>;
  referralPayoutModel: Pick<Model<ReferralPayout>, 'updateOne'>;
  pointService: PointWriter;
  notify?: ReferralBonusNotifyHook;
  onAttributed?: ReferralBonusAnalyticsHook;
}): (input: ReferralBonusInput) => Promise<ReferralBonusResult> {
  return async (input: ReferralBonusInput) => {
    const result = await awardReferralBonusForConversion(input, {
      enabled: isReferralBonusEnabled(),
      referrerLookup: (refereeId) =>
        resolveReferrerId(deps.pointModel, refereeId),
      feeRatePercentProvider: () =>
        resolveReferralBonusPercent(deps.feeRateModel),
      pointService: deps.pointService,
      referralPayoutModel: deps.referralPayoutModel,
    });

    // Swallowed on failure: the bonus is already credited and audited, so mail
    // must not turn a successful payout into a retried one.
    if (deps.notify && result.status === 'paid') {
      try {
        await deps.notify({
          userId: result.referrerId,
          points: result.bonus,
          idempotencyKey: result.idempotency_key,
        });
      } catch {
        // Intentionally silent — see above.
      }
    }

    // Analytics only on a fresh audit insert — idempotent replay must not
    // double-fire PostHog (unlike notify, which has its own occurrence fence).
    if (deps.onAttributed && result.status === 'paid' && result.fresh) {
      try {
        await deps.onAttributed({
          referrerId: result.referrerId,
          bonus: result.bonus,
          idempotencyKey: result.idempotency_key,
        });
      } catch {
        // Intentionally silent — analytics must not fail a paid bonus.
      }
    }

    return result;
  };
}
