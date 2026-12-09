import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type FactoryProvider,
} from '@nestjs/common';
import {
  InjectConnection,
  InjectModel,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import type { Pool } from 'pg';

import type {
  AdminV2RewardKeyRefusalCode,
  AdminV2RewardRowResult,
} from '@gogocash/contracts';

import {
  mongoFilter,
  mongoIn,
  requireObjectId,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NOT_MERGED, refuseIfMerged } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from '../wallets/frozen-wallet-refusal';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  commitWalletAdjustmentWithOutcome,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import {
  assertRewardKeyOpen,
  recordRewardKeyRefusal,
} from './reward-key-release';
import {
  RewardListPort,
  type RewardListPlanState,
  type RewardListUnknownAdjustment,
  type RewardListUnknownScheduled,
} from './reward-list.port';
import { PostgresRewardListAdapter } from './reward-list.postgres.adapter';
import { KEY_HELD_BY_CONVERSION } from './reward-list.service';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';

function safeRewardKey(key: unknown): string {
  const safe = requireTrimmedString(key, 500, 'idempotency key');
  if (typeof safe !== 'string') {
    throw new BadRequestException(
      'The idempotency key you provided is not valid.',
    );
  }
  return safe;
}

@Injectable()
export class MongoRewardListAdapter extends RewardListPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
  ) {
    super();
  }

  async ensureScheduledIndexes(): Promise<void> {
    await ensureScheduledRewardIndexes(this.scheduledRewardModel);
  }

  async readPlanState(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListPlanState> {
    const userOid = requireObjectId(input.userId, 'user id');
    const safeKey = safeRewardKey(input.idempotencyKey);
    const kept = await this.scheduledRewardModel
      .findOne(mongoFilter({ user_id: userOid, idempotency_key: safeKey }))
      .lean()
      .exec();
    if (kept) {
      return {
        kind: 'scheduled',
        scheduledId: String(kept._id),
        effectHash: kept.idempotency_effect_hash,
        payAt: kept.pay_at,
      };
    }

    const held = await this.walletAdjustmentModel
      .findOne(mongoFilter({ user_id: userOid, idempotency_key: safeKey }))
      .lean()
      .exec();
    if (held) {
      return {
        kind: 'adjustment',
        recordId: String(held._id),
        effectHash: held.idempotency_effect_hash,
      };
    }

    if (await this.conversionHoldsKey(safeKey)) {
      return { kind: 'conversion' };
    }
    return { kind: 'open' };
  }

  async findMemberEmails(
    userIds: string[],
  ): Promise<Array<{ id: string; email?: unknown }>> {
    if (!Array.isArray(userIds)) {
      throw new BadRequestException('The user ids you provided are not valid.');
    }
    const userOids = userIds.map((id) => requireObjectId(id, 'user id'));
    if (userOids.length === 0) return [];
    const members = (await this.userModel
      .find(mongoFilter({ _id: mongoIn(userOids) }), { _id: 1, email: 1 })
      .lean()
      .exec()) as Array<{ _id?: unknown; email?: unknown }>;
    return members.map((member) => ({
      id: String(member._id).toLowerCase(),
      email: member.email,
    }));
  }

  async payRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    recordId: string;
    actor: AdminActor;
    activity: (adjustmentId: string) => AppendActivityInput;
  }): Promise<{ adjustmentId: string; created: boolean }> {
    const userOid = requireObjectId(input.userId, 'user id');
    const recordOid = requireObjectId(input.recordId, 'record id');
    const safeKey = safeRewardKey(input.idempotencyKey);
    const { adjustment, created } = await commitWalletAdjustmentWithOutcome(
      {
        userModel: this.userModel,
        walletAdjustmentModel: this.walletAdjustmentModel,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId: userOid.toHexString(),
        effect: input.effect,
        actor: input.actor,
        idempotencyKey: safeKey,
        adjustmentId: recordOid,
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite: async (session: ClientSession) => {
          const kept = await this.scheduledRewardModel
            .findOne(
              mongoFilter({
                user_id: userOid,
                idempotency_key: safeKey,
              }),
            )
            .session(session)
            .lean()
            .exec();
          if (kept && kept.idempotency_effect_hash !== input.effectHash) {
            throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
          }
          if (await this.conversionHoldsKey(safeKey, session)) {
            throw new ConflictException({
              code: KEY_HELD_BY_CONVERSION,
              message:
                'This key already names a reward conversion. Nothing was credited.',
            });
          }
          await assertRewardKeyOpen(
            {
              releases: this.rewardKeyReleaseModel,
              refusals: this.rewardKeyRefusalModel,
            },
            safeKey,
            userOid.toHexString(),
            session,
          );
        },
        activity: input.activity,
      },
    );
    return { adjustmentId: String(adjustment._id), created };
  }

  async readAdjustmentAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownAdjustment | null> {
    const userOid = requireObjectId(input.userId, 'user id');
    const safeKey = safeRewardKey(input.idempotencyKey);
    const after = await this.walletAdjustmentModel
      .findOne(
        mongoFilter({
          user_id: userOid,
          idempotency_key: safeKey,
        }),
      )
      .lean()
      .exec();
    if (!after) return null;
    return {
      id: String(after._id),
      effectHash: after.idempotency_effect_hash,
    };
  }

  async scheduleRow(input: {
    userId: string;
    idempotencyKey: string;
    effect: WalletAdjustmentEffect;
    effectHash: string;
    amountMinor: number;
    payAt: Date;
    scheduledId: string;
    actor: AdminActor;
    activity: AppendActivityInput;
  }): Promise<AdminV2RewardRowResult> {
    const memberId = requireObjectId(input.userId, 'user id');
    const scheduledOid = requireObjectId(input.scheduledId, 'scheduled id');
    const safeKey = safeRewardKey(input.idempotencyKey);
    const base = { key: safeKey, user: memberId.toHexString() };
    const session = await this.connection.startSession();
    let result: AdminV2RewardRowResult | undefined;
    try {
      await session.withTransaction(async () => {
        result = undefined;
        const member = await this.userModel
          .findOneAndUpdate(
            mongoFilter({ _id: memberId, ...NOT_MERGED }),
            { $inc: { withdraw_lock_seq: 1 } },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec();
        if (!member) {
          await refuseIfMerged(this.userModel, memberId, session);
          throw new NotFoundException(`User ${input.userId} not found`);
        }
        const keptNow = await this.scheduledRewardModel
          .findOne(mongoFilter({ user_id: memberId, idempotency_key: safeKey }))
          .session(session)
          .lean()
          .exec();
        if (keptNow) {
          if (keptNow.idempotency_effect_hash !== input.effectHash) {
            throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
          }
          result = {
            ...base,
            outcome: 'scheduled',
            scheduled_id: String(keptNow._id),
            pay_at: keptNow.pay_at.toISOString(),
            replayed: true,
          };
          return;
        }
        const paidNow = await this.walletAdjustmentModel
          .findOne(mongoFilter({ user_id: memberId, idempotency_key: safeKey }))
          .session(session)
          .lean()
          .exec();
        if (paidNow) {
          if (paidNow.idempotency_effect_hash !== input.effectHash) {
            throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
          }
          result = {
            ...base,
            outcome: 'paid',
            record_id: String(paidNow._id),
            replayed: true,
          };
          return;
        }
        if (await this.conversionHoldsKey(safeKey, session)) {
          throw new ConflictException({
            code: KEY_HELD_BY_CONVERSION,
            message:
              'This key already names a reward conversion. Nothing was credited.',
          });
        }
        await assertRewardKeyOpen(
          {
            releases: this.rewardKeyReleaseModel,
            refusals: this.rewardKeyRefusalModel,
          },
          safeKey,
          memberId,
          session,
        );
        assertNotOwnMemberCredit({
          adminEmail: input.actor.email,
          memberEmail: (member as { email?: unknown }).email,
        });
        if (isAccountClosed(member)) throw closedAccountCreditRefusal();
        if (isAccountDisabled(member)) throw disabledAccountCreditRefusal();
        if (isWalletFrozen(member)) throw frozenWalletCreditRefusal();
        const { effect } = input;
        await this.scheduledRewardModel.create(
          [
            {
              _id: scheduledOid,
              user_id: memberId,
              idempotency_key: safeKey,
              idempotency_effect_hash: input.effectHash,
              reward_kind: effect.reward_kind,
              reason: effect.reason,
              ...(effect.reference ? { reference: effect.reference } : {}),
              amount_minor: input.amountMinor,
              currency: effect.currency,
              pay_at: input.payAt,
              status: 'scheduled',
              admin_id: input.actor.id,
              admin_name: input.actor.label,
              attempts: 0,
            },
          ],
          { session },
        );
        await this.adminActivity.appendRequired(input.activity, session);
        result = {
          ...base,
          outcome: 'scheduled',
          scheduled_id: String(scheduledOid),
          pay_at: input.payAt.toISOString(),
          replayed: false,
        };
      });
    } finally {
      await session.endSession();
    }
    return (
      result ?? {
        ...base,
        outcome: 'not_given',
        code: 'failed',
        replayed: false,
      }
    );
  }

  async readScheduledAfterUnknown(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<RewardListUnknownScheduled | null> {
    const userOid = requireObjectId(input.userId, 'user id');
    const safeKey = safeRewardKey(input.idempotencyKey);
    const after = await this.scheduledRewardModel
      .findOne(
        mongoFilter({
          user_id: userOid,
          idempotency_key: safeKey,
        }),
      )
      .lean()
      .exec();
    if (!after) return null;
    return {
      id: String(after._id),
      effectHash: after.idempotency_effect_hash,
      payAt: after.pay_at,
    };
  }

  async recordRefusal(input: {
    code: AdminV2RewardKeyRefusalCode;
    key: string;
    user: string;
    actor: AdminActor;
  }): Promise<void> {
    const safeUser = requireObjectId(input.user, 'user id').toHexString();
    const safeKey = safeRewardKey(input.key);
    await recordRewardKeyRefusal(this.rewardKeyRefusalModel, {
      code: input.code,
      key: safeKey,
      user: safeUser,
      actor: input.actor,
      source: 'list',
    });
  }

  async recordListActivity(activity: AppendActivityInput): Promise<void> {
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.adminActivity.appendRequired(activity, session);
      });
    } finally {
      await session.endSession();
    }
  }

  private async conversionHoldsKey(
    key: string,
    session?: ClientSession,
  ): Promise<boolean> {
    const safeKey = safeRewardKey(key);
    const query = this.conversionModel.findOne(
      mongoFilter({ reward_idempotency_key: safeKey }),
      { _id: 1 },
    );
    if (session) query.session(session);
    return (await query.lean().exec()) !== null;
  }
}

