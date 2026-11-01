import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3133 C1 — append-only log of every partner order notice and what happened
 * to it: saved, held, dropped or save failed, and why.
 *
 * Readers: the 24-hour Involve silence alert and the notice totals on the
 * 06:00 daily ops report, which also counts the postbacks that waited for the
 * daily pull (#3107 D36). Bookkeeping only: nothing on the money path reads
 * it, and a write that fails never fails or delays the postback.
 *
 * Privacy (PDPA) and the postback security boundary: the partner, the
 * partner's conversion id and offer id, the outcome, and a closed-vocabulary
 * reason and status. Never the query string, the postback token, `aff_sub`,
 * a member id, an email, a phone, an amount or free text from the partner.
 */
export const PARTNER_ORDER_NOTICE_COLLECTION = 'partner_order_notices';

/** A year of notice health. The alert and the daily totals need days. */
export const PARTNER_ORDER_NOTICE_RETENTION_SECONDS = 365 * 24 * 60 * 60;

export const PARTNER_ORDER_NOTICE_TTL_INDEX =
  'partner_order_notice_retention_365d_v1';
export const PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX =
  'partner_order_notice_partner_time_v1';

export const PARTNER_NOTICE_OUTCOMES = [
  'saved',
  'held',
  'dropped',
  'save_failed',
] as const;
export type PartnerNoticeOutcome = (typeof PARTNER_NOTICE_OUTCOMES)[number];

export type PartnerOrderNoticeDocument = HydratedDocument<PartnerOrderNotice>;

// `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
// TTL and read index below are created out of band by
// `npm run migrate:partner-order-notice-indexes`
// (partner-order-notice-index.migration.ts), which can run before the first
// row exists. Until it has run, rows do not expire.
@Schema({
  collection: PARTNER_ORDER_NOTICE_COLLECTION,
  versionKey: false,
  timestamps: false,
  autoIndex: false,
})
export class PartnerOrderNotice {
  /** When the notice arrived (server clock, UTC). The TTL keys on this. */
  @Prop({ type: Date, required: true })
  received_at: Date;

  /** Affiliate network, lower case: `involve`, `optimise` or `accesstrade`. */
  @Prop({ type: String, required: true })
  partner: string;

  @Prop({ type: String, required: true, enum: [...PARTNER_NOTICE_OUTCOMES] })
  outcome: PartnerNoticeOutcome;

  /** Closed-vocabulary reason code, e.g. `unmatched_attribution`. */
  @Prop({ type: String, required: true })
  reason: string;

  /** The partner's conversion id. Not member data. */
  @Prop({ type: String, required: false })
  conversion_id?: string;

  @Prop({ type: Number, required: false })
  offer_id?: number;

  /** The status the notice was saved with, when it was saved. */
  @Prop({ type: String, required: false })
  conversion_status?: string;
}

export const PartnerOrderNoticeSchema =
  SchemaFactory.createForClass(PartnerOrderNotice);

PartnerOrderNoticeSchema.index(
  { received_at: 1 },
  {
    name: PARTNER_ORDER_NOTICE_TTL_INDEX,
    expireAfterSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  },
);

// The silence alert's "newest Involve notice" and the daily totals' one-day
// range for one partner.
PartnerOrderNoticeSchema.index(
  { partner: 1, received_at: -1 },
  { name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX },
);
