import { Model, Types } from 'mongoose';
import type { User } from 'src/user/schemas/user.schema';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import {
  REFERRAL_BONUS_DEFAULT_PERCENT,
  isReferralBonusEnabled,
} from './referral-bonus';
import { legacySyntheticConversionId } from 'src/tasks/legacy-reward-identity';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  awardReferralBonusForConversion,
  type ReferralBonusInput,
  type ReferralBonusResult,
  type ReferrerCashCredit,
} from './referral-bonus-writer';

/**
 * Look up the referrer for a given referred friend.
 *
 * Reads `User.referred_by`, which registration stamps for every referred
 * account. This used to read the flat 50-point signup Point row instead
 * (`action: 'referral'`), but that row was deleted with the flat bonus — and
 * it was always the weaker source: it was withheld from any friend without a
 * verified phone, so a LINE-only referral looked unreferred here. The User
 * field carries no such gate.
 *
 * Returns null when the friend arrived on their own.
 */
export async function resolveReferrerId(
  userModel: Pick<Model<User>, 'findById'>,
  refereeUserId: string,
): Promise<string | null> {
  const row = await userModel
    .findById(new Types.ObjectId(refereeUserId), 'referred_by')
    .lean();
  const referrer = (row as { referred_by?: unknown } | null)?.referred_by;
  const trimmed = typeof referrer === 'string' ? referrer.trim() : '';
  return trimmed ? trimmed : null;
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

/**
 * Mints the inviter's bonus as real cashback in their wallet.
 *
 * A conversion, not a Point row: cash and points are different systems here —
 * conversions are what a member can withdraw, points are a quest score. It
 * carries `REFERRAL_BONUS_OFFER_NAME` so the fee exemption and the
 * "not a purchase" exclusions both recognise it; without that marker the bonus
 * would be reprocessed as a shopping trip and mint another bonus on top.
 *
 * Idempotent on `referral_bonus_payout_key`, so a retried conversion event
 * credits the wallet exactly once.
 */
async function creditReferrerCash(
  conversionModel: Pick<Model<Conversion>, 'updateOne'>,
  credit: ReferrerCashCredit,
): Promise<void> {
  const referrerId = new Types.ObjectId(credit.referrerUserId);
  await conversionModel.updateOne(
    { referral_bonus_payout_key: credit.idempotencyKey },
    {
      $setOnInsert: {
        conversion_id: legacySyntheticConversionId(credit.idempotencyKey),
        provider_conversion_id: credit.idempotencyKey,
        referral_bonus_payout_key: credit.idempotencyKey,
        offer_id: 0,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 0,
        user_id: referrerId,
        aff_sub1: `user_id:${credit.referrerUserId}`,
        conversion_status: 'approved',
        datetime_conversion: new Date(),
        currency: credit.currency,
        payout: credit.amount,
        sale_amount: 0,
        base_payout: 0,
        bonus_payout: 0,
        source: 'involve',
        adv_sub1: `referral_bonus:source_conversion:${credit.sourceConversionId}`,
        // The friend's purchase that earned this bonus, as a number rather
        // than a prefixed string. The wallet shows it as the row's only
        // reference — the bonus's own conversion_id is an internal negative
        // hash that matches nothing anyone can look up. adv_sub1 keeps the
        // older form so rows written before this field still resolve.
        referral_bonus_source_conversion_id: credit.sourceConversionId,
      },
    },
    { upsert: true },
  );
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
  userModel: Pick<Model<User>, 'findById'>;
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>;
  referralPayoutModel: Pick<
    Model<ReferralPayout>,
    'updateOne' | 'countDocuments'
  >;
  conversionModel: Pick<Model<Conversion>, 'updateOne'>;
  notify?: ReferralBonusNotifyHook;
  onAttributed?: ReferralBonusAnalyticsHook;
}): (input: ReferralBonusInput) => Promise<ReferralBonusResult> {
  return async (input: ReferralBonusInput) => {
    const result = await awardReferralBonusForConversion(input, {
      enabled: isReferralBonusEnabled(),
      referrerLookup: (refereeId) =>
        resolveReferrerId(deps.userModel, refereeId),
      feeRatePercentProvider: () =>
        resolveReferralBonusPercent(deps.feeRateModel),
      // Excludes the conversion being paid right now, so its own retry is not
      // mistaken for one conversion too many.
      paidBonusCountForReferee: (refereeId, excludeConversionId) =>
        deps.referralPayoutModel.countDocuments({
          referee_id: new Types.ObjectId(refereeId),
          source_conversion_id: { $ne: excludeConversionId },
        }),
      creditReferrerCash: (credit) =>
        creditReferrerCash(deps.conversionModel, credit),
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
