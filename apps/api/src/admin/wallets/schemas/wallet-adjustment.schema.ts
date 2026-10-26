import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  REWARD_KINDS,
  REWARD_REFERENCE_MAX,
  type RewardKind,
} from '../../rewards/reward-record';
import { COMPENSATION_PARTNERS } from '../../rewards/compensation-order';

export type WalletAdjustmentDocument = HydratedDocument<WalletAdjustment>;

/**
 * #3114: the partner order a compensation pays for. Written once, on the
 * compensation credit, and read by the grant check, the ingest hold and the
 * claim-attach. Shop and partner are for the books; `order_number_key` is the
 * match key.
 */
@Schema({ _id: false })
export class CompensationOrder {
  @Prop({ required: true, type: String, enum: COMPENSATION_PARTNERS })
  partner: (typeof COMPENSATION_PARTNERS)[number];

  @Prop({ required: true, type: Number, min: 1 })
  shop_offer_id: number;

  @Prop({ required: true, type: Number, min: 1 })
  shop_merchant_id: number;

  @Prop({ required: true, trim: true, maxlength: 200 })
  shop_name: string;

  @Prop({ required: true, trim: true, maxlength: 64 })
  order_number: string;

  @Prop({ required: true, trim: true, maxlength: 64 })
  order_number_key: string;
}

export const CompensationOrderSchema =
  SchemaFactory.createForClass(CompensationOrder);

@Schema({ timestamps: true })
export class WalletAdjustment {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  user_id: Types.ObjectId;

  @Prop({ required: true, enum: ['credit', 'debit'] })
  type: 'credit' | 'debit';

  @Prop({ required: true, type: Number, min: 0.000001, max: 100_000_000 })
  amount: number;

  @Prop({ default: 'USD', enum: ['THB', 'USD'], uppercase: true, trim: true })
  currency: 'THB' | 'USD';

  @Prop({ required: true, trim: true, maxlength: 500 })
  reason: string;

  /**
   * #3483: giveaway, prize or compensation. Absent on debits and on credits
   * written before the reward record existed.
   */
  @Prop({
    type: String,
    required: false,
    enum: REWARD_KINDS,
    trim: true,
    lowercase: true,
  })
  reward_kind?: RewardKind;

  /**
   * #3483: what the reward refers to (partner and order number for a
   * compensation). Absent when the grant has none.
   */
  @Prop({
    type: String,
    required: false,
    trim: true,
    maxlength: REWARD_REFERENCE_MAX,
  })
  reference?: string;

  /**
   * #3114: the order a compensation pays for. Absent on every other credit and
   * on compensations written before the link existed. No index on purpose: the
   * lookups filter on `user_id`, which already has one, and a deploy never builds
   * indexes.
   */
  @Prop({ type: CompensationOrderSchema, required: false })
  compensation_order?: CompensationOrder;

  @Prop({ required: true })
  admin_id: string;

  @Prop({ required: true })
  admin_name: string;

  @Prop({ required: true, trim: true, maxlength: 128 })
  idempotency_key: string;

  @Prop({ required: true, trim: true, lowercase: true, maxlength: 64 })
  idempotency_effect_hash: string;
}

export const WalletAdjustmentSchema =
  SchemaFactory.createForClass(WalletAdjustment);

WalletAdjustmentSchema.index(
  { user_id: 1, idempotency_key: 1 },
  {
    name: 'uniq_wallet_adjustment_user_command',
    unique: true,
    partialFilterExpression: {
      idempotency_key: { $exists: true, $type: 'string', $gt: '' },
    },
  },
);
