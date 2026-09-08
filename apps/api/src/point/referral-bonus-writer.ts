import { Types } from 'mongoose';
import {
  calculateReferralBonusPoints,
  referralBonusPayoutKey,
} from './referral-bonus';

/**
 * Referral bonus payout orchestration (MONEY / R0).
 *
 * What this pays, in the founder's own numbers:
 *
 *   brand pays 100 raw cashback
 *     → the friend keeps 70, exactly as they would with no referral
 *     → GoGoCash keeps 20
 *     → the inviter receives 10
 *
 * So the bonus is a percentage of the BRAND's raw payout, and it comes out of
 * GoGoCash's own fee. It is emphatically not a cut of the friend's cashback:
 * taking 10% of the friend's 70 would pay 7, quietly leave GoGoCash 23, and
 * make the whole split not add up.
 *
 * It is paid as CASH into the inviter's wallet, alongside their own approved
 * cashback — not as points. Points are a quest score; they rank a member for a
 * prize and are a different system entirely.
 *
 * Called only AFTER a referred friend's purchase conversion has been reconciled
 * and their cashback durably credited (see `awardReconciledPurchaseConversion`).
 * The order is fixed and load-bearing: **conversion approved → GoGoCash paid →
 * friend paid → inviter paid.** Nobody is ever paid before approval, which is
 * why a paid-then-refunded clawback is not a case this path handles.
 *
 * Every side effect is idempotent:
 *  - the cash credit carries a deterministic key, so a retried event credits
 *    the wallet at most once;
 *  - the audit row upserts on the same key, so history never duplicates.
 */

/**
 * How many of a friend's approved conversions still earn their inviter.
 * The eleventh onwards pays nothing.
 */
export const REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND = 10;

export interface ReferralBonusInput {
  /** The referred friend who just earned cashback. */
  refereeUserId: string;
  /**
   * The BRAND's raw cashback on the friend's purchase, before GoGoCash's fee —
   * a conversion's `payout`. The inviter's share is a percentage of this.
   */
  sourceRawPayout: number;
  /** Currency of that raw payout; the inviter is paid in the same one. */
  sourceCurrency: string;
  /** Network conversion id of the friend's qualifying purchase. */
  sourceConversionId: number;
  /** The friend's own purchase payout key (namespaces the bonus key). */
  sourcePayoutKey: string;
}

export interface ReferrerCashCredit {
  referrerUserId: string;
  amount: number;
  currency: string;
  sourceConversionId: number;
  idempotencyKey: string;
}

interface ReferralPayoutAuditModel {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ upsertedCount?: number } | unknown>;
}

export interface ReferralBonusDeps {
  /** Kill-switch resolved by the caller (isReferralBonusEnabled()). */
  enabled: boolean;
  /** Resolve the referrer's user id for a referee, or null when none. */
  referrerLookup: (refereeUserId: string) => Promise<string | null>;
  /** Current referral_bonus_percent from the FeeRate singleton. */
  feeRatePercentProvider: () => Promise<number>;
  /**
   * How many bonuses this friend has already earned their inviter, EXCLUDING
   * the conversion being paid right now. The exclusion is what makes a retry
   * safe: counting the current conversion would let its own replay be refused
   * as an eleventh.
   */
  paidBonusCountForReferee: (
    refereeUserId: string,
    excludeConversionId: number,
  ) => Promise<number>;
  /** Credits the inviter's wallet with real cashback, idempotently. */
  creditReferrerCash: (credit: ReferrerCashCredit) => Promise<unknown>;
  referralPayoutModel: ReferralPayoutAuditModel;
  now?: Date;
}

export type ReferralBonusResult =
  | { status: 'disabled' }
  | { status: 'no_referrer' }
  | { status: 'self_referral' }
  | { status: 'zero_bonus' }
  | { status: 'friend_limit_reached' }
  | {
      status: 'paid';
      referrerId: string;
      bonus: number;
      percent: number;
      idempotency_key: string;
      /** True only when the audit row was freshly inserted (not a replay). */
      fresh: boolean;
    };

export async function awardReferralBonusForConversion(
  input: ReferralBonusInput,
  deps: ReferralBonusDeps,
): Promise<ReferralBonusResult> {
  if (!deps.enabled) return { status: 'disabled' };

  const referrerId = (await deps.referrerLookup(input.refereeUserId))
    ?.toString()
    .trim();
  if (!referrerId) return { status: 'no_referrer' };
  if (referrerId === input.refereeUserId.toString().trim()) {
    return { status: 'self_referral' };
  }

  const percent = await deps.feeRatePercentProvider();
  // Throws on a negative/NaN source — fail closed rather than pay a guess.
  const bonus = calculateReferralBonusPoints(input.sourceRawPayout, percent);
  if (bonus <= 0) return { status: 'zero_bonus' };

  const alreadyPaid = await deps.paidBonusCountForReferee(
    input.refereeUserId,
    input.sourceConversionId,
  );
  if (alreadyPaid >= REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND) {
    return { status: 'friend_limit_reached' };
  }

  const key = referralBonusPayoutKey(input.sourcePayoutKey);

  // 1) Credit the inviter's wallet (idempotent via the deterministic key).
  await deps.creditReferrerCash({
    referrerUserId: referrerId,
    amount: bonus,
    currency: input.sourceCurrency,
    sourceConversionId: input.sourceConversionId,
    idempotencyKey: key,
  });

  // 2) Append the immutable audit row (idempotent upsert on the same key).
  // Mirror PointService.addPointsToUser: concurrent upserts against the unique
  // idempotency_key raise E11000; treat that as a successful replay (#2346).
  const createdAt = deps.now ?? new Date();
  const clampedPercent = Math.min(100, Math.max(0, percent));
  let auditWrite: unknown;
  try {
    auditWrite = await deps.referralPayoutModel.updateOne(
      { idempotency_key: key },
      {
        $setOnInsert: {
          referrer_id: new Types.ObjectId(referrerId),
          referee_id: new Types.ObjectId(input.refereeUserId),
          source_conversion_id: input.sourceConversionId,
          source_payout_key: input.sourcePayoutKey,
          source_amount: input.sourceRawPayout,
          percent: clampedPercent,
          bonus_amount: bonus,
          idempotency_key: key,
          createdAt,
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    auditWrite = { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
  }
  const fresh =
    typeof auditWrite === 'object' &&
    auditWrite !== null &&
    'upsertedCount' in auditWrite &&
    Number((auditWrite as { upsertedCount?: number }).upsertedCount ?? 0) > 0;

  return {
    status: 'paid',
    referrerId,
    bonus,
    percent: clampedPercent,
    idempotency_key: key,
    fresh,
  };
}
