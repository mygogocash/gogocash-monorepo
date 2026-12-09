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
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  fromMinorUnits,
} from '@gogocash/contracts';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import { scheduledRewardRow } from './rewards.service';
import {
  ScheduledRewardCancelPort,
  type ScheduledRewardCancelResult,
} from './scheduled-reward-cancel.port';
import { PostgresScheduledRewardCancelAdapter } from './scheduled-reward-cancel.postgres.adapter';
import { ScheduledReward } from './schemas/scheduled-reward.schema';

type ScheduledRewardRow = ScheduledReward & { _id: Types.ObjectId };

function cancelledActivity(
  payout: ScheduledRewardRow,
  actor: AdminActor,
  reason: string,
): AppendActivityInput {
  const amount = fromMinorUnits(payout.amount_minor);
  return {
    actor_type: 'admin',
    actor_id: actor.id,
    actor_label: actor.label,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.cancelled,
    entity_type: 'scheduled_reward',
    entity_id: String(payout._id),
    summary: `Cancelled ${amount} ${payout.currency} ${payout.reward_kind} scheduled for ${payout.pay_at.toISOString()}`,
    metadata: {
      scheduled_id: String(payout._id),
      user_id: String(payout.user_id),
      reward_kind: payout.reward_kind,
      amount,
      currency: payout.currency,
      pay_at: payout.pay_at.toISOString(),
      cancel_reason: reason,
      given_by_id: payout.admin_id,
      given_by: payout.admin_name,
    },
  };
}

@Injectable()
export class MongoScheduledRewardCancelAdapter extends ScheduledRewardCancelPort {
  constructor(
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {
    super();
  }

  async cancelInTransaction(input: {
    scheduledId: string;
    actor: AdminActor;
    reason: string;
    now: Date;
  }): Promise<ScheduledRewardCancelResult> {
    const scheduledId = new Types.ObjectId(input.scheduledId);
    let outcome: ScheduledRewardCancelResult | undefined;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        outcome = undefined;
        const moved = (await this.scheduledRewardModel
          .findOneAndUpdate(
            { _id: scheduledId, status: 'scheduled' },
            {
              $set: {
                status: 'cancelled',
                cancelled_at: input.now,
                cancelled_by: input.actor.label,
                cancelled_by_id: input.actor.id,
                cancel_reason: input.reason,
              },
              $unset: { lease_token: 1, lease_expires_at: 1 },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec()) as unknown as ScheduledRewardRow | null;
        if (!moved) {
          const current = await this.scheduledRewardModel
            .findOne({ _id: scheduledId }, { status: 1 })
            .session(session)
            .lean()
            .exec();
          if (!current) {
            outcome = { kind: 'not_found' };
            return;
          }
          outcome =
            current.status === 'paid'
              ? { kind: 'already_paid' }
              : { kind: 'not_scheduled' };
          return;
        }
        await this.adminActivity.appendRequired(
          cancelledActivity(moved, input.actor, input.reason),
          session,
        );
        const member = await this.userModel
          .findOne({ _id: moved.user_id }, { username: 1 })
          .session(session)
          .lean()
          .exec();
        outcome = {
          kind: 'cancelled',
          row: scheduledRewardRow(
            moved as unknown as Record<string, unknown>,
            member as { username?: unknown } | null,
          ),
        };
      });
    } finally {
      await session.endSession();
    }
    if (!outcome) {
      throw new ConflictException('Scheduled reward cancel was not committed');
    }
    return outcome;
  }
}

export const SCHEDULED_REWARD_CANCEL_PORT_PROVIDER: FactoryProvider<ScheduledRewardCancelPort> =
  {
    provide: ScheduledRewardCancelPort,
    useFactory: (
      pgPool: Pool | null | undefined,
      scheduledRewardModel: Model<ScheduledReward> | undefined,
      userModel: Model<User> | undefined,
      connection: Connection | undefined,
      adminActivity: AdminActivityService | undefined,
    ) => {
      if (resolveDataStoreConfig().store === 'postgres') {
        if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        return new PostgresScheduledRewardCancelAdapter(pgPool);
      }
      if (
        !scheduledRewardModel ||
        !userModel ||
        !connection ||
        !adminActivity
      ) {
        throw new Error(
          'MongoScheduledRewardCancelAdapter requires Mongoose models, connection, and AdminActivityService.',
        );
      }
      return new MongoScheduledRewardCancelAdapter(
        scheduledRewardModel,
        userModel,
        connection,
        adminActivity,
      );
    },
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(ScheduledReward.name), optional: true },
      { token: getModelToken(User.name), optional: true },
      { token: getConnectionToken(), optional: true },
      { token: AdminActivityService, optional: true },
    ],
  };
