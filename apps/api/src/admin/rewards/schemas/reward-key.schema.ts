import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_KEY_MAX_LENGTH,
  ADMIN_V2_REWARD_KEY_REFUSAL_CODES,
  ADMIN_V2_REWARD_KEY_RELEASE_REASON_MAX_LENGTH,
  type AdminV2RewardKeyRefusalCode,
} from '@gogocash/contracts';

/** Which give refused the key. */
export const REWARD_KEY_REFUSAL_SOURCES = ['single', 'list'] as const;
export type RewardKeyRefusalSource =
  (typeof REWARD_KEY_REFUSAL_SOURCES)[number];

/**
 * #5484: a reward key the server refused, the first refusal only. Written
 * after the refused grant's transaction aborted, so it is the server's own
 * record of who asked for a reward that never paid (`actor_id`, from the
 * session) and of the member it named. A release reads the asker and the
 * member from here, never from the request.
 *
 * `autoIndex: false`, the repo rule for a new collection: the unique index is
 * built by `ensureRewardKeyIndexes` before the first record is written.
 * Kept for good: the audit trail of every refused reward key.
 */
@Schema({
  collection: 'reward_key_refusals',
  timestamps: false,
  autoIndex: false,
})
export class RewardKeyRefusal {
  /** The single give's Idempotency-Key or a list row's key. Unique. */
  @Prop({
    required: true,
    trim: true,
    maxlength: ADMIN_V2_REWARD_KEY_MAX_LENGTH,
  })
  idempotency_key: string;

  /** The member the refused send named. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  /** The admin who sent it: the session subject, never a body value. */
  @Prop({ required: true })
  actor_id: string;

  @Prop({ required: true })
  actor_label: string;

  @Prop({
    required: true,
    type: String,
    enum: ADMIN_V2_REWARD_KEY_REFUSAL_CODES,
  })
  code: AdminV2RewardKeyRefusalCode;

  @Prop({ required: true, type: String, enum: REWARD_KEY_REFUSAL_SOURCES })
  source: RewardKeyRefusalSource;

  @Prop({ required: true, type: Date })
  createdAt: Date;
}

export const RewardKeyRefusalSchema =
  SchemaFactory.createForClass(RewardKeyRefusal);

RewardKeyRefusalSchema.index(
  { idempotency_key: 1 },
  { name: 'uniq_reward_key_refusal_key', unique: true },
);

/**
 * #5484: a released reward key, voided for good. Inserted in the release's
 * transaction, after the member lock and the proof that nothing was recorded
 * under the key; every reward grant reads it after its own member lock and
 * refuses the key. The unique index on the key makes a second release of the
 * same key fail in the database.
 *
 * `autoIndex: false`: `ensureRewardKeyIndexes` builds the unique index before
 * the first release. Kept for good: the audit trail of every release.
 */
@Schema({
  collection: 'reward_key_releases',
  timestamps: true,
  autoIndex: false,
})
export class RewardKeyRelease {
  @Prop({
    required: true,
    trim: true,
    maxlength: ADMIN_V2_REWARD_KEY_MAX_LENGTH,
  })
  idempotency_key: string;

  /** The member of the refusal record. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  /** The refusal the release was made on. */
  @Prop({
    required: true,
    type: String,
    enum: ADMIN_V2_REWARD_KEY_REFUSAL_CODES,
  })
  refusal_code: AdminV2RewardKeyRefusalCode;

  /** The admin who asked for the reward, from the refusal record. */
  @Prop({ required: true })
  asked_by_id: string;

  @Prop({ required: true })
  asked_by: string;

  /** The money approver who released it: the session subject. */
  @Prop({ required: true })
  released_by_id: string;

  @Prop({ required: true })
  released_by: string;

  @Prop({
    required: true,
    trim: true,
    maxlength: ADMIN_V2_REWARD_KEY_RELEASE_REASON_MAX_LENGTH,
  })
  reason: string;

  @Prop({ required: true, type: Date })
  released_at: Date;
}

export const RewardKeyReleaseSchema =
  SchemaFactory.createForClass(RewardKeyRelease);

RewardKeyReleaseSchema.index(
  { idempotency_key: 1 },
  { name: 'uniq_reward_key_release_key', unique: true },
);

const indexReady = new WeakMap<object, Promise<void>>();

/**
 * Builds a key collection's unique index once per model (as
 * `ensureScheduledRewardIndexes`). Rejects when the build fails, and the next
 * call tries again, so nothing is written before the unique index exists.
 */
export async function ensureRewardKeyIndexes(model: {
  createIndexes(): Promise<unknown>;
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
