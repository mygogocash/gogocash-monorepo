import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  TAP_CLIENT_PLATFORMS,
  TAP_CLIENT_VERSION_MAX_LENGTH,
  TAP_CLIENT_VERSION_PATTERN,
  TapClientPlatform,
} from '../tap-client';
import { TRACKING_TAP_NO_ORDER_RETENTION_MS } from '../tap-retention';

/**
 * #2873 — append-only record of every tracking-link tap, successful or not.
 *
 * `deeplinks` keeps successful links only, and the Involve mint ledger keeps one
 * row per member x link whose failure fields a later success wipes. Neither can
 * answer "how many taps failed yesterday, on which shop and partner". This
 * collection can: one row per tap attempt, never updated except retention
 * (`expires_at`) and the conversion/claim linkage fields from #3109.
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
 *
 * #3109 — `_id` is the secured tap ID stamped into `aff_sub3` as `t_<hex>`.
 * Retention is by order status via `expires_at` (not a blanket 90-day TTL on
 * `occurred_at`).
 */
export const TRACKING_TAP_COLLECTION = 'tracking_taps';

/** Default no-order window (claim window), in seconds — used only as docs/tests. */
export const TRACKING_TAP_RETENTION_SECONDS =
  TRACKING_TAP_NO_ORDER_RETENTION_MS / 1000;

/** Non-TTL time index (oldest-row / window reads). Was the 90d TTL key name. */
export const TRACKING_TAP_OCCURRED_AT_INDEX = 'tracking_tap_occurred_at_v1';
/** Status-based purge (#3109): Mongo deletes when `expires_at` is in the past. */
export const TRACKING_TAP_EXPIRES_AT_TTL_INDEX = 'tracking_tap_expires_at_v1';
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

export type TrackingTapDocument = HydratedDocument<TrackingTap>;

// autoIndex stays ON: this is a new, empty, append-only collection, so the
// TTL and read indexes build instantly and must exist before the first row
// (same choice as RewardedAdPermitSchema). No production migration needed.
@Schema({ collection: TRACKING_TAP_COLLECTION, versionKey: false })
export class TrackingTap {
  /** When the tap started (server clock, UTC). */
  @Prop({ type: Date, required: true })
  occurred_at: Date;

  /**
   * #3109 — when Mongo may delete this row. Absent while an order is Pending
   * (keep always). Set to occurred_at+90d when the tap has no order; reset from
   * conversion status changes (Confirmed 30d / Rejected 90d).
   */
  @Prop({ type: Date, required: false })
  expires_at?: Date;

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
   * #3109 — conversion this tap was copied onto (survives tap purge). Set at
   * ingest when `aff_sub3=t_<id>` resolves; never a payment decision.
   */
  @Prop({ type: Types.ObjectId, required: false, ref: 'Conversion' })
  linked_conversion_id?: Types.ObjectId;

  /** #3109 — claim that copied this tap onto itself. */
  @Prop({ type: Types.ObjectId, required: false, ref: 'MissionOrder' })
  linked_claim_id?: Types.ObjectId;
}

export const TrackingTapSchema = SchemaFactory.createForClass(TrackingTap);

TrackingTapSchema.index(
  { occurred_at: 1 },
  { name: TRACKING_TAP_OCCURRED_AT_INDEX },
);

TrackingTapSchema.index(
  { expires_at: 1 },
  {
    name: TRACKING_TAP_EXPIRES_AT_TTL_INDEX,
    expireAfterSeconds: 0,
    partialFilterExpression: { expires_at: { $exists: true } },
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
