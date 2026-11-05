import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_CURRENCIES,
  ADMIN_V2_REWARD_LIST_KINDS,
  ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES,
  ADMIN_V2_REWARD_SCHEDULE_STATUSES,
  type AdminV2RewardCurrency,
  type AdminV2RewardScheduleNotGivenCode,
  type AdminV2RewardScheduleStatus,
} from '@gogocash/contracts';

import type { RewardKind } from '../reward-record';

/**
 * #3504 S2 (BE-12): a later reward payout, kept when a list row's `pay_at`
 * is later than now (packages/contracts/src/admin-v2-rewards.ts). Founder
 * decision A: before its time there is no reward record and no balance
 * change; at its time the worker (ScheduledRewardPayoutService) pays it
 * through the one reward record writer under the same key and effect hash,
 * and the payout turns `paid` in that credit's transaction. Otherwise it ends
 * `not_given` or `failed`, or an admin cancels it while it is `scheduled`.
 *
 * `autoIndex: false`, the repo rule for a new collection: a deploy never
 * builds indexes. `ensureScheduledRewardIndexes` builds them before the first
 * payout is kept, before the worker's first claim and before a reward key
 * release (#5484). Kept for good: the
 * audit trail of every later payout.
 */
@Schema({
  collection: 'scheduled_rewards',
  timestamps: true,
  autoIndex: false,
})
export class ScheduledReward {
  /** The member it pays. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  /** The list row's key: the paid record's idempotency_key, unique per member here too. */
  @Prop({ required: true, trim: true, maxlength: 128 })
  idempotency_key: string;

  /** The key's effect, pay_at included (walletAdjustmentEffectHash); the paid record carries the same hash. */
  @Prop({ required: true, trim: true, lowercase: true, maxlength: 64 })
  idempotency_effect_hash: string;

  /** giveaway or prize: a list refuses a compensation. */
  @Prop({ required: true, type: String, enum: ADMIN_V2_REWARD_LIST_KINDS })
  reward_kind: RewardKind;

  @Prop({ required: true, trim: true, maxlength: 500 })
  reason: string;

  @Prop({ type: String, required: false, trim: true, maxlength: 200 })
  reference?: string;

  /** Whole minor units (satang, cents), as the contract read the amount text. */
  @Prop({
    required: true,
    type: Number,
    min: 1,
    validate: {
      validator: (value: number) => Number.isSafeInteger(value),
      message: 'amount_minor must be whole minor units',
    },
  })
  amount_minor: number;

  @Prop({ required: true, type: String, enum: ADMIN_V2_REWARD_CURRENCIES })
  currency: AdminV2RewardCurrency;

  /** When it pays (UTC). */
  @Prop({ required: true, type: Date })
  pay_at: Date;

  @Prop({
    required: true,
    type: String,
    enum: ADMIN_V2_REWARD_SCHEDULE_STATUSES,
    default: 'scheduled',
  })
  status: AdminV2RewardScheduleStatus;

  /** The admin who scheduled it: the paid record's Given by. */
  @Prop({ required: true })
  admin_id: string;

  @Prop({ required: true })
  admin_name: string;

  /** Tries the worker took; after the fifth failed try it is `failed`. */
  @Prop({ required: true, type: Number, min: 0, default: 0 })
  attempts: number;

  /** The worker holding it, and until when. */
  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  /** Set once paid: the reward record it wrote. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  record_id?: Types.ObjectId;

  /** Set once paid: paid more than 5 minutes after pay_at. */
  @Prop({ type: Boolean, required: false })
  late?: boolean;

  /** Set on `not_given`. */
  @Prop({
    type: String,
    required: false,
    enum: ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES,
  })
  not_given_code?: AdminV2RewardScheduleNotGivenCode;

  /** When it turned paid, not_given or failed. */
  @Prop({ type: Date, required: false })
  settled_at?: Date;

  /** #3504 S2b: set on `cancelled`, when an admin cancelled it before it paid. */
  @Prop({ type: Date, required: false })
  cancelled_at?: Date;

  /** #3504 S2b: the cancelling admin's name, as `admin_name` is the scheduling admin's. */
  @Prop({ type: String, required: false })
  cancelled_by?: string;

  /**
   * #3504 S2b: the cancelling admin's id, a string like `admin_id` (the
   * session subject). Not a member id, so no merge row and no ObjectId path.
   */
  @Prop({ type: String, required: false })
  cancelled_by_id?: string;

  /** #3504 S2b: why, trimmed, 1 to 200 characters. */
  @Prop({
    type: String,
    required: false,
    trim: true,
    maxlength: ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  })
  cancel_reason?: string;
}

export const ScheduledRewardSchema =
  SchemaFactory.createForClass(ScheduledReward);

ScheduledRewardSchema.index(
  { user_id: 1, idempotency_key: 1 },
  { name: 'uniq_scheduled_reward_user_key', unique: true },
);
ScheduledRewardSchema.index(
  { status: 1, pay_at: 1, _id: 1 },
  { name: 'scheduled_reward_due' },
);
/**
 * #5484 review: a reward key release proves no later payout holds the key for
 * ANY member, a read on the key alone. Built with the two above by
 * `ensureScheduledRewardIndexes`, which the release also calls first.
 */
ScheduledRewardSchema.index(
  { idempotency_key: 1 },
  { name: 'scheduled_reward_idempotency_key' },
);

const indexReady = new WeakMap<object, Promise<void>>();

/**
 * Builds both indexes once per model (copied from member-merge-write.ts).
 * Rejects when the build fails, and the next call tries again, so nothing is
 * kept or paid before the unique index exists.
 */
export async function ensureScheduledRewardIndexes(model: {
  createIndexes(): Promise<void>;
}): Promise<void> {
  let ready = indexReady.get(model);
  if (!ready) {
    ready = model.createIndexes().then(() => undefined);
    indexReady.set(model, ready);
  }
  try {
    await ready;
  } catch (error) {
    indexReady.delete(model);
    throw error;
  }
}
