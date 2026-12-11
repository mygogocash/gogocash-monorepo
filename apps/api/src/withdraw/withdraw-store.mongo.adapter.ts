import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
  type Provider,
} from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import {
  isValidObjectId,
  type ClientSession,
  type Connection,
  type Model,
  Types,
} from 'mongoose';
import type { Pool } from 'pg';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from 'src/admin/activity/admin-activity.service';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { assertNotOwnMemberCredit } from 'src/admin/two-person-approval';
import { assertRewardWithinCap } from 'src/admin/rewards/reward-cap';
import {
  assertRewardKeyOpen,
  recordRewardKeyRefusal,
} from 'src/admin/rewards/reward-key-release';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  compensationNotForOrderOffRefusal,
  readCompensationNotForOrder,
  sendsNotForOrderMark,
} from 'src/admin/rewards/compensation-order';
import type { RewardKind } from 'src/admin/rewards/reward-record';

function isCompensationRewardKind(value: unknown): boolean {
  return (
    typeof value === 'string' && value.trim().toLowerCase() === 'compensation'
  );
}
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
  MEMBER_CREDIT_STATE_PROJECTION,
} from 'src/admin/wallets/frozen-wallet-refusal';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from 'src/admin/wallets/wallet-adjustment-command';
import { adminPaidOnlyFactsProjection } from 'src/common/awaiting-partner-payment';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  mongoEq,
  mongoFilter,
  mongoSetUpdate,
  requireObjectId,
} from 'src/common/mongo-query';
import { adminPartnerReversalProjection } from 'src/common/partner-reversal';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { questPayoutDueAt } from 'src/point/quest-payout-schedule';
import { questRankPayoutFilter } from 'src/tasks/legacy-reward-identity';
import type { LegacyRewardManifest } from 'src/tasks/legacy-reward-manifest';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import {
  mergedKeyOwners,
  NOT_MERGED,
  refuseIfMerged,
} from 'src/user/merged-account-lock';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';

import { closurePayoutKeyMongoMatch } from './account-closure-payout';
import {
  rejectPendingAccountClosurePayout,
  type AccountClosurePayoutCancelOutcome,
  type AccountClosurePayoutCancelSource,
} from './account-closure-payout-cancel';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutPort } from './account-closure-payout.port';
import { buildConversionOfferLookupVariables } from './conversion-offer-identity.util';
import { buildConversionPayoutStages } from './conversion-payout-stages';
import {
  buildUserConversionScopeFilter,
  buildWithdrawableUserConversionsFilter,
} from './conversion-user-id.util';
import {
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from './member-conversion-status';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
  type PayoutDualWriteDb,
} from './payout-record-dual-write';
import {
  Conversion,
  type ConversionDocument,
} from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  type WithdrawFeeCouponDocument,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, type WithdrawDocument } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { WithdrawBlockedError } from './withdraw-analytics';
import {
  isSelfVoidedWithdraw,
  liveCompanionMongoFilter,
  notSelfVoidedMongoFilter,
  selfVoidedWithdrawConflict,
  type DualPayoutCompanionRow,
} from './withdraw-dual-payout';
import {
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  type PayoutAccountRef,
  planSavedMethodCorrection,
  unfixedReturnedCompanionsFilter,
  unfixedReturnedTransferFilter,
  withdrawRowAccount,
  writtenAccountNumber,
} from './withdraw-returned';
import { payoutCorrectionSatisfiedBy } from './payout-detail-correction';
import { withdrawSlaPauseFields } from './withdraw-sla-clock';
import {
  AWAITING_PAYOUT_DETAILS,
  isReleasedWithdrawStatus,
  reservedWithdrawStatusMongoMatch,
  settledWithdrawStatusMongoMatch,
  WITHDRAW_RELEASED_STATUSES,
  WITHDRAW_RETURNED,
} from './withdraw-status';
import {
  assertLegacyRankPayoutWinnerMatch,
  assertRewardCommandWinner,
  type WithdrawCommandSelector,
  WithdrawStorePort,
  withdrawMethodDuplicateConflict,
} from './withdraw-store.port';
import { PostgresWithdrawStoreAdapter } from './withdraw-store.postgres.adapter';

const COMPENSATION_FROM_MEMBER_WALLET_MESSAGE =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. Nothing was credited.";

function isMongoDuplicateKeyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 11000
  );
}

