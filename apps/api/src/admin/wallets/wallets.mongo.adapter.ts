import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  type Provider,
} from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Offer } from 'src/offer/schemas/offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { NOT_MERGED, refuseIfMerged } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  assertCompensationAllowed,
  resolveCompensationShop,
  type CompensationOrderInput,
  type CompensationOrderRecord,
} from '../rewards/compensation-order';
import { assertRewardKeyOpen } from '../rewards/reward-key-release';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from '../rewards/schemas/reward-key.schema';
import {
  activityGeoMetadata,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import {
  MEMBER_CREDIT_STATE_PROJECTION,
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from './frozen-wallet-refusal';
import { WalletAdjustment } from './schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from './wallet-adjustment-command';
import {
  type WalletAdjustCommitInput,
  type WalletFindAllUserRow,
  WalletsPort,
} from './wallets.port';
import { PostgresWalletsAdapter } from './wallets.postgres.adapter';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type CashbackRequestScopeRow = {
  _id?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  market?: unknown;
};

function cashbackRequestOwnerConflict(): ConflictException {
  return new ConflictException({
    code: 'CASHBACK_REQUEST_OWNER_CONFLICT',
    message:
      'This cashback request names two different members (its user_id and its aff_sub1), so approving it would credit both. Nothing was credited. Reject it, or correct the member on the conversion first.',
  });
}

function cashbackRequestNamedMembers(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): { direct: string; tagged: string } {
  const userId =
    row.user_id == null ? '' : String(row.user_id).trim().toLowerCase();
  return {
    direct: OBJECT_ID_HEX.test(userId) ? userId : '',
    tagged:
      typeof row.aff_sub1 === 'string'
        ? (parseUserIdFromAffSub1(row.aff_sub1)?.toLowerCase() ?? '')
        : '',
  };
}

function cashbackRequestOwnerId(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): Types.ObjectId | null {
  const { direct, tagged } = cashbackRequestNamedMembers(row);
  if (direct && tagged && direct !== tagged) {
    throw cashbackRequestOwnerConflict();
  }
  const owner = direct || tagged;
  return owner ? new Types.ObjectId(owner) : null;
}

/**
 * MongoDB adapter for {@link WalletsPort}.
 */
@Injectable()
export class MongoWalletsAdapter extends WalletsPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    private readonly adminActivity: AdminActivityService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
    @Optional()
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel?: Model<MissionOrder>,
    @Optional()
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @Optional()
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
  ) {
    super();
  }

  async findUsersPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: WalletFindAllUserRow[]; total: number }> {
    const [users, total] = await Promise.all([
      this.userModel
        .find(input.filter)
        .select('email username country wallet_frozen createdAt')
        .sort({ createdAt: -1 })
        .skip(input.skip)
        .limit(input.limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(input.filter).exec(),
    ]);
    return {
      users: users as unknown as WalletFindAllUserRow[],
      total,
    };
  }

  async findUserById(userId: string): Promise<Record<string, unknown> | null> {
    return (await this.userModel
      .findById(userId)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
  }

  async findUserActivityRecords(userId: Types.ObjectId): Promise<{
    conversions: Record<string, unknown>[];
    withdrawals: Record<string, unknown>[];
  }> {
    const [conversions, withdrawals] = await Promise.all([
      this.conversionModel
        .find({ user_id: userId })
        .sort({ datetime_conversion: -1 })
        .limit(20)
        .lean()
        .exec(),
      this.withdrawModel
        .find({ user_id: userId })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean()
        .exec(),
    ]);
    return {
      conversions: conversions as unknown as Record<string, unknown>[],
      withdrawals: withdrawals as unknown as Record<string, unknown>[],
    };
  }

  async findWalletAdjustments(
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown>[]> {
    return (await this.walletAdjustmentModel
      .find({ user_id: userId })
      .sort({ createdAt: -1 })
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  async changeFreezeState(input: {
    userId: string;
    freeze: boolean;
    reason: string;
    now: Date;
    actor: AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | null> {
    const session = await this.connection.startSession();
    let committed: Record<string, unknown> | null = null;
    try {
      await session.withTransaction(async () => {
        committed = null;
        const memberId = new Types.ObjectId(input.userId);
        const updated = (await this.userModel
          .findOneAndUpdate(
            input.freeze
              ? { _id: memberId, wallet_frozen: { $ne: true }, ...NOT_MERGED }
              : { _id: memberId, wallet_frozen: true, ...NOT_MERGED },
            input.freeze
              ? {
                  $set: {
                    wallet_frozen: true,
                    wallet_frozen_at: input.now,
                    wallet_frozen_by: input.actor.id,
                  },
                }
              : { $set: { wallet_frozen: false } },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        if (!updated) {
          await refuseIfMerged(this.userModel, memberId, session);
          throw new ConflictException(
            input.freeze
              ? 'This wallet is already frozen. Nothing was changed.'
              : 'This wallet is not frozen. Nothing was changed.',
          );
        }

        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: input.actor.id,
            actor_label: input.actor.label,
            action: input.freeze ? 'wallet.frozen' : 'wallet.unfrozen',
            entity_type: 'user',
            entity_id: input.userId,
            summary: input.freeze
              ? 'Froze customer wallet'
              : 'Unfroze customer wallet',
            metadata: {
              reason: input.reason,
              actor_role: input.actor.role ?? null,
              ...activityGeoMetadata(
                marketCodesOf(updated as { market?: unknown }),
                input.access,
              ),
            },
          },
          session,
        );
        committed = updated;
      });
    } finally {
      await session.endSession();
    }
    return committed;
  }

  hasCompensationDeps(): boolean {
    return Boolean(this.offerModel && this.missionOrderModel);
  }

  resolveCompensationShop(
    orderInput: CompensationOrderInput,
  ): Promise<CompensationOrderRecord> {
    if (!this.offerModel) {
      throw new Error('Offer model is missing');
    }
    return resolveCompensationShop(this.offerModel, orderInput);
  }

  async assertRewardKeyAndCompensation(input: {
    idempotencyKey: string;
    userId: string;
    needsOrder: boolean;
    compensationOrder: CompensationOrderRecord | null;
    session: unknown;
  }): Promise<void> {
    const session = input.session as ClientSession;
    await assertRewardKeyOpen(
      {
        releases: this.rewardKeyReleaseModel,
        refusals: this.rewardKeyRefusalModel,
      },
      input.idempotencyKey,
      input.userId,
      session,
    );
    if (!input.needsOrder) return;
    if (
      !input.compensationOrder ||
      !this.offerModel ||
      !this.missionOrderModel
    ) {
      throw new BadRequestException({
        code: 'COMPENSATION_ORDER_REQUIRED',
        message:
          'A compensation must name its order: partner, shop offer ID and order number. Nothing was credited.',
      });
    }
    await assertCompensationAllowed(
      {
        conversionModel: this.conversionModel,
        walletAdjustmentModel: this.walletAdjustmentModel,
        missionOrderModel: this.missionOrderModel,
      },
      {
        userId: new Types.ObjectId(input.userId),
        orderNumberKey: input.compensationOrder.order_number_key,
      },
      session,
    );
  }

  commitAdjustment(
    input: WalletAdjustCommitInput,
  ): Promise<Record<string, unknown>> {
    return commitWalletAdjustment(
      {
        userModel: this.userModel,
        walletAdjustmentModel: this.walletAdjustmentModel,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId: input.userId,
        effect: input.effect,
        actor: input.actor,
        idempotencyKey: input.idempotencyKey,
        refuseClosedAccount: input.refuseClosedAccount,
        refuseDisabledAccount: input.refuseDisabledAccount,
        beforeWrite: input.beforeWrite,
        activity: input.activity,
      },
    );
  }

  async resolveCashbackRequest(input: {
    conversionId: number;
    action: 'approve' | 'reject';
    nextStatus: string;
    decision: {
      action: 'approve' | 'reject';
      reason: string | null;
      admin_actor_id: string;
      admin_actor_label: string;
      resolved_at: Date;
    };
    pendingRequestFilter: Record<string, unknown>;
    actor: AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | undefined> {
    const session = await this.connection.startSession();
    let resolved: Record<string, unknown> | undefined;
    try {
      await session.withTransaction(async () => {
        const pendingRequest = (await this.conversionModel
          .findOne(input.pendingRequestFilter)
          .session(session)
          .lean()
          .exec()) as unknown as CashbackRequestScopeRow | null;
        const scopedRequest =
          pendingRequest ??
          ((await this.conversionModel
            .findOne({
              conversion_id: input.conversionId,
              offer_name: EXTRA_CASHBACK_OFFER_NAME,
            })
            .session(session)
            .lean()
            .exec()) as unknown as CashbackRequestScopeRow | null);
        if (scopedRequest) {
          await this.assertCashbackRequestInScope(
            scopedRequest,
            input.access,
            session,
          );
        }

        const pendingMatches = await this.conversionModel
          .countDocuments(input.pendingRequestFilter)
          .session(session)
          .exec();
        if (pendingMatches > 1) {
          const pendingRequests = (await this.conversionModel
            .find(input.pendingRequestFilter)
            .session(session)
            .lean()
            .exec()) as unknown as CashbackRequestScopeRow[];
          for (const row of pendingRequests) {
            await this.assertCashbackRequestInScope(row, input.access, session);
          }
          throw new ConflictException({
            message:
              'Several pending cashback requests share that conversion id. ' +
              'Resolve them from the conversion records so the credited ' +
              'amount is unambiguous.',
            conversion_id: input.conversionId,
            pending_matches: pendingMatches,
          });
        }

        const decidedRequestFilter = pendingRequest
          ? { ...input.pendingRequestFilter, _id: pendingRequest._id }
          : input.pendingRequestFilter;

        if (input.action === 'approve') {
          await this.assertCashbackRequestOwnerOpen(
            decidedRequestFilter,
            session,
            input.actor,
          );
        }

        const updated = (await this.conversionModel
          .findOneAndUpdate(
            decidedRequestFilter,
            {
              $set: {
                conversion_status: input.nextStatus,
                'raw.cashback_request_decision': input.decision,
              },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        if (!updated) {
          await this.refusePendingCashbackRequest(input.conversionId, session);
        }

        resolved = updated as Record<string, unknown>;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: input.actor.id,
            actor_label: input.actor.label,
            action:
              input.action === 'approve'
                ? 'wallet.cashback_request_approved'
                : 'wallet.cashback_request_rejected',
            entity_type: 'conversion',
            entity_id: String(resolved._id ?? input.conversionId),
            summary:
              input.action === 'approve'
                ? `Approved a ${String(resolved.currency ?? '')} ${String(
                    resolved.payout ?? '',
                  )} cashback request and credited the wallet`.replace(
                    /\s+/g,
                    ' ',
                  )
                : `Rejected a ${String(resolved.currency ?? '')} ${String(
                    resolved.payout ?? '',
                  )} cashback request`.replace(/\s+/g, ' '),
            metadata: {
              conversion_id: input.conversionId,
              conversion_status: input.nextStatus,
              payout: resolved.payout,
              currency: resolved.currency,
              user_id: resolved.user_id ? String(resolved.user_id) : undefined,
              reason: input.decision.reason,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    return resolved;
  }

  private async assertCashbackRequestInScope(
    row: CashbackRequestScopeRow,
    access: AdminGeoAccess,
    session: ClientSession,
  ): Promise<void> {
    const { direct, tagged } = cashbackRequestNamedMembers(row);
    const memberIds = [...new Set([direct, tagged].filter(Boolean))];
    if (memberIds.length === 0) {
      assertInScope(marketCodesOf(row), access.countrySet);
      return;
    }
    for (const memberId of memberIds) {
      const member = (await this.userModel
        .findById(memberId)
        .session(session)
        .lean()
        .exec()) as { market?: unknown } | null;
      assertInScope(marketCodesOf(member ?? row), access.countrySet);
    }
  }

  private async assertCashbackRequestOwnerOpen(
    pendingRequestFilter: Record<string, unknown>,
    session: ClientSession,
    actor: AdminActor,
  ): Promise<void> {
    const pending = (await this.conversionModel
      .findOne(pendingRequestFilter, { user_id: 1, aff_sub1: 1 })
      .session(session)
      .lean()
      .exec()) as unknown as { user_id?: unknown; aff_sub1?: unknown } | null;
    if (!pending) return;

    const memberId = cashbackRequestOwnerId(pending);
    if (!memberId) throw new NotFoundException('User not found');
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
      throw new NotFoundException(`User ${memberId.toHexString()} not found`);
    }
    assertNotOwnMemberCredit({
      adminEmail: actor.email,
      memberEmail: (member as { email?: unknown }).email,
    });
    if (isAccountClosed(member)) throw closedAccountCreditRefusal();
    if (isAccountDisabled(member)) throw disabledAccountCreditRefusal();
    if (isWalletFrozen(member)) throw frozenWalletCreditRefusal();
  }

  private async refusePendingCashbackRequest(
    conversionId: number,
    session: ClientSession,
  ): Promise<never> {
    const existing = (await this.conversionModel
      .findOne({ conversion_id: conversionId })
      .select('_id conversion_id conversion_status offer_name')
      .session(session)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;

    if (!existing) {
      throw new NotFoundException(`Cashback request ${conversionId} not found`);
    }
    if (existing.offer_name !== EXTRA_CASHBACK_OFFER_NAME) {
      throw new ConflictException({
        message:
          'That conversion is not a cashback request. This route resolves ' +
          'operator-filed cashback requests only.',
        conversion_id: conversionId,
      });
    }
    throw new ConflictException({
      message:
        'That cashback request was already resolved. Nothing was credited ' +
        'a second time.',
      conversion_id: conversionId,
      conversion_status: existing.conversion_status,
    });
  }
}

export function mongoWalletsAdapterFromLegacyArgs(args: readonly unknown[]): {
  adapter: MongoWalletsAdapter;
  adminActivity: AdminActivityService;
  withdrawService: unknown;
} {
  return {
    adapter: new MongoWalletsAdapter(
      args[0] as Model<User>,
      args[1] as Model<Conversion>,
      args[2] as Model<Withdraw>,
      args[3] as Model<WalletAdjustment>,
      args[4] as AdminActivityService,
      args[6] as Connection,
      args[7] as Model<Offer> | undefined,
      args[8] as Model<MissionOrder> | undefined,
      args[9] as Model<RewardKeyRefusal> | undefined,
      args[10] as Model<RewardKeyRelease> | undefined,
    ),
    adminActivity: args[4] as AdminActivityService,
    withdrawService: args[5],
  };
}

export function mongoWalletsAdapterFromLegacyFields(fields: {
  userModel?: unknown;
  conversionModel?: unknown;
  withdrawModel?: unknown;
  walletAdjustmentModel?: unknown;
  adminActivity?: unknown;
  connection?: unknown;
  offerModel?: unknown;
  missionOrderModel?: unknown;
  rewardKeyRefusalModel?: unknown;
  rewardKeyReleaseModel?: unknown;
}): MongoWalletsAdapter {
  return new MongoWalletsAdapter(
    fields.userModel as Model<User>,
    fields.conversionModel as Model<Conversion>,
    fields.withdrawModel as Model<Withdraw>,
    fields.walletAdjustmentModel as Model<WalletAdjustment>,
    fields.adminActivity as AdminActivityService,
    fields.connection as Connection,
    fields.offerModel as Model<Offer> | undefined,
    fields.missionOrderModel as Model<MissionOrder> | undefined,
    fields.rewardKeyRefusalModel as Model<RewardKeyRefusal> | undefined,
    fields.rewardKeyReleaseModel as Model<RewardKeyRelease> | undefined,
  );
}

export const WALLETS_PORT_PROVIDER: Provider = {
  provide: WalletsPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    conversionModel: Model<Conversion> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    adminActivity: AdminActivityService | undefined,
    connection: Connection | undefined,
    offerModel: Model<Offer> | undefined,
    missionOrderModel: Model<MissionOrder> | undefined,
    rewardKeyRefusalModel: Model<RewardKeyRefusal> | undefined,
    rewardKeyReleaseModel: Model<RewardKeyRelease> | undefined,
  ): WalletsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresWalletsAdapter(pool);
    }
    if (
      !userModel ||
      !conversionModel ||
      !withdrawModel ||
      !walletAdjustmentModel ||
      !adminActivity ||
      !connection
    ) {
      throw new Error(
        'Wallets Mongoose models, connection, and AdminActivityService are required when DATA_STORE is mongo',
      );
    }
    return new MongoWalletsAdapter(
      userModel,
      conversionModel,
      withdrawModel,
      walletAdjustmentModel,
      adminActivity,
      connection,
      offerModel,
      missionOrderModel,
      rewardKeyRefusalModel,
      rewardKeyReleaseModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: AdminActivityService, optional: true },
    { token: getConnectionToken(), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
    { token: getModelToken(RewardKeyRefusal.name), optional: true },
    { token: getModelToken(RewardKeyRelease.name), optional: true },
  ],
};
