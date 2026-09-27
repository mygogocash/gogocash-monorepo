import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  MAX_DAILY_CHECKIN_BOOST_POINTS,
  REWARDED_AD_PLACEMENTS,
  type RewardedAdPlacementId,
} from '../rewarded-ads-enabled';

export const REWARDED_AD_PERMIT_COLLECTION = 'rewarded_ad_permits';

export type RewardedAdPermitStatus = 'issued' | 'consumed' | 'expired';

export type RewardedAdPermitDocument = HydratedDocument<RewardedAdPermit>;

@Schema({ collection: REWARDED_AD_PERMIT_COLLECTION, timestamps: true })
// autoIndex stays ON: this is a new empty collection and the unique issued
// permit / SSV transaction fences must exist before the first mint. Same
// choice as WithdrawSchema — a migration would race the first SSV.
export class RewardedAdPermit {
  @Prop({ type: String, required: true })
  permit_id: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  // Every stored permit already carries one of these; the enum only refuses a
  // new write with an unknown placement.
  @Prop({ type: String, required: true, enum: [...REWARDED_AD_PLACEMENTS] })
  placement_id: RewardedAdPlacementId;

  @Prop({
    type: String,
    required: true,
    enum: ['issued', 'consumed', 'expired'],
  })
  status: RewardedAdPermitStatus;

  @Prop({ type: String, required: true })
  day_key: string;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  @Prop({ type: String, required: false })
  ssv_transaction_id?: string;

  @Prop({ type: String, required: false })
  point_idempotency_key?: string;

  /**
   * Daily Rewards boost only: the points this permit may mint, snapshotted at
   * issue as `min(base, 50 − base)` for `day_key`. The SSV mints this value,
   * never a re-quote, so a callback landing after Bangkok midnight still pays
   * the day the ad was earned on.
   */
  @Prop({
    type: Number,
    required: false,
    min: 1,
    max: MAX_DAILY_CHECKIN_BOOST_POINTS,
    validate: {
      validator: (value: unknown) =>
        value === undefined || value === null || Number.isInteger(value),
      message: 'boost_points must be an integer',
    },
  })
  boost_points?: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RewardedAdPermitSchema =
  SchemaFactory.createForClass(RewardedAdPermit);

RewardedAdPermitSchema.index(
  { permit_id: 1 },
  { name: 'uniq_rewarded_ad_permit_id', unique: true },
);

RewardedAdPermitSchema.index(
  { user_id: 1 },
  {
    name: 'uniq_rewarded_ad_issued_permit_per_user',
    unique: true,
    partialFilterExpression: { status: 'issued' },
  },
);

RewardedAdPermitSchema.index(
  { ssv_transaction_id: 1 },
  {
    name: 'uniq_rewarded_ad_ssv_transaction_id',
    unique: true,
    partialFilterExpression: {
      ssv_transaction_id: { $type: 'string', $gt: '' },
    },
  },
);

RewardedAdPermitSchema.index({ user_id: 1, day_key: 1, status: 1 });

// Daily Rewards boost (D4): at most one CONSUMED boost per member per Bangkok
// day. The consume update in the SSV callback is what hits this fence, so two
// callbacks racing for one day mint once. New placement, so no existing
// document matches the partial filter and the build cannot conflict.
RewardedAdPermitSchema.index(
  { user_id: 1, day_key: 1 },
  {
    name: 'uniq_rewarded_ad_boost_consumed_per_user_day',
    unique: true,
    partialFilterExpression: {
      placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
      status: 'consumed',
    },
  },
);
