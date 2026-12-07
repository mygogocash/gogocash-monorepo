import {
  ConflictException,
  Injectable,
  type FactoryProvider,
} from '@nestjs/common';
import {
  InjectConnection,
  InjectModel,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type {
  AdminV2RewardKind,
  AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  commitWalletAdjustmentWithOutcome,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import { assertRewardKeyNotReleased } from './reward-key-release';
import { KEY_HELD_BY_CONVERSION } from './reward-list.service';
import { RewardKeyRelease } from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';
import {
  ScheduledPayoutNoLongerOursError,
  ScheduledRewardPayoutPort,
  type ScheduledRewardPayoutRow,
  type ScheduledRewardStoredState,
} from './scheduled-reward-payout.port';
import { PostgresScheduledRewardPayoutAdapter } from './scheduled-reward-payout.postgres.adapter';

/** How long a worker holds a payout it took; one that dies loses it after this. */
const LEASE_MS = 60_000;

type MongoScheduledRewardRow = ScheduledReward & { _id: Types.ObjectId };

function toPortRow(row: MongoScheduledRewardRow): ScheduledRewardPayoutRow {
  return {
    id: String(row._id),
    user_id: String(row.user_id),
    idempotency_key: row.idempotency_key,
    idempotency_effect_hash: row.idempotency_effect_hash,
    reward_kind: row.reward_kind as AdminV2RewardKind,
    reason: row.reason,
    ...(row.reference ? { reference: row.reference } : {}),
    amount_minor: row.amount_minor,
    currency: row.currency,
    pay_at: row.pay_at,
    admin_id: row.admin_id,
    admin_name: row.admin_name,
    attempts: row.attempts,
    ...(row.lease_token ? { lease_token: row.lease_token } : {}),
  };
}

@Injectable()
export class MongoScheduledRewardPayoutAdapter extends ScheduledRewardPayoutPort {
  constructor(
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await ensureScheduledRewardIndexes(this.scheduledRewardModel);
  }

  async claimDue(input: {
    now: Date;
    at: Date;
    excludeIds: string[];
  }): Promise<ScheduledRewardPayoutRow | null> {
    const row = (await this.scheduledRewardModel
      .findOneAndUpdate(
        {
          status: 'scheduled',
          pay_at: { $lte: input.now },
          _id: { $nin: input.excludeIds.map((id) => new Types.ObjectId(id)) },
          $or: [
            { lease_expires_at: { $exists: false } },
            { lease_expires_at: { $lte: input.at } },
          ],
        },
        {
          $set: {
            lease_token: randomUUID(),
            lease_expires_at: new Date(input.at.getTime() + LEASE_MS),
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after', sort: { pay_at: 1, _id: 1 } },
      )
      .lean()
      .exec()) as unknown as MongoScheduledRewardRow | null;
    return row ? toPortRow(row) : null;
  }

  async keyHeldElsewhere(input: {
    userId: string;
    idempotencyKey: string;
  }): Promise<boolean> {
    const record = await this.walletAdjustmentModel
      .findOne(
        {
          user_id: new Types.ObjectId(input.userId),
          idempotency_key: input.idempotencyKey,
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    if (record) return true;
    const conversion = await this.conversionModel
      .findOne({ reward_idempotency_key: input.idempotencyKey }, { _id: 1 })
      .lean()
      .exec();
    return conversion !== null;
  }

  async payClaimed(input: {
    payout: ScheduledRewardPayoutRow;
    recordId: string;
    late: boolean;
    paidAt: Date;
    effect: WalletAdjustmentEffect;
    activity: AppendActivityInput;
  }): Promise<{ created: boolean }> {
    const scheduledOid = new Types.ObjectId(input.payout.id);
    const recordOid = new Types.ObjectId(input.recordId);
    const { created } = await commitWalletAdjustmentWithOutcome(
      {
        userModel: this.userModel,
        walletAdjustmentModel: this.walletAdjustmentModel,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId: input.payout.user_id,
        effect: input.effect,
        actor: { id: input.payout.admin_id, label: input.payout.admin_name },
        idempotencyKey: input.payout.idempotency_key,
        adjustmentId: recordOid,
        scheduledPayout: {
          scheduled_id: scheduledOid,
          pay_at: input.payout.pay_at,
          late: input.late,
        },
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite: async (session: ClientSession) => {
          const held = await this.conversionModel
            .findOne(
              { reward_idempotency_key: input.payout.idempotency_key },
              { _id: 1 },
            )
            .session(session)
            .lean()
            .exec();
          if (held) {
            throw new ConflictException({
              code: KEY_HELD_BY_CONVERSION,
              message:
                'This key already names a reward conversion. Nothing was credited.',
            });
          }
          await assertRewardKeyNotReleased(
            this.rewardKeyReleaseModel,
            input.payout.idempotency_key,
            session,
          );
          const moved = await this.scheduledRewardModel
            .findOneAndUpdate(
              {
                _id: scheduledOid,
                status: 'scheduled',
                lease_token: input.payout.lease_token,
              },
              {
                $set: {
                  status: 'paid',
                  record_id: recordOid,
                  late: input.late,
                  settled_at: input.paidAt,
                },
                $unset: { lease_token: 1, lease_expires_at: 1 },
              },
              { session },
            )
            .lean()
            .exec();
          if (!moved) throw new ScheduledPayoutNoLongerOursError();
        },
        activity: () => input.activity,
      },
    );
    return { created };
  }

  async readAfterFailedCredit(
    scheduledId: string,
  ): Promise<ScheduledRewardStoredState | null> {
    const current = (await this.scheduledRewardModel
      .findOne({ _id: new Types.ObjectId(scheduledId) })
      .lean()
      .exec()) as unknown as {
      status?: string;
      record_id?: unknown;
      lease_token?: string;
    } | null;
    if (!current || typeof current.status !== 'string') return null;
    return {
      status: current.status,
      ...(current.record_id ? { record_id: String(current.record_id) } : {}),
      ...(current.lease_token ? { lease_token: current.lease_token } : {}),
    };
  }

  async releaseLease(input: {
    scheduledId: string;
    leaseToken: string;
  }): Promise<void> {
    await this.scheduledRewardModel
      .updateOne(
        {
          _id: new Types.ObjectId(input.scheduledId),
          status: 'scheduled',
          lease_token: input.leaseToken,
        },
        { $unset: { lease_token: 1, lease_expires_at: 1 } },
      )
      .exec();
  }

  async closeOut(input: {
    scheduledId: string;
    leaseToken: string;
    status: 'not_given' | 'failed';
    settledAt: Date;
    notGivenCode?: AdminV2RewardScheduleNotGivenCode;
    activity: AppendActivityInput;
  }): Promise<boolean> {
    const fields = {
      status: input.status,
      settled_at: input.settledAt,
      ...(input.notGivenCode ? { not_given_code: input.notGivenCode } : {}),
    };
    const session = await this.connection.startSession();
    let closed = false;
    try {
      await session.withTransaction(async () => {
        closed = false;
        const moved = await this.scheduledRewardModel
          .findOneAndUpdate(
            {
              _id: new Types.ObjectId(input.scheduledId),
              status: 'scheduled',
              lease_token: input.leaseToken,
            },
            {
              $set: fields,
              $unset: { lease_token: 1, lease_expires_at: 1 },
            },
            { session },
          )
          .lean()
          .exec();
        if (!moved) return;
        await this.adminActivity.appendRequired(input.activity, session);
        closed = true;
      });
    } finally {
      await session.endSession();
    }
    return closed;
  }
}

export const SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER: FactoryProvider<ScheduledRewardPayoutPort> =
  {
    provide: ScheduledRewardPayoutPort,
    useFactory: (
      pgPool: Pool | null | undefined,
      scheduledRewardModel: Model<ScheduledReward> | undefined,
      userModel: Model<User> | undefined,
      walletAdjustmentModel: Model<WalletAdjustment> | undefined,
      conversionModel: Model<Conversion> | undefined,
      connection: Connection | undefined,
      adminActivity: AdminActivityService | undefined,
      rewardKeyReleaseModel: Model<RewardKeyRelease> | undefined,
    ) => {
      if (resolveDataStoreConfig().store === 'postgres') {
        if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        return new PostgresScheduledRewardPayoutAdapter(pgPool);
      }
      if (
        !scheduledRewardModel ||
        !userModel ||
        !walletAdjustmentModel ||
        !conversionModel ||
        !connection ||
        !adminActivity
      ) {
        throw new Error(
          'MongoScheduledRewardPayoutAdapter requires Mongoose models, connection, and AdminActivityService.',
        );
      }
      return new MongoScheduledRewardPayoutAdapter(
        scheduledRewardModel,
        userModel,
        walletAdjustmentModel,
        conversionModel,
        connection,
        adminActivity,
        rewardKeyReleaseModel,
      );
    },
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(ScheduledReward.name), optional: true },
      { token: getModelToken(User.name), optional: true },
      { token: getModelToken(WalletAdjustment.name), optional: true },
      { token: getModelToken(Conversion.name), optional: true },
      { token: getConnectionToken(), optional: true },
      { token: AdminActivityService, optional: true },
      { token: getModelToken(RewardKeyRelease.name), optional: true },
    ],
  };
