import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY =
  'withdraw_fee_waiver_v1' as const;

const satangInteger = {
  message: '{PATH} must be a whole number of satang.',
  validator: (value: unknown) =>
    value === undefined || value === null || Number.isSafeInteger(value),
};

export type GoGoPassBenefitRedemptionDocument =
  HydratedDocument<GoGoPassBenefitRedemption>;

@Schema({
  autoIndex: false,
  collection: 'gogopass_benefit_redemptions',
  timestamps: true,
})
export class GoGoPassBenefitRedemption {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  user_id!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'Membership',
    required: true,
    index: true,
  })
  membership_id!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Withdraw', required: true, index: true })
  withdraw_id!: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    enum: [GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY],
  })
  benefit_key!: typeof GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY;

  @Prop({ type: Date, required: true })
  period_start!: Date;

  @Prop({ type: Date, required: true })
  period_end!: Date;

  @Prop({ type: Number, required: true, min: 1, max: 2 })
  slot!: number;

  @Prop({ type: Number, required: true, min: 0 })
  base_fee!: number;

  @Prop({ type: Number, required: true, min: 0, max: 20 })
  discount_amount!: number;

  @Prop({ type: Number, required: true, min: 0 })
  final_fee!: number;

  /*
   * Integer satang (1 THB = 100), expand phase of brief §5.4: written beside
   * the float fields above on every new redemption and backfilled by
   * `migrate:gogopass-billing-ledger`. Optional until the backfill has run
   * everywhere; the float fields stay authoritative until the switch.
   */
  @Prop({ type: Number, required: false, min: 0, validate: satangInteger })
  base_fee_minor?: number;

  @Prop({
    type: Number,
    required: false,
    min: 0,
    max: 2_000,
    validate: satangInteger,
  })
  discount_minor?: number;

  @Prop({ type: Number, required: false, min: 0, validate: satangInteger })
  final_fee_minor?: number;

  @Prop({ type: String, required: true, default: 'gogopass-v1' })
  policy_version!: 'gogopass-v1';
}

export const GoGoPassBenefitRedemptionSchema = SchemaFactory.createForClass(
  GoGoPassBenefitRedemption,
);

GoGoPassBenefitRedemptionSchema.index(
  { withdraw_id: 1, benefit_key: 1 },
  { name: 'uniq_gogopass_withdraw_benefit', unique: true },
);

GoGoPassBenefitRedemptionSchema.index(
  { user_id: 1, benefit_key: 1, period_start: 1, slot: 1 },
  { name: 'uniq_gogopass_monthly_benefit_slot', unique: true },
);

GoGoPassBenefitRedemptionSchema.index(
  {
    user_id: 1,
    benefit_key: 1,
    period_start: 1,
  },
  { name: 'gogopass_monthly_benefit_usage' },
);
