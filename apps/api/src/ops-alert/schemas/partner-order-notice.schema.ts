import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3133 C1 — append-only log of every partner order notice and what happened
 * to it (saved, held, dropped, save failed).
 *
 * Readers: the 24-hour Involve silence alert, the daily notice totals on the
 * ops report, and (later) the admin tracking-health page. No admin screen in
 * this slice — #3127 screens stay in design.
 *
 * PDPA: partner conversion id, offer id, outcome and reason only. Never
 * aff_sub, member id, email, phone, or free-text partner payloads.
 */
export const PARTNER_ORDER_NOTICE_COLLECTION = 'partner_order_notices';

/** Keep a year of notice health; silence and daily totals only need days. */
export const PARTNER_ORDER_NOTICE_RETENTION_SECONDS = 365 * 24 * 60 * 60;

export const PARTNER_ORDER_NOTICE_TTL_INDEX =
  'partner_order_notice_retention_365d_v1';
export const PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX =
  'partner_order_notice_partner_time_v1';
export const PARTNER_ORDER_NOTICE_OUTCOME_TIME_INDEX =
  'partner_order_notice_outcome_time_v1';

export const PARTNER_NOTICE_OUTCOMES = [
  'saved',
  'held',
  'dropped',
  'save_failed',
] as const;
export type PartnerNoticeOutcome = (typeof PARTNER_NOTICE_OUTCOMES)[number];

export type PartnerOrderNoticeDocument = HydratedDocument<PartnerOrderNotice>;

// autoIndex ON: new empty append-only collection (same choice as tracking_taps).
@Schema({
  collection: PARTNER_ORDER_NOTICE_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class PartnerOrderNotice {
  /** When the notice arrived (server clock, UTC). TTL keys on this. */
  @Prop({ type: Date, required: true })
  received_at: Date;

  /** Affiliate network: involve / optimise / accesstrade / … */
  @Prop({ type: String, required: true })
  partner: string;

  @Prop({ type: String, required: true, enum: [...PARTNER_NOTICE_OUTCOMES] })
  outcome: PartnerNoticeOutcome;

  /** Closed-vocabulary reason code, e.g. `unmatched_attribution`. */
  @Prop({ type: String, required: true })
  reason: string;

  /** Partner's conversion id. Not member PII. */
  @Prop({ type: String, required: false })
  conversion_id?: string;

  @Prop({ type: Number, required: false })
  offer_id?: number;

  /** Durable conversion status after save, when the row was written. */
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

// Silence alert: "last Involve notice".
PartnerOrderNoticeSchema.index(
  { partner: 1, received_at: -1 },
  { name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX },
);

// Daily totals by outcome.
PartnerOrderNoticeSchema.index(
  { partner: 1, outcome: 1, received_at: -1 },
  { name: PARTNER_ORDER_NOTICE_OUTCOME_TIME_INDEX },
);