export const REWARD_LIST_PORT_PROVIDER: FactoryProvider<RewardListPort> = {
  provide: RewardListPort,
  useFactory: (
    pgPool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    conversionModel: Model<Conversion> | undefined,
    connection: Connection | undefined,
    adminActivity: AdminActivityService | undefined,
    scheduledRewardModel: Model<ScheduledReward> | undefined,
    rewardKeyRefusalModel: Model<RewardKeyRefusal> | undefined,
    rewardKeyReleaseModel: Model<RewardKeyRelease> | undefined,
  ) => {
    if (resolveDataStoreConfig().store === 'postgres') {
      if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresRewardListAdapter(pgPool);
    }
    if (
      !userModel ||
      !walletAdjustmentModel ||
      !conversionModel ||
      !connection ||
      !adminActivity ||
      !scheduledRewardModel
    ) {
      throw new Error(
        'MongoRewardListAdapter requires Mongoose models, connection, and AdminActivityService.',
      );
    }
    return new MongoRewardListAdapter(
      userModel,
      walletAdjustmentModel,
      conversionModel,
      connection,
      adminActivity,
      scheduledRewardModel,
      rewardKeyRefusalModel,
      rewardKeyReleaseModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getConnectionToken(), optional: true },
    { token: AdminActivityService, optional: true },
    { token: getModelToken(ScheduledReward.name), optional: true },
    { token: getModelToken(RewardKeyRefusal.name), optional: true },
    { token: getModelToken(RewardKeyRelease.name), optional: true },
  ],
};
