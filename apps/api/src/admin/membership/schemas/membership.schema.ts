import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type MembershipDocument = HydratedDocument<Membership>;

/*
 * Id paths use `MongooseSchema.Types.ObjectId`, never the bson class
 * `Types.ObjectId`: @nestjs/mongoose 12 turns the class into an empty nested
 * definition, so the path silently becomes Mixed and a string id in a filter
 * (every GoGoPass benefit filter holds the tier id as a string) matches no
 * stored ObjectId. Stored values are ObjectIds either way; only query and
 * write casting change. membership.schema.spec.ts pins it.
 */

@Schema({ _id: false })
export class MembershipEntitlementPeriod {
  @Prop({ type: Date, required: true })
  start_date: Date;

  @Prop({ type: Date, required: true })
  end_date: Date;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: 'MembershipTier',
  })
  tier_id: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  entitlement_id: string;

  @Prop({ type: String, required: true, trim: true })
  product_id: string;

  @Prop({
    type: String,
    required: true,
    enum: ['production', 'sandbox'],
  })
  environment: 'production' | 'sandbox';
}

const MembershipEntitlementPeriodSchema = SchemaFactory.createForClass(
  MembershipEntitlementPeriod,
);

// Both indexes below are GoGoPass correctness fences, not opportunistic query
// optimisations. The controlled migration audits duplicates and legacy same-key
// names before creating them; API boot must not race that process.
@Schema({ timestamps: true, autoIndex: false })
export class Membership {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: 'User',
  })
  user_id: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: 'MembershipTier',
  })
  tier_id: Types.ObjectId;

  @Prop({ type: Date, required: true, default: Date.now })
  tier_assignment_started_at: Date;

  @Prop({ default: 'active' })
  status: string; // active | cancelled | expired

  @Prop({ type: Date, required: true })
  start_date: Date;

  @Prop({ type: Date, required: true })
  end_date: Date;

  @Prop({ type: Date, required: false, default: null })
  cancelled_at: Date;

  @Prop({ type: String, required: false, default: null })
  cancellation_reason: string;

  /** `admin` is the legacy/manual path; RevenueCat rows are provider-managed. */
  @Prop({ type: String, enum: ['admin', 'revenuecat'], default: 'admin' })
  source: 'admin' | 'revenuecat';

  @Prop({ type: String, required: false, trim: true, lowercase: true })
  provider_app_user_id?: string;

  @Prop({ type: String, required: false, trim: true })
  provider_entitlement_id?: string;

  @Prop({ type: String, required: false, trim: true })
  provider_product_id?: string;

  @Prop({ type: String, required: false, trim: true })
  provider_store?: string;

  @Prop({ type: String, required: false, trim: true, match: /^https:\/\// })
  provider_management_url?: string;

  @Prop({
    type: String,
    required: false,
    enum: ['production', 'sandbox'],
  })
  provider_environment?: 'production' | 'sandbox';

  @Prop({ type: String, required: false, trim: true })
  provider_status?: string;

  @Prop({ type: Boolean, required: false })
  will_renew?: boolean;

  /*
   * GoGoPass store period and deferred plan change (brief section 5.2 and
   * 5.6). Expand-only optional fields with no backfill: absent means a paid
   * period and no pending change, and the hourly refresh fills them in.
   */
  @Prop({ type: String, required: false, enum: ['trial', 'intro', 'normal'] })
  provider_period_type?: 'trial' | 'intro' | 'normal';

  /** Allowlisted product a store-deferred change (a downgrade) switches to. */
  @Prop({ type: String, required: false, trim: true })
  provider_pending_product_id?: string;

  /** When the deferred change takes effect: the current period end. */
  @Prop({ type: Date, required: false })
  provider_pending_change_at?: Date;

  @Prop({ type: Date, required: false })
  original_purchase_at?: Date;

  @Prop({ type: Date, required: false })
  last_verified_at?: Date;

  /** RevenueCat response request_date_ms; monotonic projector write fence. */
  @Prop({ type: Date, required: false })
  provider_observed_at?: Date;

  @Prop({ type: Date, required: false })
  benefits_terminated_at?: Date;

  @Prop({ type: [MembershipEntitlementPeriodSchema], default: [] })
  provider_entitlement_periods?: MembershipEntitlementPeriod[];

  @Prop({
    type: String,
    required: false,
    lowercase: true,
    match: /^[a-f0-9]{64}$/,
  })
  provider_snapshot_sha256?: string;
}

export const MembershipSchema = SchemaFactory.createForClass(Membership);

MembershipSchema.index(
  {
    user_id: 1,
  },
  {
    name: 'uniq_membership_user_id',
    unique: true,
  },
);

MembershipSchema.index(
  {
    source: 1,
    provider_environment: 1,
    provider_entitlement_id: 1,
    provider_product_id: 1,
    last_verified_at: 1,
    _id: 1,
  },
  {
    name: 'gogopass_revenuecat_refresh',
    partialFilterExpression: {
      source: 'revenuecat',
      provider_app_user_id: { $type: 'string' },
    },
  },
);
