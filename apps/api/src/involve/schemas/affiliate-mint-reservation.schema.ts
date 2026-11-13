import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const AFFILIATE_MINT_RESERVATION_COLLECTION =
  'affiliate_mint_reservations';
export const AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX =
  'affiliate_mint_reservation_safe_expiry_v1';
export const AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX =
  'affiliate_mint_reservation_safe_expiry_v2';
export const AFFILIATE_MINT_RESERVATION_TTL_INDEX =
  'affiliate_mint_reservation_safe_expiry_v3';
export const AFFILIATE_MINT_RESERVATION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/**
 * Supports the stuck-reservation sweep and admin list, both of which filter
 * on `{ status: 'provider_started', lease_expires_at: <= cutoff }` (the sweep
 * additionally excludes `ops_alerted_at`, which the admin list does not, so
 * this is the field order the sweep's query needs: equality, then the
 * range/sort field, then the existence check — see
 * `StuckMintReservationAlertService.sweepAndAlert` and
 * `StuckReservationAdminService.listStuck`).
 *
 * Declared here for schema/tooling visibility only. This schema has
 * `autoIndex: false`, so this declaration is inert on its own — it is created
 * explicitly by `InvolveService.ensureStuckReservationSweepIndex`, same as
 * the retention TTL index above.
 */
export const AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX =
  'affiliate_mint_reservation_stuck_sweep_v1';

export type AffiliateMintReservationStatus =
  | 'reserved'
  | 'pre_mint_failed'
  | 'provider_started'
  | 'provider_rejected'
  | 'provider_succeeded'
  | 'committed';

/** Why a reservation entered `pre_mint_failed` (safe to reclaim). */
export type AffiliateMintReservationFailureCode =
  | 'upstream_auth_failed'
  | 'provider_program_unavailable'
  | 'provider_offer_not_found'
  | 'provider_rate_limited'
  | 'provider_rejected'
  /**
   * #2153 — the provider answered, we refused its tracking host. Distinct from
   * `provider_rejected` (the provider itself refused) because the defect is
   * ours: an allowlist that does not yet carry a host Involve legitimately
   * uses. Recorded so a brand failing this way is greppable rather than
   * indistinguishable from a provider outage.
   */
  | 'provider_untrusted_tracking_url';

export type AffiliateMintReservationDocument =
  HydratedDocument<AffiliateMintReservation>;

@Schema({
  collection: AFFILIATE_MINT_RESERVATION_COLLECTION,
  autoIndex: false,
})
export class AffiliateMintReservation {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true, enum: ['involve'] })
  source: 'involve';

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: Number, required: true })
  offer_id: number;

  @Prop({ type: Number, required: true })
  merchant_id: number;

  @Prop({ type: String, required: true })
  destination_hash: string;

  @Prop({ type: String, required: true })
  destination_url: string;

  @Prop({
    type: String,
    required: true,
    enum: [
      'reserved',
      'pre_mint_failed',
      'provider_started',
      'provider_rejected',
      'provider_succeeded',
      'committed',
    ],
  })
  status: AffiliateMintReservationStatus;

  @Prop({ type: String, required: true })
  owner_token: string;

  @Prop({ type: String, required: true })
  attempt_token: string;

  @Prop({ type: Date, required: true })
  lease_expires_at: Date;

  @Prop({ type: Date })
  provider_started_at?: Date;

  @Prop({ type: Date })
  provider_succeeded_at?: Date;

  @Prop({ type: Date })
  provider_rejected_at?: Date;

  @Prop({ type: Number })
  provider_status_code?: number;

  @Prop({ type: Date })
  committed_at?: Date;

  @Prop({ type: Date })
  pre_mint_failed_at?: Date;

  @Prop({
    type: String,
    enum: [
      'upstream_auth_failed',
      'provider_program_unavailable',
      'provider_offer_not_found',
      'provider_rate_limited',
      'provider_rejected',
      'provider_untrusted_tracking_url',
    ],
  })
  failure_code?: AffiliateMintReservationFailureCode;

  @Prop({ type: String })
  tracked_deeplink?: string;

  /**
   * Present only while provider work has not started or after safe completion.
   * Mongo's partial TTL predicate is a second guard against ever deleting an
   * uncertain provider-started result.
   */
  @Prop({ type: Date })
  expires_at?: Date;

  @Prop({ type: Date, required: true })
  created_at: Date;

  @Prop({ type: Date, required: true })
  updated_at: Date;

  /**
   * Set once an ops alert has announced this stuck reservation. Absent means
   * "not yet announced", which is exactly what the sweep queries for. Written
   * only AFTER a successful dispatch so a crashed run is retried next pass.
   */
  @Prop({ type: Date, required: false })
  ops_alerted_at?: Date;
}

export const AffiliateMintReservationSchema = SchemaFactory.createForClass(
  AffiliateMintReservation,
);

AffiliateMintReservationSchema.index(
  { expires_at: 1 },
  {
    name: AFFILIATE_MINT_RESERVATION_TTL_INDEX,
    expireAfterSeconds: 0,
    partialFilterExpression: {
      status: {
        $in: ['reserved', 'committed', 'pre_mint_failed', 'provider_rejected'],
      },
    },
  },
);

AffiliateMintReservationSchema.index(
  { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
  { name: AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX },
);
