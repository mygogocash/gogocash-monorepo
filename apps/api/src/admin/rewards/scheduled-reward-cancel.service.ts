import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
  ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
  ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
  fromMinorUnits,
} from '@gogocash/contracts';

import { User } from 'src/user/schemas/user.schema';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { scheduledRewardRow, type RewardHistoryRow } from './rewards.service';
import { ScheduledReward } from './schemas/scheduled-reward.schema';

const REWARD_ALREADY_PAID = 'REWARD_ALREADY_PAID';
const REWARD_NOT_SCHEDULED = 'REWARD_NOT_SCHEDULED';
/** A later payout's id: 24 hex, either case (the contract's check). */
const SCHEDULED_ID = /^[0-9a-f]{24}$/i;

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

/**
 * #3504 S2b (BE-12), founder decision A (1 Nov 2026): a later payout can be
 * cancelled until it pays. `POST /admin/rewards/scheduled/:id/cancel`, in the
 * contract's order (packages/contracts/src/admin-v2-rewards.ts): head office,
 * the id, the reason, an unknown id, then the state. One transaction moves
 * `scheduled -> cancelled` and writes its `reward.schedule_cancelled` row; it
 * writes no money. A cancel racing the worker is decided on the payout
 * document: the worker flips `scheduled -> paid` inside its credit's
 * transaction, so the two writes conflict and exactly one commits; the other
 * sees the result (the worker rolls its credit back; the cancel answers 409
 * `REWARD_ALREADY_PAID`). No switch: a cancel only stops a payout, so it
 * works while REWARD_SCHEDULE_ENABLED is off.
 */
@Injectable()
export class ScheduledRewardCancelService {
  constructor(
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async cancel(
    id: unknown,
    reason: unknown,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<RewardHistoryRow> {
    assertMintingIsHq(access);
    if (typeof id !== 'string' || !SCHEDULED_ID.test(id)) {
      throw new BadRequestException(ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE);
    }
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (
      text.length === 0 ||
      text.length > ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH
    ) {
      throw new BadRequestException(ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE);
    }
    const scheduledId = new Types.ObjectId(id);
    const answer: { row?: RewardHistoryRow } = {};
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        answer.row = undefined;
        const moved = (await this.scheduledRewardModel
          .findOneAndUpdate(
            { _id: scheduledId, status: 'scheduled' },
            {
              $set: {
                status: 'cancelled',
                cancelled_at: now,
                cancelled_by: actor.label,
                cancelled_by_id: actor.id,
                cancel_reason: text,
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
            throw new NotFoundException(
              ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
            );
          }
          if (current.status === 'paid') {
            throw new ConflictException({
              code: REWARD_ALREADY_PAID,
              message: ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
            });
          }
          throw new ConflictException({
            code: REWARD_NOT_SCHEDULED,
            message: ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
          });
        }
        await this.adminActivity.appendRequired(
          cancelledActivity(moved, actor, text),
          session,
        );
        const member = await this.userModel
          .findOne({ _id: moved.user_id }, { username: 1 })
          .session(session)
          .lean()
          .exec();
        answer.row = scheduledRewardRow(
          moved as unknown as Record<string, unknown>,
          member as { username?: unknown } | null,
        );
      });
    } finally {
      await session.endSession();
    }
    if (!answer.row) {
      throw new ConflictException('Scheduled reward cancel was not committed');
    }
    return answer.row;
  }
}
