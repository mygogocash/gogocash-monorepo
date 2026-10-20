import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  TAP_CLIENT_PLATFORMS,
  TAP_CLIENT_VERSION_MAX_LENGTH,
  TAP_CLIENT_VERSION_PATTERN,
  TapClientPlatform,
} from '../tap-client';

/**
 * #2873 — append-only record of every tracking-link tap, successful or not.
 *
 * `deeplinks` keeps successful links only, and the Involve mint ledger keeps one
 * row per member x link whose failure fields a later success wipes. Neither can
 * answer "how many taps failed yesterday, on which shop and partner". This
 * collection can: one row per tap attempt, never updated.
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

/** 90 days, the same as the Involve mint ledger (#2873). */
export const TRACKING_TAP_RETENTION_SECONDS = 90 * 24 * 60 * 60;

export const TRACKING_TAP_TTL_INDEX = 'tracking_tap_retention_90d_v1';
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

// `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
// TTL and read indexes below are created out of band by
// `npm run migrate:tracking-tap-indexes` (tracking-tap-index.migration.ts),
// which can run before the first row exists. Until it has run, rows do not
// expire, so it is a deploy step, not an optional one.
@Schema({
  collection: TRACKING_TAP_COLLECTION,
  versionKey: false,
  autoIndex: false,
})
export class TrackingTap {
  /** When the tap started (server clock, UTC). The TTL keys on this. */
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
}

export const TrackingTapSchema = SchemaFactory.createForClass(TrackingTap);

TrackingTapSchema.index(
  { occurred_at: 1 },
  {
    name: TRACKING_TAP_TTL_INDEX,
    expireAfterSeconds: TRACKING_TAP_RETENTION_SECONDS,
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
