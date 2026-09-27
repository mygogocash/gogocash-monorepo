import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type WithdrawFeeCouponDocument = HydratedDocument<WithdrawFeeCoupon>;

export const WITHDRAW_FEE_DISCOUNT_MODES = [
  'fixed',
  'percent',
  'waive',
] as const;
export type WithdrawFeeDiscountMode =
  (typeof WITHDRAW_FEE_DISCOUNT_MODES)[number];

/**
 * Who minted a coupon. Absent means admin-authored (every row that existed
 * before Daily Rewards). Expand-only: add values, never rename or remove.
 */
export const WITHDRAW_FEE_COUPON_SOURCES = ['daily_checkin'] as const;
export type WithdrawFeeCouponSource =
  (typeof WITHDRAW_FEE_COUPON_SOURCES)[number];

@Schema({ collection: 'withdraw_fee_coupons', timestamps: true })
export class WithdrawFeeCoupon {
  @Prop({
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
    index: true,
  })
  code!: string;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ required: false, trim: true })
  description?: string;

  @Prop({
    type: String,
    required: true,
    enum: WITHDRAW_FEE_DISCOUNT_MODES,
  })
  discount_mode!: WithdrawFeeDiscountMode;

  @Prop({ type: Number, required: true, min: 0, default: 0 })
  discount_value!: number;

  @Prop({
    type: String,
    required: true,
    uppercase: true,
    default: 'THB',
    minlength: 3,
    maxlength: 8,
  })
  currency!: string;

  @Prop({ type: Date, required: true })
  start_at!: Date;

  @Prop({ type: Date, required: true })
  end_at!: Date;

  @Prop({ type: Boolean, default: false, index: true })
  disabled!: boolean;

  @Prop({
    type: Number,
    required: false,
    min: 1,
    validate: {
      validator: Number.isInteger,
      message: 'quantity must be an integer',
    },
  })
  quantity?: number;

  @Prop({ type: Number, required: true, min: 0, default: 0 })
  quantity_used!: number;

  @Prop({ type: Boolean, default: true })
  unlimited_quantity!: boolean;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    default: 1,
    validate: {
      validator: Number.isInteger,
      message: 'usage_per_user must be an integer',
    },
  })
  usage_per_user!: number;

  @Prop({ type: [String], default: ['bank_transfer'] })
  applies_to!: string[];

  @Prop({ type: Number, required: false, min: 0 })
  min_withdraw_amount?: number;

  /**
   * Daily Rewards (D6/D7): the only member who may look up, preview or redeem
   * this coupon. Absent on admin-authored coupons, which stay redeemable by
   * any member exactly as before.
   */
  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  assigned_user_id?: Types.ObjectId;

  @Prop({ type: String, required: false, enum: WITHDRAW_FEE_COUPON_SOURCES })
  source?: WithdrawFeeCouponSource;

  /**
   * Issuance idempotency key, `daily_checkin:{userId}:{cycleId}`. Unique where
   * present, so one completed cycle can never mint a second coupon.
   */
  @Prop({ type: String, required: false })
  source_key?: string;
}

export const WithdrawFeeCouponSchema =
  SchemaFactory.createForClass(WithdrawFeeCoupon);

WithdrawFeeCouponSchema.index({ disabled: 1, start_at: 1, end_at: 1 });

// Expand-only indexes for Daily Rewards. No pre-existing document carries
// either field, so neither build can conflict; attest both with listIndexes
// before DAILY_CHECKIN_COUPON_ENABLED turns on.
WithdrawFeeCouponSchema.index(
  { assigned_user_id: 1 },
  { name: 'withdraw_fee_coupon_assigned_user_id', sparse: true },
);
WithdrawFeeCouponSchema.index(
  { source_key: 1 },
  {
    name: 'uniq_withdraw_fee_coupon_source_key',
    unique: true,
    partialFilterExpression: { source_key: { $type: 'string' } },
  },
);
// D8 budget alert: after each issued coupon the claim counts one Bangkok day's
// `{ source: 'daily_checkin', createdAt: { $gte, $lt } }`. Neither unique nor
// partial, so the build cannot fail on existing rows and the planner never has
// to prove a subset; admin-authored rows index under `source: null`.
WithdrawFeeCouponSchema.index(
  { source: 1, createdAt: 1 },
  { name: 'withdraw_fee_coupon_source_created_at' },
);