@Injectable()
export class MongoWithdrawStoreAdapter extends WithdrawStorePort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(RewardList.name)
    private readonly rewardListModel: Model<RewardList>,
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>,
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly gogopassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    @Optional()
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @Optional()
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
    @Optional()
    private readonly accountClosurePayouts?: AccountClosurePayoutPort,
    @Optional()
    private readonly transactions?: TransactionPort,
  ) {
    super();
  }

  async findFeeRate(): Promise<FeeRate | null> {
    return (await this.feeRateModel.findOne().exec()) as FeeRate | null;
  }

  async findUserById(
    userId: string,
    projection?: 'market' | 'requester' | 'full' | 'byId',
  ): Promise<Record<string, unknown> | null> {
    if (projection === 'market') {
      return (await this.userModel
        .findById(userId, { market: 1 })
        .lean()) as unknown as Record<string, unknown> | null;
    }
    if (projection === 'requester') {
      return (await this.userModel
        .findById(userId, { market: 1, email: 1 })
        .lean()) as unknown as Record<string, unknown> | null;
    }
    if (projection === 'byId' || typeof this.userModel.findOne !== 'function') {
      return (await this.userModel.findById(userId)) as unknown as Record<
        string,
        unknown
      > | null;
    }
    return (await this.userModel.findOne({
      _id: new Types.ObjectId(userId),
    })) as unknown as Record<string, unknown> | null;
  }

  async findUserMyCashbackById(id: string) {
    return (await this.userMyCashbackModel.findById(id).lean()) as {
      _id?: Types.ObjectId;
      email?: string;
      phoneNumber?: string;
      firstName?: string;
      lastName?: string;
    } | null;
  }

  async refuseIfMemberMerged(userId: string): Promise<void> {
    await refuseIfMerged(this.userModel, new Types.ObjectId(userId));
  }

  async findQualifyingGoGoPassMembership(
    userId: string,
    _now: Date,
    filter: Record<string, unknown>,
    tx?: unknown,
  ): Promise<Record<string, unknown> | null> {
    const query = this.membershipModel.findOne({
      user_id: new Types.ObjectId(userId),
      ...filter,
    });
    if (tx) query.session(tx as ClientSession);
    const membership = await query.exec();
    if (!membership) return null;
    return typeof (membership as { toObject?: () => unknown }).toObject ===
      'function'
      ? ((membership as { toObject: () => unknown }).toObject() as Record<
          string,
          unknown
        >)
      : (membership as unknown as Record<string, unknown>);
  }

  async findGoGoPassBenefitRedemptionSlots(
    userId: string,
    benefitKey: string,
    periodStart: Date,
    tx?: unknown,
  ): Promise<number[]> {
    const query = this.gogopassBenefitRedemptionModel.find({
      user_id: new Types.ObjectId(userId),
      benefit_key: benefitKey,
      period_start: periodStart,
    } as never);
    if (tx) query.session(tx as ClientSession);
    const rows = await query.exec();
    return rows.map((redemption) => redemption.slot);
  }

  async findWithdrawFeeCouponByCode(
    code: string,
    tx?: unknown,
  ): Promise<WithdrawFeeCouponDocument | null> {
    const query = this.withdrawFeeCouponModel.findOne({ code });
    if (tx) query.session(tx as ClientSession);
    return (await query.exec()) as WithdrawFeeCouponDocument | null;
  }

  async countWithdrawFeeCouponRedemptions(
    couponId: Types.ObjectId | string,
    userId: string,
    tx?: unknown,
  ): Promise<number> {
    const query = this.withdrawFeeCouponRedemptionModel.countDocuments({
      coupon_id:
        couponId instanceof Types.ObjectId
          ? couponId
          : new Types.ObjectId(String(couponId)),
      user_id: new Types.ObjectId(userId),
    });
    if (tx) query.session(tx as ClientSession);
    return query.exec();
  }

  async consumeWithdrawFeeCoupon(
    couponId: Types.ObjectId | string,
    unlimitedQuantity: boolean,
    tx: unknown,
  ): Promise<boolean> {
    const id =
      couponId instanceof Types.ObjectId
        ? couponId
        : new Types.ObjectId(String(couponId));
    const filter = unlimitedQuantity
      ? { _id: id, disabled: { $ne: true } }
      : {
          _id: id,
          disabled: { $ne: true },
          $expr: {
            $lt: ['$quantity_used', { $ifNull: ['$quantity', 0] }],
          },
        };
    const updated = await this.withdrawFeeCouponModel
      .findOneAndUpdate(
        filter,
        { $inc: { quantity_used: 1 } },
        { returnDocument: 'after', session: tx as ClientSession },
      )
      .exec();
    return Boolean(updated);
  }

  async createWithdrawFeeCouponRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void> {
    await this.withdrawFeeCouponRedemptionModel.create([doc], {
      session: tx as ClientSession,
    });
  }

  async createGoGoPassBenefitRedemption(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<void> {
    await this.gogopassBenefitRedemptionModel.create([doc], {
      session: tx as ClientSession,
    });
  }

  async runSerializedWithdraw<T>(
    userId: string,
    work: (tx: unknown, lockedUser: Record<string, unknown>) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        const userObjectId = new Types.ObjectId(userId);
        const user = await this.userModel.findOneAndUpdate(
          { _id: userObjectId, wallet_frozen: { $ne: true }, ...NOT_MERGED },
          { $inc: { withdraw_lock_seq: 1 } },
          { session },
        );
        if (!user) {
          await refuseIfMerged(this.userModel, userObjectId, session);
          const existing = await this.userModel.findOne(
            { _id: userObjectId },
            { _id: 1, wallet_frozen: 1 },
            { session },
          );
          if (existing) {
            throw new WithdrawBlockedError(
              'wallet_frozen',
              undefined,
              'Your wallet is frozen. Contact support before withdrawing.',
              403,
            );
          }
          throw new UnauthorizedException({ message: 'User not found' });
        }
        result = await work(
          session,
          user as unknown as Record<string, unknown>,
        );
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  async isClosureDeletionStillPending(
    userId: string,
    tx: unknown,
  ): Promise<boolean> {
    const member = (await this.userModel.findOne(
      { _id: new Types.ObjectId(userId) },
      { deletion_requested_at: 1 },
      { session: tx as ClientSession },
    )) as { deletion_requested_at?: unknown } | null;
    return member?.deletion_requested_at instanceof Date;
  }

  async hasBlockingAccountClosurePayout(
    userId: string,
    baseKey: string,
    tx: unknown,
  ): Promise<boolean> {
    const ownerId = new Types.ObjectId(userId);
    const query = this.withdrawModel.find(
      {
        user_id: ownerId,
        ...closurePayoutKeyMongoMatch(baseKey),
      },
      { _id: 1, status: 1 },
    );
    if (tx) query.session(tx as ClientSession);
    const rows = (await query.lean()) as Array<{
      _id?: unknown;
      status?: unknown;
    }>;
    // No limit on released attempts (#3113 founder decision 1C,
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302):
    // only a live or settled closure payout, or a live companion half, blocks.
    if (rows.some((row) => !isReleasedWithdrawStatus(row.status))) {
      return true;
    }
    const parentIds = rows
      .map((row) => row._id)
      .filter((id): id is Types.ObjectId => id instanceof Types.ObjectId);
    if (parentIds.length === 0) return false;
    const companionQuery = this.withdrawModel.find(
      {
        user_id: ownerId,
        parent_withdraw_id: { $in: parentIds },
        mycashback_voided_at: null,
      },
      { _id: 1, status: 1 },
    );
    if (tx) companionQuery.session(tx as ClientSession);
    const liveCompanions = (await companionQuery.lean()) as Array<{
      status?: unknown;
    }>;
    return liveCompanions.some((row) => !isReleasedWithdrawStatus(row.status));
  }

  rejectAccountClosurePayoutOnCancel(
    userId: string,
    source: AccountClosurePayoutCancelSource,
  ): Promise<AccountClosurePayoutCancelOutcome> {
    return rejectPendingAccountClosurePayout(
      {
        store:
          this.accountClosurePayouts ??
          new MongoAccountClosurePayoutAdapter(
            this.userModel,
            this.withdrawModel,
            this.withdrawMethodModel,
          ),
        transactions:
          this.transactions ?? new MongoTransactionAdapter(this.connection),
        adminActivity: this.adminActivity,
        goGoPassBenefitRedemptionModel: this.gogopassBenefitRedemptionModel,
        withdrawFeeCouponRedemptionModel: this.withdrawFeeCouponRedemptionModel,
        withdrawFeeCouponModel: this.withdrawFeeCouponModel,
      },
      userId,
      source,
    );
  }

  private mongoExactCommandFilter(
    command: WithdrawCommandSelector,
  ): Record<string, unknown> {
    if (typeof command === 'string') {
      return { idempotency_key: command };
    }
    return {
      idempotency_key: /^legacy:/,
      idempotency_effect_hash: command.legacyEffectHash,
      status: { $nin: [...WITHDRAW_RELEASED_STATUSES] },
      createdAt: { $gte: command.since },
    };
  }

  private mongoCommandFilter(
    command: WithdrawCommandSelector,
  ): Record<string, unknown> {
    if (typeof command === 'string') {
      return { idempotency_key: { $eq: command, $type: 'string' } };
    }
    return {
      idempotency_key: /^legacy:/,
      idempotency_effect_hash: command.legacyEffectHash,
      status: { $nin: [...WITHDRAW_RELEASED_STATUSES] },
      createdAt: { $gte: command.since },
    };
  }

  async findSpentWithdrawCommand(
    userId: string,
    command: WithdrawCommandSelector,
  ): Promise<WithdrawDocument | null> {
    const memberId = new Types.ObjectId(userId);
    const cmdFilter = this.mongoCommandFilter(command);
    const own = await this.withdrawModel
      .findOne({ ...cmdFilter, user_id: memberId })
      .exec();
    if (own) return own as WithdrawDocument;
    const owners = await mergedKeyOwners(this.userModel, memberId);
    if (!owners || owners.length < 2) return null;
    return (await this.withdrawModel
      .findOne({ ...cmdFilter, user_id: { $in: owners } })
      .exec()) as WithdrawDocument | null;
  }

  async findWithdrawById(withdrawId: string): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findById(
      new Types.ObjectId(withdrawId),
    )) as WithdrawDocument | null;
  }

  async findWithdrawDetail(
    withdrawId: string,
    requesterId?: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.withdrawModel
      .findOne({
        _id: new Types.ObjectId(withdrawId),
        ...(requesterId ? { user_id: new Types.ObjectId(requesterId) } : {}),
      })
      .populate('user_id', 'email mobile')
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async findWithdrawByIdempotencyKey(
    userId: string,
    command: WithdrawCommandSelector,
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const query = this.withdrawModel.findOne({
      user_id: new Types.ObjectId(userId),
      ...this.mongoExactCommandFilter(command),
    });
    if (tx) query.session(tx as ClientSession);
    return (await query.exec()) as WithdrawDocument | null;
  }

  async findActiveWithdrawAuthorization(
    userId: string,
    states?: readonly string[],
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const filter: Record<string, unknown> = {
      user_id: new Types.ObjectId(userId),
      authorization_slot_active: true,
      ...(states
        ? {
            authorization_state: { $in: [...states] },
            status: 'pending',
          }
        : {}),
    };
    const query = this.withdrawModel.findOne(filter);
    if (tx) query.session(tx as ClientSession);
    return (await query.exec()) as WithdrawDocument | null;
  }

  async findUserReservedWithdrawals(
    userId: string,
    options?: { conversionIdsNonEmpty?: boolean },
  ): Promise<WithdrawDocument[]> {
    const filter: Record<string, unknown> = {
      user_id: new Types.ObjectId(userId),
      status: reservedWithdrawStatusMongoMatch(),
      ...(options?.conversionIdsNonEmpty ? { conversion_id: { $ne: [] } } : {}),
    };
    let query = this.withdrawModel.find(filter) as unknown as
      | {
          select?: (proj: unknown) => unknown;
          lean?: () => Promise<WithdrawDocument[]>;
        }
      | Promise<WithdrawDocument[]>;
    if (
      options?.conversionIdsNonEmpty &&
      query &&
      typeof (query as { select?: unknown }).select === 'function'
    ) {
      query = (query as { select: (proj: unknown) => typeof query }).select({
        conversion_id: 1,
      });
    }
    if (query && typeof (query as { lean?: unknown }).lean === 'function') {
      return (await (
        query as { lean: () => Promise<WithdrawDocument[]> }
      ).lean()) as WithdrawDocument[];
    }
    return (await query) as WithdrawDocument[];
  }

  async hasReservedWithdrawForConversionIds(
    userId: string,
    conversionIds: readonly number[],
    tx: unknown,
  ): Promise<boolean> {
    const reserved = await this.withdrawModel
      .findOne({
        user_id: new Types.ObjectId(userId),
        status: reservedWithdrawStatusMongoMatch(),
        conversion_id: { $in: [...conversionIds] },
      })
      .session(tx as ClientSession)
      .exec();
    return Boolean(reserved);
  }

  async findExpiredSignatureReservations(
    userId: string,
    cutoff: Date,
  ): Promise<WithdrawDocument[]> {
    return (await this.withdrawModel
      .find({
        user_id: new Types.ObjectId(userId),
        method: 'on_chain_signature',
        status: 'pending',
        authorization_expires_at: { $lte: cutoff },
      })
      .lean()) as WithdrawDocument[];
  }

  async casUpdateSignatureReservationOutcome(
    params: {
      withdrawId: unknown;
      userId: string;
      method: string;
      cutoff: Date;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<void> {
    await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        user_id: new Types.ObjectId(params.userId),
        method: params.method,
        status: 'pending',
        authorization_slot_active: true,
        authorization_expires_at: { $lte: params.cutoff },
      },
      { $set: params.set },
      { session: tx as ClientSession },
    );
  }

  async findWithdrawByTxHash(
    txHash: string,
    excludeWithdrawId?: unknown,
    tx?: unknown,
  ): Promise<WithdrawDocument | null> {
    const escaped = escapeRegexLiteral(txHash);
    const filter: Record<string, unknown> = {
      ...(excludeWithdrawId ? { _id: { $ne: excludeWithdrawId } } : {}),
      tx_hash: { $regex: `^${escaped}$`, $options: 'i' },
    };
    const query = this.withdrawModel.findOne(filter);
    if (tx) query.session(tx as ClientSession);
    return (await query.exec()) as WithdrawDocument | null;
  }

  async createWithdrawRecord(
    doc: Record<string, unknown>,
    tx: unknown,
  ): Promise<WithdrawDocument> {
    try {
      const [created] = await this.withdrawModel.create([doc], {
        session: tx as ClientSession,
      });
      return created as WithdrawDocument;
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async promoteActiveAuthorization(
    params: {
      withdrawId: unknown;
      userId: string;
      expectedState: unknown;
      set: Record<string, unknown>;
      unsetKeys: readonly string[];
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null> {
    const unset: Record<string, 1> = {};
    for (const k of params.unsetKeys) unset[k] = 1;
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        user_id: new Types.ObjectId(params.userId),
        authorization_slot_active: true,
        authorization_state: params.expectedState,
        status: 'pending',
      },
      {
        $set: params.set,
        ...(params.unsetKeys.length ? { $unset: unset } : {}),
      },
      { returnDocument: 'after', session: tx as ClientSession },
    )) as WithdrawDocument | null;
  }

  async stampMyCashbackCompanionAmount(
    parentId: Types.ObjectId | string,
    companionAmount: number,
    tx: unknown,
  ): Promise<number> {
    const idFilter = isValidObjectId(String(parentId))
      ? new Types.ObjectId(String(parentId))
      : parentId;
    const stamped = await this.withdrawModel.updateOne(
      { _id: idFilter },
      { $set: { mycashback_companion_amount: companionAmount } },
      { session: tx as ClientSession },
    );
    return Number(stamped.matchedCount ?? 0);
  }

  async findLiveCompanions(
    parentId: Types.ObjectId | string,
    tx?: unknown,
  ): Promise<DualPayoutCompanionRow[]> {
    const idFilter = isValidObjectId(String(parentId))
      ? new Types.ObjectId(String(parentId))
      : parentId;
    const query = this.withdrawModel.find(
      liveCompanionMongoFilter(idFilter as Types.ObjectId),
    );
    if (tx) query.session(tx as ClientSession);
    return (await query.lean()) as DualPayoutCompanionRow[];
  }

  async settleLiveCompanions(
    parentId: Types.ObjectId | string,
    previousStatus: string,
    nextStatus: string,
    tx: unknown,
  ): Promise<number> {
    const idFilter = isValidObjectId(String(parentId))
      ? new Types.ObjectId(String(parentId))
      : parentId;
    const updated = await this.withdrawModel.updateMany(
      {
        ...liveCompanionMongoFilter(idFilter as Types.ObjectId),
        status: previousStatus,
      },
      { $set: { status: nextStatus } },
      { session: tx as ClientSession },
    );
    return Number(updated.matchedCount ?? updated.modifiedCount ?? 0);
  }

  async markChainRecordConfirmed(
    withdrawId: unknown,
    idempotencyKey: string,
    confirmedHash?: string,
  ): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: withdrawId,
        status: 'pending',
        idempotency_key: idempotencyKey,
        chain_record_state: { $ne: 'failed' },
      },
      {
        $set: {
          ...(confirmedHash ? { tx_hash_record: confirmedHash } : {}),
          chain_record_state: 'recorded',
          chain_record_confirmed_at: new Date(),
        },
        $unset: {
          chain_record_lease_until: 1,
          chain_record_lease_owner: 1,
        },
      },
      { returnDocument: 'after' },
    )) as WithdrawDocument | null;
  }

  async markChainRecordFailedWithExternalEvidence(
    withdrawId: unknown,
    txHash: string,
    systemFlagSet: Record<string, unknown>,
  ): Promise<void> {
    await this.withdrawModel.findOneAndUpdate(
      {
        _id: withdrawId,
        status: 'pending',
        tx_hash: txHash,
        chain_record_state: { $in: ['processing', 'broadcast'] },
      },
      {
        $set: {
          chain_record_state: 'failed',
          ...systemFlagSet,
        },
        $unset: {
          chain_record_lease_until: 1,
          chain_record_lease_owner: 1,
        },
      },
      { returnDocument: 'after' },
    );
  }

  async rollbackUnconfirmedChainRecord(params: {
    withdrawId: unknown;
    benefitKey: string;
  }): Promise<{
    rolledBack: boolean;
    rejectedRecord: Record<string, unknown> | null;
  }> {
    const rollbackSession = await this.connection.startSession();
    let rolledBack = false;
    let rejectedRecord: Record<string, unknown> | null = null;
    try {
      await rollbackSession.withTransaction(async () => {
        const primary = await this.withdrawModel.findOneAndUpdate(
          {
            _id: params.withdrawId,
            status: 'pending',
            tx_hash_record: { $in: ['', null] },
            chain_record_state: { $in: ['processing', 'broadcast'] },
          },
          {
            $set: {
              status: 'rejected',
              chain_record_state: 'failed',
              flag_reason: 'on_chain_record_failed',
            },
            $unset: {
              chain_record_lease_until: 1,
              chain_record_lease_owner: 1,
            },
          },
          { returnDocument: 'after', session: rollbackSession },
        );
        if (!primary) return;
        await this.withdrawModel.updateMany(
          { parent_withdraw_id: params.withdrawId, status: 'pending' },
          {
            $set: {
              status: 'rejected',
              flag_reason: 'on_chain_record_failed',
            },
          },
          { session: rollbackSession },
        );
        const releasedGoGoPassBenefit =
          await this.gogopassBenefitRedemptionModel.findOneAndDelete(
            {
              benefit_key: params.benefitKey,
              withdraw_id: params.withdrawId,
            } as never,
            { session: rollbackSession },
          );
        if (releasedGoGoPassBenefit) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'system',
              actor_id: 'withdraw-chain-rollback',
              actor_label: 'withdraw-chain-rollback',
              action: 'withdraw.gogopass_benefit.released',
              entity_type: 'gogopass_benefit_redemption',
              entity_id: String(
                (releasedGoGoPassBenefit as { _id?: unknown })._id ??
                  params.withdrawId,
              ),
              summary:
                'Released GoGoPass benefit after definitive chain-record failure',
              metadata: {
                benefit_key: params.benefitKey,
                reason: 'on_chain_record_failed',
                withdraw_id: String(params.withdrawId),
              },
            },
            rollbackSession,
          );
        }
        rolledBack = true;
        rejectedRecord = primary as unknown as Record<string, unknown>;
      });
    } finally {
      await rollbackSession.endSession();
    }
    return { rolledBack, rejectedRecord };
  }

  async touchPendingChainRecord(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    set: Record<string, unknown>;
  }): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        status: 'pending',
        idempotency_key: params.idempotencyKey,
        chain_record_state: { $in: ['processing', 'broadcast'] },
      },
      { $set: params.set },
      { returnDocument: 'after' },
    )) as WithdrawDocument | null;
  }

  async claimChainRecordProcessing(params: {
    withdrawId: unknown;
    idempotencyKey: string;
    chainId: number;
    leaseOwner: string;
    leaseUntil: Date;
  }): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        status: 'pending',
        idempotency_key: params.idempotencyKey,
        chain_record_state: 'reserved',
      },
      {
        $set: {
          chain_record_state: 'processing',
          chain_record_chain_id: params.chainId,
          chain_record_lease_owner: params.leaseOwner,
          chain_record_lease_until: params.leaseUntil,
        },
        $inc: { chain_record_attempts: 1 },
      },
      { returnDocument: 'after' },
    )) as WithdrawDocument | null;
  }

  async markChainRecordBroadcast(params: {
    withdrawId: unknown;
    leaseOwner: string;
    chainId: number;
    broadcastHash: string;
    broadcastAt: Date;
  }): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        status: 'pending',
        chain_record_state: 'processing',
        chain_record_lease_owner: params.leaseOwner,
      },
      {
        $set: {
          chain_record_state: 'broadcast',
          chain_record_chain_id: params.chainId,
          chain_record_broadcast_hash: params.broadcastHash,
          chain_record_broadcast_at: params.broadcastAt,
        },
        $unset: {
          chain_record_lease_until: 1,
          chain_record_lease_owner: 1,
        },
      },
      { returnDocument: 'after' },
    )) as WithdrawDocument | null;
  }

  async markChainRecordEvidenced(params: {
    withdrawId: unknown;
    hashRecord: string;
    confirmedAt: Date;
  }): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: params.withdrawId,
        status: 'pending',
        tx_hash_record: { $in: ['', null] },
        chain_record_state: { $in: ['processing', 'broadcast'] },
      },
      {
        $set: {
          tx_hash_record: params.hashRecord,
          chain_record_state: 'recorded',
          chain_record_confirmed_at: params.confirmedAt,
        },
        $unset: {
          chain_record_lease_until: 1,
          chain_record_lease_owner: 1,
        },
      },
      { returnDocument: 'after' },
    )) as WithdrawDocument | null;
  }

  async casMarkWithdrawPaid(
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
  ): Promise<WithdrawDocument | null> {
    try {
      return (await this.withdrawModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(String(params.withdrawId)),
          user_id: params.userId,
          status: 'pending',
          withdraw_mode: 'manual',
          chain: params.chain,
          currency: params.currency,
          amount_net: params.amountNet,
          address: params.address,
          ...notSelfVoidedMongoFilter(),
        },
        { $set: params.set },
        { returnDocument: 'after', session: tx as ClientSession },
      )) as WithdrawDocument | null;
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        throw new HttpException(
          { message: 'This tx_hash is already recorded on another withdrawal' },
          409,
        );
      }
      throw err;
    }
  }

  async casApproveWithdrawRequest(
    params: {
      withdrawId: Types.ObjectId | string;
      userId: unknown;
      payoutTxHash: string;
      set: Record<string, unknown>;
    },
    tx: unknown,
  ): Promise<WithdrawDocument | null> {
    return (await this.withdrawModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(String(params.withdrawId)),
        user_id: params.userId,
        status: 'pending',
        withdraw_mode: { $ne: 'manual' },
        tx_hash: params.payoutTxHash,
        ...notSelfVoidedMongoFilter(),
      },
      { $set: params.set },
      { returnDocument: 'after', session: tx as ClientSession },
    )) as WithdrawDocument | null;
  }

  async recordAdminActivityInTx(
    entry: AppendActivityInput,
    tx: unknown,
  ): Promise<void> {
    await this.adminActivity.appendRequired(entry, tx as ClientSession);
  }

  async findUserWithdrawList(userId: string): Promise<WithdrawDocument[]> {
    return (await this.withdrawModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .lean()) as WithdrawDocument[];
  }

  async findUserWalletAdjustments(
    userId: string,
  ): Promise<Array<Record<string, unknown>>> {
    return (await this.walletAdjustmentModel
      .find({ user_id: new Types.ObjectId(userId) })
      .lean()) as unknown as Array<Record<string, unknown>>;
  }

  async findUserWithdrawMethods(
    userId: string,
    sortByDefault?: boolean,
  ): Promise<Array<Record<string, unknown>>> {
    const query = this.withdrawMethodModel.find({
      user_id: new Types.ObjectId(userId),
    });
    if (sortByDefault) {
      return (await query
        .sort({ is_default: -1, createdAt: -1 })
        .lean()) as unknown as Array<Record<string, unknown>>;
    }
    return (await query) as unknown as Array<Record<string, unknown>>;
  }

  async findWithdrawableUserConversions(
    userId: string,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionDocument[]> {
    return (await this.conversionModel
      .find(
        buildWithdrawableUserConversionsFilter(
          new Types.ObjectId(userId),
          paidOnlyFrom,
        ),
      )
      .lean()) as ConversionDocument[];
  }

  async aggregateUserConversionsForLedger(params: {
    userId: string;
    feeSystemPercent: number;
    feeMaxCap: unknown;
    maxCapEnforceFrom: Date | null;
    adminRewardRows?: boolean;
    memberStatusWords?: boolean;
    adminPaidOnlyFrom: Date | null;
    paidOnlyFrom: Date | null;
  }): Promise<Array<Record<string, unknown>>> {
    return (await this.conversionModel
      .aggregate([
        {
          $match: buildUserConversionScopeFilter(
            new Types.ObjectId(params.userId),
          ),
        },
        {
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        ...buildConversionPayoutStages({
          feeSystemPercent: params.feeSystemPercent,
          feeMaxCap: params.feeMaxCap as never,
          maxCapEnforceFrom: params.maxCapEnforceFrom as never,
        }),
        {
          $project: {
            conversion_id: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            aff_sub1: 1,
            aff_sub2: 1,
            aff_sub3: 1,
            aff_sub4: 1,
            aff_sub5: 1,
            affiliate_remarks: 1,
            rejection_reason_type: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            original_conversion_status: '$raw.original_conversion_status',
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            offer_name_display: {
              $ifNull: [
                '$offer.offer_name_display',
                { $ifNull: ['$offer.offer_name', null] },
              ],
            },
            offer_media: {
              logo_desktop: '$offer.logo_desktop',
              logo_mobile: '$offer.logo_mobile',
              logo_circle: '$offer.logo_circle',
              logo: '$offer.logo',
              banner: '$offer.banner',
              banner_mobile: '$offer.banner_mobile',
            },
            payout: 1,
            sale_amount: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            ...(params.adminPaidOnlyFrom ? adminPaidOnlyFactsProjection() : {}),
            ...(params.adminRewardRows ? adminPartnerReversalProjection() : {}),
            ...(params.memberStatusWords
              ? { member_hold: memberHoldFactsProjection() }
              : {}),
            ...(params.paidOnlyFrom
              ? { member_paid_only: memberPaidOnlyFactsProjection() }
              : {}),
          },
        },
        { $sort: { datetime_conversion: -1 } },
      ])
      .exec()) as Array<Record<string, unknown>>;
  }

  async findWithdrawHistoryPage(params: {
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
  }> {
    const ownerId = new Types.ObjectId(params.userId);
    const query: Record<string, unknown> = { user_id: ownerId };
    if (params.search) {
      const search = escapeRegexLiteral(params.search);
      query.$or = [
        { address: { $regex: search, $options: 'i' } },
        { account_name: { $regex: search, $options: 'i' } },
        { bank_name: { $regex: search, $options: 'i' } },
        { account_number: { $regex: search, $options: 'i' } },
      ];
    }
    const [data, total] = await Promise.all([
      this.withdrawModel
        .find(query)
        .skip(params.skip)
        .limit(params.limit)
        .sort({ createdAt: -1 })
        .lean(),
      this.withdrawModel.countDocuments(query),
    ]);
    const [pending, approved, rejected] = await Promise.all([
      this.withdrawModel.countDocuments({
        user_id: ownerId,
        status: 'pending',
      }),
      this.withdrawModel.countDocuments({
        user_id: ownerId,
        status: settledWithdrawStatusMongoMatch(),
      }),
      this.withdrawModel.countDocuments({
        user_id: ownerId,
        status: { $in: [...WITHDRAW_RELEASED_STATUSES] },
      }),
    ]);
    return {
      data: data as unknown as Array<Record<string, unknown>>,
      total,
      pending,
      approved,
      rejected,
    };
  }

  async findUnfixedReturnedTransfers(
    userId: string,
    options?: { selectOnlyAccountFields?: boolean },
    tx?: unknown,
  ): Promise<Array<Record<string, unknown>>> {
    const filter = unfixedReturnedTransferFilter(new Types.ObjectId(userId));
    const query = options?.selectOnlyAccountFields
      ? this.withdrawModel.find(filter, {
          account_number: 1,
          bank_name: 1,
          parent_withdraw_id: 1,
          return_fixed_at: 1,
          status: 1,
        })
      : this.withdrawModel.find(mongoFilter(filter));
    if (tx) query.session(tx as ClientSession);
    return (await query.exec()) as unknown as Array<Record<string, unknown>>;
  }

  async markReturnedTransfersFixed(
    userId: string,
    fixedIds: readonly string[],
  ): Promise<void> {
    const objectIds = fixedIds.map((id) => new Types.ObjectId(id));
    await this.withdrawModel.updateMany(
      mongoFilter({
        user_id: requireObjectId(userId, 'user id'),
        status: WITHDRAW_RETURNED,
        return_fixed_at: null,
        $or: [
          { _id: { $in: objectIds } },
          { parent_withdraw_id: { $in: objectIds } },
        ],
      }),
      mongoSetUpdate({ return_fixed_at: new Date() }),
    );
  }

  async findWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.withdrawMethodModel.findOne({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    })) as unknown as Record<string, unknown> | null;
  }

  async createWithdrawMethod(input: {
    userId: string;
    account_no: string;
    account_name: string;
    bank_name: string;
    bank_code: string;
    is_default?: boolean;
  }): Promise<unknown> {
    const ownerId = new Types.ObjectId(input.userId);
    const checkDup = await this.withdrawMethodModel.findOne({
      account_no: mongoEq(input.account_no),
      user_id: ownerId,
    });
    if (checkDup) {
      throw withdrawMethodDuplicateConflict();
    }
    try {
      return await this.withdrawMethodModel.create({
        account_no: input.account_no,
        account_name: input.account_name,
        bank_name: input.bank_name,
        bank_code: input.bank_code,
        is_default: input.is_default,
        user_id: ownerId,
      });
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
  }

  async deleteWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
  ): Promise<unknown | null> {
    return this.withdrawMethodModel.findOneAndDelete({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
  }

  async updateWithdrawMethodByIdAndOwner(
    id: string,
    userId: string,
    patch: Record<string, unknown>,
  ): Promise<unknown | null> {
    const ownerFilter = mongoFilter({
      _id: requireObjectId(id),
      user_id: requireObjectId(userId, 'user id'),
    });
    try {
      return await this.withdrawMethodModel.findOneAndUpdate(
        ownerFilter,
        mongoSetUpdate(patch),
        { returnDocument: 'after' },
      );
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
  }

  async correctPayoutDetailsInTx(params: {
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
  }> {
    const ownerId = requireObjectId(params.userId, 'user id');
    const methodObjectId = params.methodId
      ? requireObjectId(params.methodId, 'method id')
      : undefined;
    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      let outcome = {
        updatedIds: [] as string[],
        returnedFixedIds: [] as string[],
        methodUpdated: false,
      };
      await session.withTransaction(async () => {
        const held = await this.withdrawModel
          .find({
            user_id: ownerId,
            method: 'bank_transfer',
            status: AWAITING_PAYOUT_DETAILS,
          })
          .session(session)
          .exec();
        const rows = held.filter((row) => !isSelfVoidedWithdraw(row));
        const voidedHeld = held.length - rows.length;
        const targetAccounts: PayoutAccountRef[] = rows.map((row) =>
          withdrawRowAccount(row),
        );
        if (methodObjectId) {
          const namedMethod = await this.withdrawMethodModel
            .findOne(mongoFilter({ _id: methodObjectId, user_id: ownerId }))
            .session(session)
            .exec();
          if (!namedMethod) {
            throw new NotFoundException('Withdraw method not found');
          }
          targetAccounts.push({
            accountNumber: namedMethod.account_no,
            bankName: namedMethod.bank_name,
          });
        }
        const unfixedReturns = (
          await this.withdrawModel
            .find(unfixedReturnedTransferFilter(ownerId))
            .session(session)
            .exec()
        ).filter(isUnfixedReturnedParent);
        if (rows.length === 0 && !methodObjectId) {
          const returnedAccounts: PayoutAccountRef[] = [];
          for (const row of unfixedReturns) {
            const account = withdrawRowAccount(row);
            if (!payoutAccountKey(account.accountNumber)) continue;
            if (
              !returnedAccounts.some((known) =>
                isSamePayoutAccount(known, account),
              )
            ) {
              returnedAccounts.push(account);
            }
          }
          if (returnedAccounts.length > 1) {
            throw new ConflictException({
              statusCode: 409,
              code: 'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
              message:
                'Transfers to more than one of your bank accounts came back. Update each account from your saved payout methods.',
            });
          }
          targetAccounts.push(...returnedAccounts);
        }
        const returnedRows = unfixedReturns.filter((row) =>
          targetAccounts.some((account) =>
            isSamePayoutAccount(account, withdrawRowAccount(row)),
          ),
        );
        const submittedAccount = {
          accountNumber: params.accountNumber,
          bankName: params.bankName,
        };
        const returnedElsewhere = unfixedReturns.some(
          (row) =>
            !returnedRows.includes(row) &&
            isSamePayoutAccount(withdrawRowAccount(row), submittedAccount),
        );
        if (returnedElsewhere) {
          throw new ConflictException({
            statusCode: 409,
            code: 'PAYOUT_ACCOUNT_RETURNED',
            message:
              'Your bank returned the last transfer to this account. Update that account first, or use a different account.',
          });
        }
        if (!rows.length && !returnedRows.length) {
          if (voidedHeld > 0) {
            throw selfVoidedWithdrawConflict('member');
          }
          throw new NotFoundException(
            'No withdrawal is waiting for updated bank details.',
          );
        }

        const corrected = {
          account_number: params.accountNumber,
          account_name: params.accountName,
          bank_name: params.bankName,
        };
        const assertFlaggedFieldsChanged = (row: {
          payout_correction_fields?: unknown;
          account_number?: unknown;
          account_name?: unknown;
          bank_name?: unknown;
        }) => {
          if (!payoutCorrectionSatisfiedBy(row, corrected)) {
            throw new BadRequestException(
              'Correct the flagged payout details. The new value must be different.',
            );
          }
        };

        const correctedAccounts: Array<{
          account: PayoutAccountRef;
          snapshots: Set<string>;
        }> = [];
        const addCorrectedAccount = (account: PayoutAccountRef) => {
          if (!payoutAccountKey(account.accountNumber)) return;
          const known = correctedAccounts.find((entry) =>
            isSamePayoutAccount(entry.account, account),
          );
          const snapshot = writtenAccountNumber(account.accountNumber);
          if (known) known.snapshots.add(snapshot);
          else
            correctedAccounts.push({ account, snapshots: new Set([snapshot]) });
        };

        const updatedIds: string[] = [];
        for (const row of rows) {
          const previousNumber = String(row.account_number ?? '');
          const previousName = String(row.account_name ?? '');
          const previousBank = String(row.bank_name ?? '');
          assertFlaggedFieldsChanged(row);

          const nextRow = await this.withdrawModel
            .findOneAndUpdate(
              mongoFilter({
                _id: row._id,
                user_id: ownerId,
                method: 'bank_transfer',
                status: AWAITING_PAYOUT_DETAILS,
                amount_net: row.amount_net,
                amount_total: row.amount_total,
              }),
              mongoSetUpdate({
                account_number: params.accountNumber,
                account_name: params.accountName,
                bank_name: params.bankName,
                status: 'pending',
                payout_correction_corrected_at: new Date(),
                payout_correction_previous_account_number: previousNumber,
                payout_correction_previous_account_name: previousName,
                payout_correction_previous_bank_name: previousBank,
                ...(row.parent_withdraw_id
                  ? {}
                  : withdrawSlaPauseFields({
                      previousStatus: row.status,
                      nextStatus: 'pending',
                      row,
                      now: new Date(),
                    })),
              }),
              { returnDocument: 'after', session },
            )
            .exec();
          if (!nextRow) {
            throw new ConflictException(
              'The withdrawal changed while you were editing. Refresh and try again.',
            );
          }
          updatedIds.push(String(nextRow._id));
          addCorrectedAccount({
            accountNumber: previousNumber,
            bankName: previousBank,
          });
        }

        const returnedFixedIds: string[] = [];
        for (const row of returnedRows) {
          assertFlaggedFieldsChanged(row);
          const fixed = await this.withdrawModel
            .findOneAndUpdate(
              mongoFilter({
                _id: row._id,
                user_id: ownerId,
                method: 'bank_transfer',
                status: WITHDRAW_RETURNED,
                return_fixed_at: null,
              }),
              mongoSetUpdate({ return_fixed_at: new Date() }),
              { returnDocument: 'after', session },
            )
            .exec();
          if (!fixed) {
            throw new ConflictException(
              'The withdrawal changed while you were editing. Refresh and try again.',
            );
          }
          returnedFixedIds.push(String(fixed._id));
          addCorrectedAccount(withdrawRowAccount(row));
        }
        if (returnedRows.length > 0) {
          await this.withdrawModel.updateMany(
            mongoFilter(
              unfixedReturnedCompanionsFilter(
                ownerId,
                returnedRows.map((row) => row._id),
              ),
            ),
            mongoSetUpdate({ return_fixed_at: new Date() }),
            { session },
          );
        }

        const methodPatch: Record<string, string | null> = {
          account_no: params.accountNumber,
          account_name: params.accountName,
          bank_name: params.bankName,
          needs_update_at: null,
          needs_update_reason: null,
        };
        if (params.bankCode) methodPatch.bank_code = params.bankCode;

        let methodUpdated = false;
        if (methodObjectId) {
          let updatedMethod: unknown;
          try {
            updatedMethod = await this.withdrawMethodModel.findOneAndUpdate(
              mongoFilter({ _id: methodObjectId, user_id: ownerId }),
              mongoSetUpdate(methodPatch),
              { returnDocument: 'after', session },
            );
          } catch (error) {
            if (isMongoDuplicateKeyError(error)) {
              throw withdrawMethodDuplicateConflict();
            }
            throw error;
          }
          if (!updatedMethod) {
            throw new NotFoundException('Withdraw method not found');
          }
          methodUpdated = true;
        } else if (correctedAccounts.length > 0) {
          const savedMethods = (await this.withdrawMethodModel
            .find(mongoFilter({ user_id: ownerId }), {
              account_no: 1,
              bank_name: 1,
            })
            .session(session)
            .exec()) as Array<{
            _id: Types.ObjectId;
            account_no?: unknown;
            bank_name?: unknown;
          }>;
          const plan = planSavedMethodCorrection(
            savedMethods,
            correctedAccounts,
            {
              accountNumber: params.accountNumber,
              bankName: params.bankName,
            },
          );
          const copyPatch: Record<string, string> = {
            account_name: params.accountName,
            bank_name: params.bankName,
          };
          if (params.bankCode) copyPatch.bank_code = params.bankCode;
          const writes: Array<[Types.ObjectId[], Record<string, unknown>]> = [
            [plan.rewrite, methodPatch],
            [
              plan.unflagOnly,
              {
                ...copyPatch,
                needs_update_at: null,
                needs_update_reason: null,
              },
            ],
          ];
          let modified = 0;
          try {
            for (const [ids, patch] of writes) {
              if (ids.length === 0) continue;
              const result = await this.withdrawMethodModel.updateMany(
                mongoFilter({ _id: { $in: ids }, user_id: ownerId }),
                mongoSetUpdate(patch),
                { session },
              );
              modified += result.modifiedCount ?? 0;
            }
          } catch (error) {
            if (isMongoDuplicateKeyError(error)) {
              throw withdrawMethodDuplicateConflict();
            }
            throw error;
          }
          methodUpdated = modified > 0;
        }
        outcome = { updatedIds, returnedFixedIds, methodUpdated };
      });
      return outcome;
    } finally {
      await session?.endSession();
    }
  }

  async findDueLegacyRankQuestCandidate(
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const candidates = await this.questModel.find({
      status: 'close',
      legacy_payout_reconciliation_status: 'ready',
      legacy_payout_reconciliation_version: 1,
      legacy_rank_payout_completed_at: { $exists: false },
      ...questRankPayoutFilter(),
    });
    const questDate = candidates.find((candidate) => {
      const dueAt = questPayoutDueAt(candidate as never);
      return dueAt !== null && dueAt.getTime() <= now.getTime();
    });
    if (!questDate) return null;
    return typeof (questDate as { toObject?: () => unknown }).toObject ===
      'function'
      ? ((questDate as { toObject: () => unknown }).toObject() as Record<
          string,
          unknown
        >)
      : (questDate as unknown as Record<string, unknown>);
  }

  async findLegacyRewardManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null> {
    const manifestCollection =
      this.questModel.db.collection<LegacyRewardManifest>(
        'legacyrewardmanifests',
      );
    return manifestCollection.findOne({ manifest_key: manifestKey });
  }

  async upsertLegacyRankConversion(params: {
    payoutKey: string;
    data: Record<string, unknown>;
    expected: {
      questId: string;
      userId: string;
      rank: number;
      amount: number;
      currency: string;
    };
  }): Promise<void> {
    const checkWinner = async () => {
      const winner = (await this.conversionModel
        .findOne({ quest_payout_key: params.payoutKey })
        .lean()) as unknown as Record<string, unknown> | null;
      assertLegacyRankPayoutWinnerMatch(
        winner,
        params.expected,
        params.payoutKey,
      );
    };

    try {
      const payoutWrite = await this.conversionModel.updateOne(
        { quest_payout_key: params.payoutKey },
        { $setOnInsert: params.data },
        { upsert: true },
      );
      if (payoutWrite.matchedCount === 1 && !payoutWrite.upsertedCount) {
        await checkWinner();
      }
    } catch (error) {
      if (!isMongoDuplicateKeyError(error)) throw error;
      await checkWinner();
    }
    await recordPayoutAfterWrite(
      this.connection.db as unknown as PayoutDualWriteDb,
      { origin: 'conversions', match: { quest_payout_key: params.payoutKey } },
    );
  }

  async completeLegacyRankQuestAndManifest(params: {
    manifestKey: string;
    manifestHash: string;
    questConfigChecksum: string;
    questId: unknown;
  }): Promise<boolean> {
    const manifestCollection =
      this.questModel.db.collection<LegacyRewardManifest>(
        'legacyrewardmanifests',
      );
    const manifestCompletion = await manifestCollection.updateOne(
      {
        manifest_key: params.manifestKey,
        manifest_hash: params.manifestHash,
        quest_config_checksum: params.questConfigChecksum,
        status: { $in: ['ready', 'completed'] },
      },
      { $set: { status: 'completed', completed_at: new Date() } },
    );
    if (manifestCompletion.matchedCount !== 1) return false;
    await this.questModel.findOneAndUpdate(
      {
        _id: params.questId,
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_payout_config_checksum: params.questConfigChecksum,
        legacy_rank_payout_completed_at: { $exists: false },
      },
      {
        $set: {
          legacy_rank_payout_completed_at: new Date(),
          reward_status: true,
        },
      },
      { returnDocument: 'after' },
    );
    return true;
  }

  async replaceQuestRewardList(list: unknown[]): Promise<unknown> {
    const has = await this.rewardListModel.findOne({ name: 'quest' });
    if (has) {
      await this.rewardListModel.deleteOne({ name: 'quest' });
    }
    return this.rewardListModel.create({
      name: 'quest',
      data: list,
    });
  }

  async recordConversionRewardRefusal(input: {
    error: unknown;
    key: string | undefined;
    user: unknown;
    actor: AdminActor;
    source: 'single';
  }): Promise<void> {
    await recordRewardKeyRefusal(this.rewardKeyRefusalModel, input);
  }

  async writeConversionRewardAsConversion(params: {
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
  }): Promise<Record<string, unknown>> {
    const payoutRecordsDb = this.connection.db as unknown as PayoutDualWriteDb;
    const payoutRecordMode =
      await resolvePayoutRecordDualWrite(payoutRecordsDb);
    let createdConversionId: Types.ObjectId | undefined;
    const session = await this.connection.startSession();
    let conversion: Record<string, unknown> | undefined;
    try {
      await session.withTransaction(async () => {
        createdConversionId = undefined;
        const existing = (await this.conversionModel
          .findOne({ reward_idempotency_key: params.idempotencyKey })
          .session(session)
          .exec()) as unknown as Record<string, unknown> | null;
        if (existing) {
          conversion = assertRewardCommandWinner(existing, params.expected);
          return;
        }
        if (!params.questRank) {
          const spent = await this.walletAdjustmentModel
            .findOne({
              user_id: new Types.ObjectId(params.userId),
              idempotency_key: params.idempotencyKey,
            })
            .session(session)
            .exec();
          if (spent) {
            throw new ConflictException({
              code: 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD',
              message:
                'This reward was already given as a reward record. Nothing was credited a second time.',
            });
          }
        }
        if (
          !params.questRank &&
          sendsNotForOrderMark(params.payload?.not_for_order)
        ) {
          const sent = params.payload as unknown as Record<string, unknown>;
          readCompensationNotForOrder({
            reward_kind: sent.reward_kind,
            not_for_order: sent.not_for_order,
            reference: sent.reference,
            order_partner: sent.order_partner,
            order_shop_offer_id: sent.order_shop_offer_id,
            order_number: sent.order_number,
          });
          throw compensationNotForOrderOffRefusal();
        }
        if (
          !params.questRank &&
          isCompensationRewardKind(params.payload?.reward_kind)
        ) {
          throw new BadRequestException({
            code: 'COMPENSATION_FROM_MEMBER_WALLET',
            message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
          });
        }
        if (!params.questRank) {
          assertRewardWithinCap(
            params.command.rewardAmount,
            params.command.rewardCurrency as 'THB' | 'USD',
          );
        }
        const memberId = new Types.ObjectId(params.userId);
        const member = await this.userModel
          .findOneAndUpdate(
            { _id: memberId, ...NOT_MERGED },
            { $inc: { withdraw_lock_seq: 1 } },
            {
              returnDocument: 'after',
              session,
              projection: { ...MEMBER_CREDIT_STATE_PROJECTION, email: 1 },
            },
          )
          .lean()
          .exec();
        if (!member) {
          await refuseIfMerged(this.userModel, memberId, session);
          throw new HttpException({ message: 'User not found' }, 400);
        }
        await assertRewardKeyOpen(
          {
            releases: this.rewardKeyReleaseModel,
            refusals: this.rewardKeyRefusalModel,
          },
          params.idempotencyKey,
          memberId,
          session,
        );
        assertNotOwnMemberCredit({
          adminEmail: params.actor.email,
          memberEmail: (member as { email?: unknown }).email,
        });
        if (!params.questRank && isAccountClosed(member)) {
          throw closedAccountCreditRefusal();
        }
        if (!params.questRank && isAccountDisabled(member)) {
          throw disabledAccountCreditRefusal();
        }
        if (!params.questRank && isWalletFrozen(member)) {
          throw frozenWalletCreditRefusal();
        }
        [conversion] = (await this.conversionModel.create([params.data], {
          session,
        })) as unknown as Record<string, unknown>[];
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: params.actor.id,
            actor_label: params.actor.label,
            action: 'conversion.reward_granted',
            entity_type: 'conversion',
            entity_id: String(conversion._id),
            summary: `Granted ${params.command.rewardAmount} ${params.command.rewardCurrency} reward`,
            metadata: {
              user_id: params.userId,
              reward_type: params.command.rewardType,
              amount: params.command.rewardAmount,
              currency: params.command.rewardCurrency,
              idempotency_effect_hash: params.idempotencyEffectHash,
              ...(params.questRank
                ? {
                    quest_id: params.questRank.questId,
                    rank: params.questRank.rank,
                    reason: params.questRank.reason,
                  }
                : {}),
            },
          },
          session,
        );
        createdConversionId = conversion._id as Types.ObjectId;
        if (payoutRecordMode === 'apply') {
          await recordPayoutSource(
            payoutRecordsDb,
            { origin: 'conversions', match: { _id: createdConversionId } },
            { mode: 'apply', now: new Date(), session },
          );
        }
      });
    } catch (error) {
      createdConversionId = undefined;
      if (!isMongoDuplicateKeyError(error)) throw error;
      const winner = (await this.conversionModel
        .findOne(
          params.questRank
            ? {
                $or: [
                  { reward_idempotency_key: params.idempotencyKey },
                  { quest_payout_key: params.questRank.payoutKey },
                  {
                    offer_name: 'reward_conversion_quest',
                    quest_synthetic_reward: true,
                    conversion_status: 'approved',
                    adv_sub3: params.questRank.questId,
                    adv_sub5: String(params.questRank.rank),
                  },
                ],
              }
            : { reward_idempotency_key: params.idempotencyKey },
        )
        .exec()) as unknown as Record<string, unknown> | null;
      if (
        params.questRank &&
        winner &&
        String(winner.user_id ?? '') === params.expected.userId &&
        Number(winner.payout) === params.expected.rewardAmount &&
        String(winner.currency || 'THB') === params.expected.rewardCurrency
      ) {
        conversion = winner;
      } else if (params.questRank && winner) {
        throw new ConflictException({
          code: 'QUEST_RANK_ALREADY_PAID',
          message:
            'This rank already has a prize conversion that does not match.',
        });
      } else {
        conversion = assertRewardCommandWinner(winner, params.expected);
      }
    } finally {
      await session.endSession();
    }
    if (!conversion) {
      throw new ConflictException('Reward grant was not committed');
    }
    if (createdConversionId && payoutRecordMode === 'dry-run') {
      await recordPayoutAfterWrite(
        payoutRecordsDb,
        { origin: 'conversions', match: { _id: createdConversionId } },
        'dry-run',
      );
    }
    return conversion;
  }

  async grantRewardRecord(params: {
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
    command: { rewardAmount: number; rewardCurrency: string };
    fields: {
      reward_kind: RewardKind;
      reason: string;
      reference?: string;
    };
    notForOrder: boolean;
    amount: number;
  }): Promise<Record<string, unknown>> {
    const priorConversion = (await this.conversionModel
      .findOne({ reward_idempotency_key: params.idempotencyKey })
      .exec()) as unknown as Record<string, unknown> | null;
    if (priorConversion) {
      return assertRewardCommandWinner(priorConversion, params.expected);
    }

    const adjustment = await commitWalletAdjustment(
      {
        userModel: this.userModel as never,
        walletAdjustmentModel: this.walletAdjustmentModel as never,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId: params.userId,
        effect: {
          type: 'credit',
          amount: params.amount,
          currency: params.command.rewardCurrency as 'THB' | 'USD',
          reason: params.fields.reason,
          reward_kind: params.fields.reward_kind,
          ...(params.fields.reference
            ? { reference: params.fields.reference }
            : {}),
          ...(params.notForOrder ? { not_for_order: true as const } : {}),
        },
        actor: params.actor,
        idempotencyKey: params.idempotencyKey,
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite: async (session) => {
          const racing = await this.conversionModel
            .findOne({ reward_idempotency_key: params.idempotencyKey })
            .session(session)
            .exec();
          if (racing) {
            throw new ConflictException({
              code: 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION',
              message:
                'This reward was already given as a conversion. Nothing was credited a second time.',
            });
          }
          await assertRewardKeyOpen(
            {
              releases: this.rewardKeyReleaseModel,
              refusals: this.rewardKeyRefusalModel,
            },
            params.idempotencyKey,
            params.userId,
            session,
          );
          if (
            params.fields.reward_kind === 'compensation' &&
            !params.notForOrder
          ) {
            throw new BadRequestException({
              code: 'COMPENSATION_FROM_MEMBER_WALLET',
              message: COMPENSATION_FROM_MEMBER_WALLET_MESSAGE,
            });
          }
          assertRewardWithinCap(
            params.amount,
            params.command.rewardCurrency as 'THB' | 'USD',
          );
        },
        activity: (adjustmentId) => ({
          actor_type: 'admin',
          actor_id: params.actor.id,
          actor_label: params.actor.label,
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          entity_id: adjustmentId,
          summary: `Granted ${params.amount} ${params.command.rewardCurrency} ${params.fields.reward_kind}`,
          metadata: {
            record: 'wallet_adjustment',
            adjustment_id: adjustmentId,
            user_id: params.userId,
            reward_kind: params.fields.reward_kind,
            reason: params.fields.reason,
            reference: params.fields.reference ?? null,
            ...(params.notForOrder ? { not_for_order: true } : {}),
            amount: params.amount,
            currency: params.command.rewardCurrency,
          },
        }),
      },
    );
    return { ...adjustment, record: 'wallet_adjustment' };
  }

  async findQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.questModel
      .findById(questId)
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async findExistingQuestRankPrizeConversion(params: {
    payoutKey: string;
    questId: string;
    rank: number;
    userId: string;
  }): Promise<Record<string, unknown> | null> {
    return (await this.conversionModel
      .findOne({
        $or: [
          { quest_payout_key: params.payoutKey },
          {
            offer_name: 'reward_conversion_quest',
            quest_synthetic_reward: true,
            conversion_status: 'approved',
            adv_sub3: params.questId,
            adv_sub5: String(params.rank),
          },
          {
            offer_name: 'reward_conversion_quest',
            quest_synthetic_reward: true,
            conversion_status: 'approved',
            adv_sub3: params.questId,
            user_id: Types.ObjectId.isValid(params.userId)
              ? new Types.ObjectId(params.userId)
              : params.userId,
          },
        ],
      })
      .lean()) as unknown as Record<string, unknown> | null;
  }
}

export const WITHDRAW_STORE_PORT_PROVIDER: Provider = {
  provide: WithdrawStorePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(RewardList.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(WithdrawMethod.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(WithdrawFeeCoupon.name), optional: true },
    { token: getModelToken(WithdrawFeeCouponRedemption.name), optional: true },
    { token: getModelToken(GoGoPassBenefitRedemption.name), optional: true },
    { token: getModelToken(Membership.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getConnectionToken(), optional: true },
    { token: AdminActivityService, optional: true },
    { token: getModelToken(RewardKeyRefusal.name), optional: true },
    { token: getModelToken(RewardKeyRelease.name), optional: true },
    { token: AccountClosurePayoutPort, optional: true },
    { token: TransactionPort, optional: true },
  ],
  useFactory: (
    pool?: Pool,
    userModel?: Model<User>,
    withdrawModel?: Model<Withdraw>,
    feeRateModel?: Model<FeeRate>,
    offerModel?: Model<Offer>,
    conversionModel?: Model<Conversion>,
    rewardListModel?: Model<RewardList>,
    questModel?: Model<Quest>,
    withdrawMethodModel?: Model<WithdrawMethod>,
    userMyCashbackModel?: Model<UserMyCashback>,
    withdrawFeeCouponModel?: Model<WithdrawFeeCoupon>,
    withdrawFeeCouponRedemptionModel?: Model<WithdrawFeeCouponRedemption>,
    gogopassBenefitRedemptionModel?: Model<GoGoPassBenefitRedemption>,
    membershipModel?: Model<Membership>,
    walletAdjustmentModel?: Model<WalletAdjustment>,
    connection?: Connection,
    adminActivity?: AdminActivityService,
    rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    rewardKeyReleaseModel?: Model<RewardKeyRelease>,
    accountClosurePayouts?: AccountClosurePayoutPort,
    transactions?: TransactionPort,
  ): WithdrawStorePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresWithdrawStoreAdapter(pool);
    }
    if (
      !userModel ||
      !withdrawModel ||
      !feeRateModel ||
      !offerModel ||
      !conversionModel ||
      !rewardListModel ||
      !questModel ||
      !withdrawMethodModel ||
      !userMyCashbackModel ||
      !withdrawFeeCouponModel ||
      !withdrawFeeCouponRedemptionModel ||
      !gogopassBenefitRedemptionModel ||
      !membershipModel ||
      !walletAdjustmentModel ||
      !connection ||
      !adminActivity
    ) {
      throw new Error(
        'MongoWithdrawStoreAdapter requires Mongoose models, connection, and AdminActivityService when DATA_STORE is not postgres.',
      );
    }
    return new MongoWithdrawStoreAdapter(
      userModel,
      withdrawModel,
      feeRateModel,
      offerModel,
      conversionModel,
      rewardListModel,
      questModel,
      withdrawMethodModel,
      userMyCashbackModel,
      withdrawFeeCouponModel,
      withdrawFeeCouponRedemptionModel,
      gogopassBenefitRedemptionModel,
      membershipModel,
      walletAdjustmentModel,
      connection,
      adminActivity,
      rewardKeyRefusalModel,
      rewardKeyReleaseModel,
      accountClosurePayouts,
      transactions,
    );
  },
};
