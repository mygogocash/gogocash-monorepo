import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  GOGOPASS_BILLING_EVENT_TYPES,
  GOGOPASS_BILLING_LEDGER_COLLECTION,
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_PERIOD_TYPES,
  type GoGoPassBillingEventType,
  type GoGoPassBillingPeriodType,
} from '../gogopass-billing-ledger.contract';

export type GoGoPassBillingEventDocument =
  HydratedDocument<GoGoPassBillingEvent>;

const integer = {
  message: '{PATH} must be an integer amount of minor units.',
  validator: (value: unknown) =>
    value === undefined || value === null || Number.isSafeInteger(value),
};

/**
 * Immutable billing ledger row (brief §5.3). Every field is written once on
 * insert; there is no update path. Money is signed integer minor units of
 * `currency` (satang for THB), never a float. Indexes are migration-owned
 * (`migrate:gogopass-billing-ledger`), so API boot never races the audit.
 *
 * PDPA: no subscriber attributes, email, phone, storefront country or receipt
 * data. `user_id`/`app_user_id` are the only member link and are unset on
 * account erasure (GoGoPassAccountLifecycleService).
 */
@Schema({
  autoIndex: false,
  collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
  timestamps: { createdAt: true, updatedAt: false },
})
export class GoGoPassBillingEvent {
  @Prop({ type: String, required: true, immutable: true, enum: ['revenuecat'] })
  provider!: 'revenuecat';

  @Prop({ type: String, required: true, immutable: true, enum: ['reported'] })
  verification!: 'reported';

  @Prop({
    type: String,
    required: true,
    immutable: true,
    trim: true,
    maxlength: 255,
  })
  event_id!: string;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    trim: true,
    maxlength: 128,
  })
  provider_event_type!: string;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    enum: GOGOPASS_BILLING_EVENT_TYPES,
  })
  event_type!: GoGoPassBillingEventType;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    match: /^[a-z0-9_]{1,32}$/,
  })
  store!: string;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    trim: true,
    maxlength: 262,
  })
  store_transaction_id!: string;

  @Prop({ type: String, immutable: true, trim: true, maxlength: 255 })
  original_transaction_id?: string;

  @Prop({ type: String, immutable: true, trim: true, maxlength: 255 })
  product_id?: string;

  @Prop({ type: String, immutable: true, trim: true, maxlength: 255 })
  new_product_id?: string;

  @Prop({ type: String, immutable: true, enum: GOGOPASS_BILLING_PERIOD_TYPES })
  period_type?: GoGoPassBillingPeriodType;

  @Prop({ type: String, immutable: true, enum: ['production', 'sandbox'] })
  environment?: 'production' | 'sandbox';

  @Prop({ type: Number, immutable: true, validate: integer })
  price_minor?: number;

  @Prop({ type: String, immutable: true, match: /^[A-Z]{3}$/ })
  currency?: string;

  @Prop({ type: String, immutable: true, match: /^[a-z0-9_]{1,64}$/ })
  reason?: string;

  @Prop({ type: Boolean, immutable: true })
  is_family_share?: boolean;

  @Prop({ type: Date, immutable: true })
  purchased_at?: Date;

  @Prop({ type: Date, immutable: true })
  expires_at?: Date;

  @Prop({ type: Date, required: true, immutable: true })
  observed_at!: Date;

  @Prop({ type: Date, required: true, immutable: true })
  received_at!: Date;

  /** Pseudonymous RevenueCat id; unset on account erasure. */
  @Prop({ type: String, trim: true, maxlength: 255 })
  app_user_id?: string;

  /** Member link; unset on account erasure. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  user_id?: Types.ObjectId;
}

export const GoGoPassBillingEventSchema =
  SchemaFactory.createForClass(GoGoPassBillingEvent);

for (const required of GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES) {
  GoGoPassBillingEventSchema.index(
    { ...required.key },
    {
      name: required.name,
      ...(required.unique ? { unique: true } : {}),
      ...(required.partialFilterExpression
        ? { partialFilterExpression: { ...required.partialFilterExpression } }
        : {}),
    },
  );
}
