import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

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

  @Prop({ type: String, required: true })
  placement_id: string;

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
