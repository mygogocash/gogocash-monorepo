import { ConflictException, HttpException } from '@nestjs/common';
import type { Types } from 'mongoose';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import type { AppendActivityInput } from 'src/admin/activity/admin-activity.service';
import type { RewardKind } from 'src/admin/rewards/reward-record';
import type { LegacyRewardManifest } from 'src/tasks/legacy-reward-manifest';
import type { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';

import type {
  AccountClosurePayoutCancelOutcome,
  AccountClosurePayoutCancelSource,
} from './account-closure-payout-cancel';
import type { ConversionDocument } from './schemas/conversion.schema';
import type { FeeRate } from './schemas/feeRate.schema';
import type { WithdrawFeeCouponDocument } from './schemas/withdraw-fee-coupon.schema';
import type { WithdrawDocument } from './schemas/withdraw.schema';
import type { DualPayoutCompanionRow } from './withdraw-dual-payout';

export const WITHDRAW_METHOD_DUPLICATE_CODE = 'WITHDRAW_METHOD_DUPLICATE';
const WITHDRAW_METHOD_DUPLICATE_MESSAGE =
  'This payout method is already saved.';
const REWARD_IDEMPOTENCY_CONFLICT_MESSAGE =
  'This Idempotency-Key is already bound to a different reward grant.';

export function withdrawMethodDuplicateConflict(): ConflictException {
  return new ConflictException({
    code: WITHDRAW_METHOD_DUPLICATE_CODE,
    message: WITHDRAW_METHOD_DUPLICATE_MESSAGE,
  });
}

export function assertRewardCommandWinner(
  existing: Record<string, unknown> | null,
  expected: {
    effectHash: string;
    providerConversionId: string;
    userId: string;
    rewardType: string;
    rewardAmount: number;
    rewardCurrency: string;
    actorId: string;
  },
): Record<string, unknown> {
  const sameMember =
    existing &&
    (String(existing.user_id ?? '') === expected.userId ||
      (existing.merged_from_user_id !== undefined &&
        existing.merged_from_user_id !== null &&
        String(existing.merged_from_user_id) === expected.userId));
  const matches =
    existing &&
    existing.reward_idempotency_effect_hash === expected.effectHash &&
    existing.reward_idempotency_actor_id === expected.actorId &&
    sameMember &&
    existing.offer_name === 'reward_conversion_quest' &&
    existing.quest_synthetic_reward === true &&
    existing.conversion_status === 'approved' &&
    existing.source === 'involve' &&
    existing.provider_account === 'admin-reward' &&
    existing.provider_conversion_id === expected.providerConversionId &&
    existing.adv_sub1 === expected.rewardType &&
    Number(existing.payout) === expected.rewardAmount &&
    String(existing.currency) === expected.rewardCurrency;
  if (!matches) {
    throw new ConflictException(REWARD_IDEMPOTENCY_CONFLICT_MESSAGE);
  }
  return existing;
}

export function assertLegacyRankPayoutWinnerMatch(
  winner: Record<string, unknown> | null,
  expected: {
    questId: string;
    userId: string;
    rank: number;
    amount: number;
    currency: string;
  },
  payoutKey: string,
): Record<string, unknown> {
  const matches =
    winner &&
    String(winner.user_id ?? '') === expected.userId &&
    winner.aff_sub1 === `user_id:${expected.userId}` &&
    winner.offer_name === 'reward_conversion_quest' &&
    String(winner.adv_sub3 ?? '') === expected.questId &&
    String(winner.adv_sub5 ?? '') === String(expected.rank) &&
    Number(winner.payout) === expected.amount &&
    String(winner.currency || 'THB') === expected.currency &&
    String(winner.source || 'involve') === 'involve' &&
    String(winner.provider_account || '') === 'legacy-quest' &&
    String(winner.provider_conversion_id || '') === payoutKey &&
    winner.quest_synthetic_reward === true;
  if (!matches) {
    throw new HttpException(
      {
        message: 'Legacy rank payout identity conflicts with existing effect',
      },
      409,
    );
  }
  return winner;
}

export type WithdrawCommandSelector =
  string | { legacyEffectHash: string; since: Date };

/**
 * Persistence port for `WithdrawService` (`#6405` Wave 4D-4b), keeping all
 * Mongoose model, connection, duplicate-key (`11000`), and raw SQL concerns
 * strictly inside store adapters.
 */
export abstract class WithdrawStorePort {
  abstract findFeeRate(): Promise<FeeRate | null>;

  abstract findUserById(
    userId: string,
    projection?: 'market' | 'requester' | 'full' | 'byId',
  ): Promise<Record<string, unknown> | null>;

  abstract findUserMyCashbackById(id: string): Promise<{
    _id?: Types.ObjectId;
    email?: string;
    phoneNumber?: string;
    firstName?: string;
    lastName?: string;
  } | null>;

  abstract refuseIfMemberMerged(userId: string): Promise<void>;

  abstract findQualifyingGoGoPassMembership(
    userId: string,
    now: Date,
    filter: Record<string, unknown>,
    tx?: unknown,
  ): Promise<Record<string, unknown> | null>;

  abstract findGoGoPassBenefitRedemptionSlots(
    userId: string,
    benefitKey: string,
    periodStart: Date,
    tx?: unknown,
  ): Promise<number[]>;

  abstract findWithdrawFeeCouponByCode(
    code: string,
    tx?: unknown,
  ): Promise<WithdrawFeeCouponDocument | null>;

  abstract countWithdrawFeeCouponRedemptions(
    couponId: Types.ObjectId | string,
    userId: string,
    tx?: unknown,
  ): Promise<number>;

  abstract consumeWithdrawFeeCoupon(
    couponId: Types.ObjectId | string,
    unlimitedQuantity: boolean,
    tx: unknown,
  ): Promise<boolean>;

  abstract createWithdrawFeeCouponRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void>;

  abstract createGoGoPassBenefitRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void>;

  abstract runSerializedWithdraw<T>(
    userId: string,
    work: (tx: unknown, lockedUser: Record<string, unknown>) => Promise<T>,
  ): Promise<T>;

  abstract isClosureDeletionStillPending(
    userId: string,
    tx: unknown,
  ): Promise<boolean>;

  /**
   * #3113 Call 4: true inside `runSerializedWithdraw` when `userId` already
   * holds any account-closure payout (under `baseKey` or `${baseKey}:*`) whose
   * canonical status is not released (`rejected` | `returned`). Fails closed on
   * missing/unknown status.
   */
  abstract hasBlockingAccountClosurePayout(
    userId: string,
    baseKey: string,
    tx: unknown,
  ): Promise<boolean>;

  abstract rejectAccountClosurePayoutOnCancel(
    userId: string,
    source: AccountClosurePayoutCancelSource,
  ): Promise<AccountClosurePayoutCancelOutcome>;

  abstract findSpentWithdrawCommand(
    userId: string,
    command: WithdrawCommandSelector,
  ): Promise<WithdrawDocument | null>;

  abstract findWithdrawById(
    withdrawId: string,
  ): Promise<WithdrawDocument | null>;

  abstract findWithdrawDetail(
    withdrawId: string,
    requesterId?: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findWithdrawByIdempotencyKey(
    userId: string,
    command: WithdrawCommandSelector,
    tx?: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract findActiveWithdrawAuthorization(
    userId: string,
    states?: readonly string[],
    tx?: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract findUserReservedWithdrawals(
    userId: string,
    options?: { conversionIdsNonEmpty?: boolean },
  ): Promise<WithdrawDocument[]>;

  abstract hasReservedWithdrawForConversionIds(
    userId: string,
    conversionIds: readonly number[],
    tx: unknown,
  ): Promise<boolean>;

  abstract findExpiredSignatureReservations(
    userId: string,
    cutoff: Date,
  ): Promise<WithdrawDocument[]>;

  abstract casUpdateSignatureReservationOutcome(
    params: {
      withdrawId: unknown;
      userId: string;
      method: string;
      cutoff: Date;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<void>;

  abstract findWithdrawByTxHash(
    txHash: string,
    excludeWithdrawId?: unknown,
    tx?: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract createWithdrawRecord(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<WithdrawDocument>;

  abstract promoteActiveAuthorization(
    params: {
      withdrawId: unknown;
      userId: string;
      expectedState: unknown;
      set: Record<string, unknown>;
      unsetKeys: readonly string[];
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract stampMyCashbackCompanionAmount(
    parentId: Types.ObjectId | string,
    companionAmount: number,
    tx: unknown,
  ): Promise<number>;

  abstract findLiveCompanions(
    parentId: Types.ObjectId | string,
    tx?: unknown,
  ): Promise<DualPayoutCompanionRow[]>;

  abstract settleLiveCompanions(
    parentId: Types.ObjectId | string,
    previousStatus: string,
    nextStatus: string,
    tx: unknown,
  ): Promise<number>;

  abstract markChainRecordConfirmed(
    withdrawId: unknown,
    idempotencyKey: string,
    confirmedHash?: string,
  ): Promise<WithdrawDocument | null>;

  abstract markChainRecordFailedWithExternalEvidence(
    withdrawId: unknown,
    txHash: string,
    systemFlagSet: Record<string, unknown>,
  ): Promise<void>;

  abstract rollbackUnconfirmedChainRecord(params: {
    withdrawId: unknown;
    benefitKey: string;
  }): Promise<{
    rolledBack: boolean;
    rejectedRecord: Record<string, unknown> | null;
  }>;

  abstract touchPendingChainRecord(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    set: Record<string, unknown>;
  }): Promise<WithdrawDocument | null>;

  abstract claimChainRecordProcessing(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    chainId: number;
    leaseOwner: string;
    leaseUntil: Date;
  }): Promise<WithdrawDocument | null>;

  abstract markChainRecordBroadcast(params: {
    withdrawId: unknown;
    leaseOwner: string;
    chainId: number;
    broadcastHash: string;
    broadcastAt: Date;
  }): Promise<WithdrawDocument | null>;

  abstract markChainRecordEvidenced(params: {
    withdrawId: unknown;
    hashRecord: string;
    confirmedAt: Date;
  }): Promise<WithdrawDocument | null>;

  abstract casMarkWithdrawPaid(
    params: {
      withdrawId: Types.ObjectId | string;
      userId: unknown;
      chain: unknown;
      currency: unknown;
      amountNet: unknown;
      address: unknown;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract casApproveWithdrawRequest(
    params: {
      withdrawId: Types.ObjectId | string;
      userId: unknown;
      payoutTxHash: string;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null>;

  abstract recordAdminActivityInTx(
    entry: AppendActivityInput,
    tx: unknown,
  ): Promise<void>;

  abstract findUserWithdrawList(userId: string): Promise<WithdrawDocument[]>;

  abstract findUserWalletAdjustments(
    userId: string,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findUserWithdrawMethods(
    userId: string,
    sortByDefault?: boolean,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findWithdrawableUserConversions(
    userId: string,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionDocument[]>;

  abstract aggregateUserConversionsForLedger(params: {
    userId: string;
    feeSystemPercent: number;
    feeMaxCap: unknown;
    maxCapEnforceFrom: Date | null;
    adminRewardRows?: boolean;
    memberStatusWords?: boolean;
    adminPaidOnlyFrom: Date | null;
    paidOnlyFrom: Date | null;
  }): Promise<Array<Record<string, unknown>>>;

  abstract findWithdrawHistoryPage(params: {
    userId: string;
    search?: string;
    skip: number;
    limit: number;
  }): Promise<{
    data: Array<Record<string, unknown>>;
    total: number;
    pending: number;
    approved: number;
    rejected: number;
  }>;

  abstract findUnfixedReturnedTransfers(
    userId: string,
    options?: { selectOnlyAccountFields?: boolean },
    tx?: unknown,
  ): Promise<Array<Record<string, unknown>>>;

  abstract markReturnedTransfersFixed(
    userId: string,
    fixedIds: readonly string[],
  ): Promise<void>;

  abstract findWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract createWithdrawMethod(input: {
    userId: string;
    account_no: string;
    account_name: string;
    bank_name: string;
    bank_code: string;
    is_default?: boolean;
  }): Promise<unknown>;

  abstract deleteWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<unknown | null>;

  abstract updateWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
    patch: Record<string, unknown>,
  ): Promise<unknown | null>;

  abstract correctPayoutDetailsInTx(params: {
    userId: string;
    accountNumber: string;
    accountName: string;
    bankName: string;
    bankCode?: string;
    methodId?: string;
  }): Promise<{
    updatedIds: string[];
    returnedFixedIds: string[];
    methodUpdated: boolean;
  }>;

  abstract findDueLegacyRankQuestCandidate(
    now: Date,
  ): Promise<Record<string, unknown> | null>;

  abstract findLegacyRewardManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null>;

  abstract upsertLegacyRankConversion(params: {
    payoutKey: string;
    data: Record<string, unknown>;
    expected: {
      questId: string;
      userId: string;
      rank: number;
      amount: number;
      currency: string;
    };
  }): Promise<void>;

  abstract completeLegacyRankQuestAndManifest(params: {
    manifestKey: string;
    manifestHash: string;
    questConfigChecksum: string;
    questId: unknown;
  }): Promise<boolean>;

  abstract replaceQuestRewardList(list: unknown[]): Promise<unknown>;

  abstract recordConversionRewardRefusal(input: {
    error: unknown;
    key: string | undefined;
    user: unknown;
    actor: AdminActor;
    source: 'single';
  }): Promise<void>;

  abstract writeConversionRewardAsConversion(params: {
    idempotencyKey: string;
    userId: string;
    data: Record<string, unknown>;
    expected: {
      effectHash: string;
      providerConversionId: string;
      userId: string;
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
      actorId: string;
    };
    actor: AdminActor;
    command: {
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
    };
    idempotencyEffectHash: string;
    payload: RequestCreateConversionReward;
    questRank?: {
      questId: string;
      rank: number;
      payoutKey: string;
      reason: string;
    };
  }): Promise<Record<string, unknown>>;

  abstract grantRewardRecord(params: {
    payload: RequestCreateConversionReward;
    userId: string;
    idempotencyKey: string;
    actor: AdminActor;
    expected: {
      effectHash: string;
      providerConversionId: string;
      userId: string;
      rewardType: string;
      rewardAmount: number;
      rewardCurrency: string;
      actorId: string;
    };
    command: {
      rewardAmount: number;
      rewardCurrency: string;
    };
    fields: {
      reward_kind: RewardKind;
      reason: string;
      reference?: string;
    };
    notForOrder: boolean;
    amount: number;
  }): Promise<Record<string, unknown>>;

  abstract findQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findExistingQuestRankPrizeConversion(params: {
    payoutKey: string;
    questId: string;
    rank: number;
    userId: string;
  }): Promise<Record<string, unknown> | null>;
}
