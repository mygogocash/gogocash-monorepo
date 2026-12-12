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

  /**
   * Double reward only (`placement_id: 'double_reward'`): the allowlisted
   * source (`daily_checkin` | `quest_task`) and the grant identity being
   * doubled (`rewarded-ads-double.ts`), fixed when the permit is issued.
   */
  @Prop({ type: String, required: false })
  grant_source?: string;

  @Prop({ type: String, required: false })
  grant_key?: string;

  /**
   * Points the permit pays, fixed when its SSV callback consumes it (a
   * double's is re-resolved then). A daily-bonus permit consumed before the
   * amount was stored has none.
   */
  @Prop({ type: Number, required: false })
  reward_points?: number;

  /**
   * When the consumed permit's points write was found finished. A consumed
   * permit without it may still owe its points: the settlement sweep
   * (`RewardedAdsService.settleUnsettledPermits`) finishes it under the
   * permit's ledger key.
   */
  @Prop({ type: Date, required: false })
  points_settled_at?: Date;

  /**
   * Why a settled permit ended without its points, or with points a person
   * must check (`PermitSettledReason`). Written with the first settle mark;
   * absent on a permit paid in full.
   */
  @Prop({ type: String, required: false })
  points_settled_reason?: string;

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

/**
 * The settlement sweep's page read (`findUnsettled`, #9046 review): the
 * equality fields, then its sort, so a page reads only unsettled consumed
 * permits in order, however much settled history the collection keeps.
 * Postgres has the same read's partial index (migration 0067).
 */
RewardedAdPermitSchema.index(
  { status: 1, points_settled_at: 1, updatedAt: 1, permit_id: 1 },
  { name: 'idx_rewarded_ad_permit_unsettled' },
);

/**
 * One consumed permit per doubled grant: the fence that stops two permits for
 * the same grant from both minting, even if their SSV callbacks race. Partial
 * on `consumed`, so issued and expired permits for the grant never collide,
 * and on a non-empty string, so daily-bonus permits (no grant) never enter it.
 */
RewardedAdPermitSchema.index(
  { grant_key: 1 },
  {
    name: 'uniq_rewarded_ad_consumed_grant',
    unique: true,
    partialFilterExpression: {
      status: 'consumed',
      grant_key: { $type: 'string', $gt: '' },
    },
  },
);
