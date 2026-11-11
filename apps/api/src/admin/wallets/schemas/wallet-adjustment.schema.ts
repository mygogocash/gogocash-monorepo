import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';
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

/**
 * #3107 D3-B: the partner reversal a system line records. `take_back` is the
 * member cashback of an order the partner reversed after it was Confirmed
 * (a debit); `restore` gives the same amount back when the partner confirms the
 * order again (a credit). Written once per episode by `applyPartnerReversal`,
 * never by an admin; `admin_id` reads `system:partner-reversal`.
 */
@Schema({ _id: false })
export class PartnerReversalLine {
  @Prop({ required: true, type: String, enum: ['take_back', 'restore'] })
  kind: 'take_back' | 'restore';

  @Prop({ required: true, type: MongooseSchema.Types.ObjectId })
  conversion_object_id: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 64 })
  conversion_id: string;

  @Prop({ required: true, trim: true, lowercase: true, maxlength: 32 })
  source: string;

  @Prop({ required: true, type: Number, min: 1 })
  episode: number;

  @Prop({ required: true, trim: true, lowercase: true, maxlength: 32 })
  partner_status: string;

  @Prop({
    type: String,
    required: false,
    enum: CONVERSION_REJECTION_REASON_TYPES,
  })
  reason_type?: ConversionRejectionReasonType;

  @Prop({ required: true, trim: true, maxlength: 200 })
  brand: string;

  /**
   * 18B (#4812): set only on a line that takes back or gives back an inviter's
   * referral bonus (`point/referral-bonus-clawback.ts`, `admin_id`
   * `system:referral-bonus-reversal`). On such a line `conversion_object_id`
   * and `conversion_id` name the friend's order, and `brand` reads
   * "Referral bonus", never the friend's shop. Absent on a D3-B line.
   */
  @Prop({ type: String, required: false, enum: ['referral_bonus'] })
  subject?: 'referral_bonus';

  /** 18B (#4812): the referral bonus conversion the line takes back or gives back. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  bonus_conversion_object_id?: Types.ObjectId;

  /**
   * 18B (#4812): on a take-back line, true when the friend's order ended
   * rejected. A final take-back is never given back, and a run that stopped
   * before marking the bonus finishes it as final from this flag.
   */
  @Prop({ type: Boolean, required: false })
  final?: boolean;
}

const PartnerReversalLineSchema =
  SchemaFactory.createForClass(PartnerReversalLine);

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
   * compensation; the support ticket for one not for an order, #4179).
   * Absent when the grant has none.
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

  /**
   * #4179: true on a compensation marked not for an order, whose `reference`
   * is its support ticket; it never carries `compensation_order`. Absent on
   * every other row. No index.
   */
  @Prop({ type: Boolean, required: false })
  not_for_order?: boolean;

  /** #3107 D3-B: set only on a system take-back or restore line. No index. */
  @Prop({ type: PartnerReversalLineSchema, required: false })
  partner_reversal?: PartnerReversalLine;

  @Prop({ required: true })
  admin_id: string;

  @Prop({ required: true })
  admin_name: string;

  @Prop({ required: true, trim: true, maxlength: 128 })
  idempotency_key: string;

  @Prop({ required: true, trim: true, lowercase: true, maxlength: 64 })
  idempotency_effect_hash: string;

  /**
   * #3504 S2: on a reward a later payout paid, the payout
   * (`scheduled_rewards`). Absent on every other row. No index.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  scheduled_id?: Types.ObjectId;

  /** #3504 S2: on a reward a later payout paid, when it was set to pay (UTC). */
  @Prop({ type: Date, required: false })
  pay_at?: Date;

  /** #3504 S2: on a reward a later payout paid, true when paid more than 5 minutes after pay_at. */
  @Prop({ type: Boolean, required: false })
  late?: boolean;
}

export const WalletAdjustmentSchema =
  SchemaFactory.createForClass(WalletAdjustment);

WalletAdjustmentSchema.index(
  { user_id: 1, idempotency_key: 1 },
  {
    name: 'uniq_wallet_adjustment_user_command',
    unique: true,
    partialFilterExpression: {
      idempotency_key: {
        $exists: true,
        $type: 'string',
        $gt: '',
      },
    },
  },
);

/**
 * #5484 review MEDIUM: a reward key release proves that no reward record
 * holds the key for ANY member, because a member merge moves a closed
 * account's records to the kept account (merge slice B2). That read is on
 * the key alone, which the unique index above (member first) cannot serve.
 *
 * Not unique: a key is unique per member only. Not partial, so the planner
 * uses it for any equality read on the key without restating a filter; rows
 * without a key are indexed as null. A non-unique index cannot fail to build.
 * Reaches production through Mongoose autoIndex on connect, as the two
 * indexes above did: this schema does not opt out, and the connection keeps
 * autoIndex at its default. The collection holds admin-written rows only
 * (Add extra cashback, Create Reward records, take-backs), so the build is
 * small; until it ends, the release's read scans the collection, which is
 * slower but just as correct.
 */
WalletAdjustmentSchema.index(
  { idempotency_key: 1 },
  { name: 'wallet_adjustment_idempotency_key' },
);
