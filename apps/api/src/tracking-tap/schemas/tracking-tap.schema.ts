import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  TAP_CLIENT_PLATFORMS,
  TAP_CLIENT_VERSION_MAX_LENGTH,
  TAP_CLIENT_VERSION_PATTERN,
  TapClientPlatform,
} from '../tap-client';
import type { TapOrderState } from '../tap-retention';

/**
 * #2873 — append-only record of every tracking-link tap, successful or not.
 *
 * `deeplinks` keeps successful links only, and the Involve mint ledger keeps one
 * row per member x link whose failure fields a later success wipes. Neither can
 * answer "how many taps failed yesterday, on which shop and partner". This
 * collection can: one row per tap attempt. The tap facts are never updated;
 * only the retention fields (`expires_at`, `retention_*`) change once an order
 * links to the tap (#3109).
 *
 * Readers: the 06:00 ops email (#2878, counts per shop and partner only, never
 * member details) and the backup-partner switch (#2880, per-member history for
 * "same member, same shop, within a short window").
 *
 * Privacy (PDPA): no destination URL, no tracking link, no email, no IP, no
 * error message text, no User-Agent. The member is the internal `user_id`
 * ObjectId, the same pseudonymous key `deeplinks` and the mint ledger already
 * hold. The app build (#3096) is a platform from a fixed list and a numeric
 * version only.
 */
export const TRACKING_TAP_COLLECTION = 'tracking_taps';

/**
 * 90 days: how long a tap that led to no order is kept (#2873, #3109). A
 * failed tap never leads to an order, so every failed tap is kept exactly this
 * long; a tap linked to an order is kept by that order's status instead (see
 * tap-retention.ts).
 */
export const TRACKING_TAP_RETENTION_SECONDS = 90 * 24 * 60 * 60;

/**
 * #3109 — the retention TTL: deletes a row once its `expires_at` has passed.
 * A row with no `expires_at` (linked to a Pending order) is never deleted.
 */
export const TRACKING_TAP_TTL_INDEX = 'tracking_tap_retention_expires_at_v1';
/**
 * The #2873 TTL (90 days after `occurred_at`, whatever the order status).
 * `migrate:tracking-tap-indexes --apply` drops it once the status-based TTL
 * is in place, because it would delete a tap whose order is still Pending.
 */
export const TRACKING_TAP_LEGACY_TTL_INDEX = 'tracking_tap_retention_90d_v1';
export const TRACKING_TAP_RESULT_TIME_INDEX = 'tracking_tap_result_time_v1';
export const TRACKING_TAP_MEMBER_OFFER_TIME_INDEX =
  'tracking_tap_member_offer_time_v1';

/** The six places a tracking link is made (26 Sep 2026 code map). */
export const TRACKING_TAP_FLOWS = [
  'involve_create_affiliate',
  'involve_create_affiliate_ai',
  'affiliate_tracking_link',
  // #2880: the same tap retried through the backup partner.
  'affiliate_tracking_link_backup',
  'involve_xtra_click',
  'involve_manual_click',
  'gototrack_activate',
  'sponsor_go',
] as const;
export type TrackingTapFlow = (typeof TRACKING_TAP_FLOWS)[number];

export type TrackingTapResult = 'success' | 'failure';

/** #3109 — one order this tap led to, and that order's state. */
@Schema({ _id: false, versionKey: false })
export class TrackingTapOrder {
  /** The order's canonical conversion identity (source:account:id). */
  @Prop({ type: String, required: true })
  key: string;

  @Prop({
    type: String,
    required: true,
    enum: ['open', 'confirmed', 'rejected'],
  })
  state: TapOrderState;

  /** When this tap first saw the order in `state`. */
  @Prop({ type: Date, required: true })
  at: Date;
}

export const TrackingTapOrderSchema =
  SchemaFactory.createForClass(TrackingTapOrder);

export type TrackingTapDocument = HydratedDocument<TrackingTap>;

