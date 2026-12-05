import { MEMBER_CREDIT_STATE_PROJECTION } from 'src/admin/wallets/frozen-wallet-refusal';
import type { ReferralSweepPlan } from 'src/point/referral-bonus-sweep';

import {
  LEGACY_PURCHASE_RECONCILIATION_VERSION,
  LegacyPurchasePort,
  type LegacyPurchaseRow,
  type MemberCreditStateRow,
  type PurchaseAmountFreeze,
  type PurchaseCompletion,
  type PurchaseHold,
  type PurchaseReversalClaim,
} from './legacy-purchase.port';

/** #5602: the member row the hold reads, as the admin credits read it. */
export interface MemberStateReader {
  findById(
    id: string,
    projection: typeof MEMBER_CREDIT_STATE_PROJECTION,
  ): { lean(): Promise<unknown> };
}

/** The purchase rows: the Conversion model production hands the writer. */
export interface ConversionStateModel {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number; matchedCount?: number }>;
  findOne(filter: Record<string, unknown>): {
    lean(): Promise<unknown>;
  };
}

/**
 * `LegacyPurchasePort` on MongoDB (#6403 Parts 15a and 15b). Each method is
 * the `findById`, `findOne` or `updateOne` the legacy purchase writer or its
 * reversal sent before the move, with the same filter, update, projection and
 * `.lean()`, on the same Mongoose models, so the schema's casts and
 * `updatedAt` stamp are unchanged. A store error is rethrown.
 *
 * The writer's callers, the tasks and daily points adapters, hand it the
 * Conversion and User models they hold (the daily points adapter is
 * founder-locked), and the writer wraps them here; the reversal wraps the
 * Conversion model its caller hands it the same way. Nest does not construct
 * it.
 */
export class MongoLegacyPurchaseAdapter extends LegacyPurchasePort {
  constructor(
    private readonly conversionModel: ConversionStateModel,
    private readonly userModel: MemberStateReader,
  ) {
    super();
  }

  async memberCreditState(
    userId: string,
  ): Promise<MemberCreditStateRow | null> {
    return (await this.userModel
      .findById(userId, MEMBER_CREDIT_STATE_PROJECTION)
      .lean()) as MemberCreditStateRow | null;
  }

  async recordPurchaseHold(hold: PurchaseHold): Promise<void> {
    await this.conversionModel.updateOne(
      {
        _id: hold.id,
        add_point: { $ne: true },
        legacy_point_reconciliation_status: 'ready',
        legacy_point_payout_key: hold.payoutKey,
      },
      {
        $min: { purchase_points_held_at: hold.heldAt },
        $set: { purchase_points_hold_reason: hold.reason },
      },
    );
  }

  async freezePurchaseAmount(
    freeze: PurchaseAmountFreeze,
  ): Promise<'frozen' | 'lost'> {
    const result = await this.conversionModel.updateOne(
      {
        _id: freeze.id,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version:
          LEGACY_PURCHASE_RECONCILIATION_VERSION,
        legacy_point_payout_key: freeze.payoutKey,
        legacy_point_amount: { $exists: false },
      },
      { $set: { legacy_point_amount: freeze.amount } },
    );
    return result.modifiedCount === 1 ? 'frozen' : 'lost';
  }

  async purchaseRow(id: unknown): Promise<LegacyPurchaseRow | null> {
    return (await this.conversionModel
      .findOne({ _id: id })
      .lean()) as LegacyPurchaseRow | null;
  }

  async completePurchase(
    completion: PurchaseCompletion,
  ): Promise<'completed' | 'lost'> {
    const bonus = completion.referralBonus;
    const result = await this.conversionModel.updateOne(
      {
        _id: completion.id,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version:
          LEGACY_PURCHASE_RECONCILIATION_VERSION,
        legacy_point_payout_key: completion.payoutKey,
        legacy_point_amount: completion.amount,
      },
      {
        $set: {
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          legacy_point_completed_at: completion.completedAt,
          ...(bonus
            ? {
                referral_bonus_dispatch_status: 'pending',
                /*
                 * Started here, not left absent. A range test never matches a
                 * field that is not there, so without this a purchase whose
                 * bonus died before the failure handler ran — the precise
                 * crash this record exists for — would sit owed and invisible
                 * to the nightly sweep forever.
                 */
                referral_bonus_dispatch_attempts: 0,
                ...(bonus.pinnedPercent === undefined
                  ? {}
                  : { referral_bonus_dispatch_percent: bonus.pinnedPercent }),
              }
            : {}),
        },
      },
    );
    // Main read `matchedCount === 0` as the lost fence; an answer without a
    // count was taken as a match, and still is.
    return result.matchedCount === 0 ? 'lost' : 'completed';
  }

  async recordReferralBonusDispatch(
    id: unknown,
    plan: ReferralSweepPlan,
  ): Promise<void> {
    await this.conversionModel.updateOne({ _id: id }, plan);
  }

  async claimReversal(
    claim: PurchaseReversalClaim,
  ): Promise<'claimed' | 'lost'> {
    const result = await this.conversionModel.updateOne(
      {
        _id: claim.id,
        legacy_point_reconciliation_status: 'completed',
        add_point: true,
        conversion_status: claim.conversionStatus,
        legacy_point_amount: claim.amount,
        legacy_point_payout_key: claim.payoutKey,
      },
      {
        $set: {
          legacy_point_reconciliation_status: 'quarantined',
          legacy_point_reversal_key: claim.reversalKey,
          legacy_point_reversed_at: claim.reversedAt,
        },
      },
    );
    // Main read `matchedCount === 0` as the lost claim; an answer without a
    // count was taken as a match, and still is.
    return result.matchedCount === 0 ? 'lost' : 'claimed';
  }
}