// `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
// TTL and read indexes below are created out of band by
// `npm run migrate:tracking-tap-indexes` (tracking-tap-index.migration.ts),
// which can run before the first row exists. Until it has run, rows do not
// expire, so it is a deploy step, not an optional one. Since #3109 it also
// stamps `expires_at` on rows written before that field existed and then drops
// the old 90-day `occurred_at` TTL, which ignored the order status.
@Schema({
  collection: TRACKING_TAP_COLLECTION,
  versionKey: false,
  autoIndex: false,
})
export class TrackingTap {
  /** When the tap started (server clock, UTC). */
  @Prop({ type: Date, required: true })
  occurred_at: Date;

  @Prop({ type: String, required: true, enum: [...TRACKING_TAP_FLOWS] })
  flow: TrackingTapFlow;

  /** Affiliate network: involve / optimise / accesstrade / impact / manual. */
  @Prop({ type: String, required: true })
  partner: string;

  /** Absent only when the caller is not a resolvable member (API-key route). */
  @Prop({ type: Types.ObjectId, required: false, ref: 'User' })
  user_id?: Types.ObjectId;

  @Prop({ type: Number, required: false })
  offer_id?: number;

  @Prop({ type: Number, required: false })
  merchant_id?: number;

  /** Xtra shop id (a catalog id, not member data). */
  @Prop({ type: String, required: false })
  shop_id?: string;

  /** ISO-2 countries of the offer at tap time, from `offers.countries_iso`. */
  @Prop({ type: [String], required: false, default: undefined })
  countries?: string[];

  @Prop({ type: String, required: true, enum: ['success', 'failure'] })
  result: TrackingTapResult;

  /** Stable machine code, e.g. `SPONSOR_MINT_FAILED`, `OFFER_NOT_AVAILABLE`. */
  @Prop({ type: String, required: false })
  failure_code?: string;

  /** HTTP status the customer received (failures only). */
  @Prop({ type: Number, required: false })
  http_status?: number;

  /** The partner's own HTTP status, when the failure carries one. */
  @Prop({ type: Number, required: false })
  upstream_status?: number;

  /** Tap start to outcome, in milliseconds. */
  @Prop({ type: Number, required: false })
  latency_ms?: number;

  /**
   * #3096 — the app platform that made the tap, from the `X-GoGoCash-Client`
   * header (see tap-client.ts). Absent for older builds and other callers.
   */
  @Prop({ type: String, required: false, enum: [...TAP_CLIENT_PLATFORMS] })
  client_platform?: TapClientPlatform;

  /** #3096 — the app version, e.g. `1.0.10`. Never the raw header or UA. */
  @Prop({
    type: String,
    required: false,
    maxlength: TAP_CLIENT_VERSION_MAX_LENGTH,
    match: TAP_CLIENT_VERSION_PATTERN,
  })
  client_version?: string;

  /**
   * #3109 — when Mongo deletes this row. Written as 90 days after the tap;
   * removed while an order it led to is Pending, then set from the orders'
   * final statuses (tap-retention.ts). No value means keep.
   */
  @Prop({ type: Date, required: false })
  expires_at?: Date;

  /** #3109 — the orders this tap led to (at most 50), with their states. */
  @Prop({ type: [TrackingTapOrderSchema], required: false, default: undefined })
  retention_orders?: TrackingTapOrder[];

  /**
   * #3109 — keep this row for good: its order list could not be kept exact
   * (too many orders, an unreadable list, or a write that kept colliding).
   */
  @Prop({ type: Boolean, required: false })
  retention_hold?: boolean;

  /** #3109 — compare-and-set counter for the retention fields. */
  @Prop({ type: Number, required: false })
  retention_version?: number;
}

export const TrackingTapSchema = SchemaFactory.createForClass(TrackingTap);

TrackingTapSchema.index(
  { expires_at: 1 },
  {
    name: TRACKING_TAP_TTL_INDEX,
    expireAfterSeconds: 0,
    partialFilterExpression: {
      expires_at: { $exists: true },
    },
  },
);

// #2878: "yesterday's failed taps per shop and partner".
TrackingTapSchema.index(
  { result: 1, occurred_at: 1 },
  { name: TRACKING_TAP_RESULT_TIME_INDEX },
);

// #2880 part 2: "same member tapped the same shop again within a window".
TrackingTapSchema.index(
  { user_id: 1, offer_id: 1, occurred_at: -1 },
  {
    name: TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
    partialFilterExpression: { user_id: { $exists: true } },
  },
);
